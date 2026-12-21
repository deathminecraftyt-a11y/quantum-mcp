// Relais YourCut : appairage du backend local + file de commandes.
//
// Modèle (même contrat que search-device.js, module séparé) :
//   1. L'IA appelle l'outil d'appairage YourCut -> code court + QR, lié au
//      compte Quantum (subject OAuth), valable 10 minutes, usage unique.
//   2. L'utilisateur tape/scanne le code DANS YourCut et confirme sur
//      l'écran local ; le backend local POST /yourcut/pair/claim -> jeton
//      d'appareil (affiché une fois, stocké hashé côté serveur).
//   3. Les outils yourcut.* créent des commandes ; le backend local les
//      récupère en polling sortant (POST /yourcut/device/poll), demande
//      l'approbation par action exacte sur l'appareil pour les écritures,
//      exécute via son adapter, puis POST le résultat
//      (POST /yourcut/device/result). Aucun port entrant sur l'appareil.
//   4. Pause/Reprendre/Arrêter : en pause/arrêt, aucune commande n'est
//      délivrée ni acceptée. Sans appareil lié : device_not_linked,
//      jamais de projet/rendu inventé.
//
// SÉCURITÉ (fail-closed, défense en profondeur côté serveur — l'adapter
// local reste la dernière ligne et DOIT appliquer les mêmes blocages) :
//   - Catalogue d'actions FERMÉ, montage uniquement : aucune exécution de
//     commande système, aucun script, aucun argument d'encodeur libre,
//     aucun chemin de fichier, aucune URL, aucun import arbitraire ne
//     peut transiter par ce relais. Toute action/argument inconnu, tout
//     drapeau de contournement d'approbation est refusé avant mise en
//     file ET re-vérifié à la délivrance (poll), avec hash d'approbation
//     lié à l'action exacte.
//   - Identifiants opaques uniquement (projet/clip/média/job) : pas de
//     séparateur de chemin, pas de "..", longueurs bornées, types et
//     énumérations validés côté serveur (points 10/13 de l'audit).
//   - Jeton d'appareil : 256 bits aléatoires, hash SHA-256 seul stocké,
//     comparaison en temps constant, expiration absolue 90 j non
//     glissante, révocation par tombstone atomique posé avant toute
//     mutation (une écriture concurrente ne ressuscite pas l'accès).
//   - Résultats/journal expurgés : secrets masqués, chemins locaux du
//     poste de l'utilisateur retirés, tailles bornées, contenu marqué
//     non fiable. Le serveur ne voit ni mot de passe ni cookie.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { updateStoreValue } from "./store.js";

export const YOURCUT_RELAY_PROTOCOL = "quantum-yourcut-relay/1";
export const YOURCUT_PAIRING_TTL_SEC = 600; // code 10 minutes
const DEVICE_TTL_SEC = 90 * 24 * 3600;
const COMMAND_TTL_SEC = 3600;
const JOURNAL_TTL_SEC = 7 * 24 * 3600;
const MAX_JOURNAL = 300;
const MAX_DEVICES_PER_ACCOUNT = 10;
const MAX_QUEUE = 50;
const MAX_RESULT_BYTES = 200_000;
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

const hash = (v) => createHash("sha256").update(String(v)).digest("hex");
const normalizeCode = (c) => String(c ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const bounded = (v, max) => (typeof v === "string" ? v.slice(0, max) : v);
const fold = (v) => String(v ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

export class YourCutDeviceError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const blocked = (message) => { throw new YourCutDeviceError("POLICY_BLOCKED", message); };
const invalid = (message) => { throw new YourCutDeviceError("VALIDATION_ERROR", message); };

// Actions délivrables au backend local, alignées sur les outils
// yourcut.* (tools.js) et le guide 06 : lecture sans approbation,
// plan_preview n'applique rien, plan_apply = seule écriture, approbation
// de l'action exacte sur l'appareil. Aucune écriture directe hors plan,
// aucune suppression de projet, aucun import par chemin/URL.
export const YOURCUT_DEVICE_ACTIONS = Object.freeze({
  "system.status": { approval: false },
  "project_list": { approval: false },
  "project_get": { approval: false },
  "timeline_get": { approval: false },
  "asset_list": { approval: false },
  "history_list": { approval: false },
  "render_status": { approval: false },
  "qa_report": { approval: false },
  "plan_preview": { approval: false },
  "plan_apply": { approval: true },
});
// Alias pour l'intégrateur (même forme que search-device.js).
export const DEVICE_ACTIONS = YOURCUT_DEVICE_ACTIONS;
// Anciens noms pointés tolérés en entrée, normalisés vers le catalogue.
const ACTION_ALIASES = {
  "projects.list": "project_list", "project.get": "project_get",
  "timeline.get": "timeline_get", "media.list": "asset_list",
  "assets.list": "asset_list", "history.list": "history_list",
  "job.status": "render_status", "render.status": "render_status",
  "qa.report": "qa_report", "plan.preview": "plan_preview",
  "plan.apply": "plan_apply",
};
export const normalizeYourCutAction = (action) => {
  const a = String(action ?? "").replace(/^yourcut\./, "");
  return ACTION_ALIASES[a] ?? a;
};

// Clés d'args autorisées par action, snake_case (outils) et camelCase
// tolérés. Fail-closed : toute clé inconnue est refusée, donc aucun
// chemin/URL/argument libre ne peut se glisser.
const PID = ["project_id", "projectId"];
const ALLOWED_ARGS = {
  "system.status": [],
  "project_list": ["limit", "query"],
  "project_get": [...PID],
  "timeline_get": [...PID, "timeline_id", "timelineId"],
  "asset_list": [...PID, "limit"],
  "history_list": [...PID, "limit"],
  "render_status": ["render_id", "renderId", "job_id", "jobId", ...PID],
  "qa_report": [...PID, "render_id", "renderId"],
  "plan_preview": [...PID, "operations", "expected_revision", "expectedRevision"],
  "plan_apply": [...PID, "operations", "approved", "approval_hash", "approvalHash",
    "idempotency_key", "idempotencyKey", "expected_revision", "expectedRevision"],
};
const REQUIRED_ARGS = {
  "project_get": ["project_id"], "timeline_get": ["project_id"],
  "qa_report": ["project_id"],
  "plan_preview": ["project_id", "operations"],
  "plan_apply": ["project_id", "operations", "approval_hash", "idempotency_key"],
};
const ID_ARGS = new Set([...PID, "timeline_id", "timelineId", "render_id", "renderId", "job_id", "jobId"]);
const LIMIT_MAX = { "project_list": 100, "asset_list": 500, "history_list": 200 };
// Opérations sémantiques fermées du plan (guide 06). Tout le reste —
// exécution libre, script, UI, préférences, fichier, publication — refusé.
export const YOURCUT_PLAN_OPS = Object.freeze([
  "clip_add", "clip_trim", "clip_split", "clip_move", "clip_delete",
  "transition_set", "effect_add", "effect_update", "effect_remove",
  "color_update", "audio_mix_update", "captions_update", "captions_delete",
  "text_add", "text_update", "marker_add", "marker_delete",
  "track_add", "render_create", "export_interchange",
  "history_undo", "history_redo", "project_snapshot", "asset_import",
  "voice_generate",
]);
const PLAN_OP_SET = new Set(YOURCUT_PLAN_OPS);
const OP_FIELDS = new Set(["op", "clip_id", "asset_id", "track_id", "timeline_id",
  "marker_id", "effect_id", "start_ms", "end_ms", "start_ticks", "end_ticks",
  "duration_ms", "text", "params"]);
const FORBIDDEN_KEYS = /^(command|shell|exec|script|ffmpeg|ffmpegraw|filtergraph|filtergraphraw|path|filepath|filename|url|approved|approval|approvalmode|requireapproval|autoapprove|autoapproval|skipapproval|sessionapproval|acceptall|toutaccepter|trusted|bypass|force|overwrite|deletefiles|argv|args)$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const LOCAL_PATH_RE = /(?:^|[\s"'(])(?:[A-Za-z]:\\|\/(?:home|Users|var|tmp|etc|mnt|media|opt|root|private|Volumes)\/)[^\s"']*/;


// --- Motifs secrets (anti-exfiltration, comme search-device.js) ------------
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/;
const SECRET_TEXT_RE = new RegExp([
  String.raw`\bBearer\s+[A-Za-z0-9._~+/=-]{8,}`,
  String.raw`\b(?:sk|rk|pk)-(?:live|test|proj|ant)?-?[A-Za-z0-9_-]{16,}`,
  String.raw`\bgh[pousr]_[A-Za-z0-9]{20,}`,
  String.raw`\bgithub_pat_[A-Za-z0-9_]{20,}`,
  String.raw`\bAKIA[0-9A-Z]{16}\b`,
  String.raw`\bxox[baprs]-[A-Za-z0-9-]{10,}`,
  String.raw`-----BEGIN [A-Z ]*PRIVATE KEY-----`,
  String.raw`\b(?:cookie|session|password|passwd|api[-_]?key|access[-_]?token|refresh[-_]?token|secret)\s*[:=]\s*\S+`,
].join("|"), "i");
const IBAN_RE = /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){3,7}(?:[ ]?[A-Z0-9]{1,3})?\b/;
function luhnOk(digits) {
  let sum = 0, alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (alt) { d *= 2; if (d > 9) d -= 9; }
    sum += d; alt = !alt;
  }
  return sum % 10 === 0;
}
function containsCardNumber(text) {
  for (const m of String(text).matchAll(/\d(?:[ -]?\d){12,18}/g)) {
    const digits = m[0].replace(/[ -]/g, "");
    if (digits.length >= 13 && digits.length <= 19 && luhnOk(digits)) return true;
  }
  return false;
}
function assertNoSecretText(text, what) {
  const s = String(text);
  if (JWT_RE.test(s) || SECRET_TEXT_RE.test(s) || IBAN_RE.test(s.toUpperCase()) || containsCardNumber(s)) {
    blocked(`${what} : motif secret détecté (jeton/clé/IBAN/carte) — jamais transmis par l'IA.`);
  }
  if (LOCAL_PATH_RE.test(s) || /file:\/\//i.test(s)) {
    blocked(`${what} : chemin local interdit — seuls des identifiants opaques transitent par le relais.`);
  }
}

function assertId(name, v) {
  if (typeof v !== "string" || !ID_RE.test(v) || v.includes("..")) {
    invalid(`${name}: identifiant opaque requis (lettres/chiffres/._-, ≤ 200, sans chemin).`);
  }
}
function assertCleanString(name, v, max) {
  if (typeof v !== "string" || v.length > max || CONTROL_RE.test(v.replace(/\n/g, ""))) {
    invalid(`${name}: chaîne ≤ ${max}, sans caractère de contrôle.`);
  }
  assertNoSecretText(v, name);
}
/** Paramètres d'opération : bornés, clés interdites refusées à toute profondeur. */
function assertParamsSafe(value, depth = 0) {
  if (depth > 3) invalid("params: profondeur > 3 refusée.");
  if (value === null || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) invalid("params: nombre fini requis.");
    return;
  }
  if (typeof value === "string") { assertCleanString("params", value, 2000); return; }
  if (Array.isArray(value)) {
    if (value.length > 100) invalid("params: tableau > 100 refusé.");
    for (const v of value) assertParamsSafe(v, depth + 1);
    return;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value);
    if (entries.length > 50) invalid("params: objet > 50 clés refusé.");
    for (const [k, v] of entries) {
      if (k.length > 60 || FORBIDDEN_KEYS.test(fold(k).replace(/[^a-z]/g, ""))) {
        blocked(`params: clé interdite (${k.slice(0, 60)}) — aucun contournement, chemin, URL ni exécution libre.`);
      }
      assertParamsSafe(v, depth + 1);
    }
    return;
  }
  invalid("params: type non supporté.");
}
function assertOperationsSafe(operations) {
  if (!Array.isArray(operations) || operations.length < 1 || operations.length > 500) {
    invalid("operations: tableau de 1..500 opérations requis.");
  }
  let serialized;
  try { serialized = JSON.stringify(operations); } catch { invalid("operations: JSON sérialisable requis."); }
  if (serialized.length > 200_000) invalid("operations: plan trop volumineux (> 200000 octets).");
  for (const operation of operations) {
    if (!operation || typeof operation !== "object" || Array.isArray(operation)) {
      invalid("operations: chaque opération est un objet.");
    }
    for (const k of Object.keys(operation)) {
      if (FORBIDDEN_KEYS.test(fold(k).replace(/[^a-z]/g, ""))) {
        blocked(`opération: clé interdite (${k.slice(0, 60)}) — aucun contournement, chemin, URL ni exécution libre.`);
      }
      if (!OP_FIELDS.has(k)) invalid(`opération: champ inconnu: ${k.slice(0, 60)}`);
    }
    if (!PLAN_OP_SET.has(operation.op)) {
      blocked(`opération inconnue ou interdite: ${String(operation.op ?? "").slice(0, 60)} — seules les opérations sémantiques du catalogue passent.`);
    }
    for (const k of ["clip_id", "asset_id", "track_id", "timeline_id", "marker_id", "effect_id"]) {
      if (operation[k] !== undefined && operation[k] !== null) assertId(k, operation[k]);
    }
    for (const k of ["start_ms", "end_ms", "duration_ms"]) {
      const v = operation[k];
      if (v !== undefined && v !== null
          && (!Number.isInteger(v) || v < 0 || v > 86_400_000)) invalid(`${k}: entier 0..86400000 (ms).`);
    }
    for (const k of ["start_ticks", "end_ticks"]) {
      const v = operation[k];
      if (v !== undefined && v !== null
          && (!Number.isInteger(v) || v < 0 || v > Number.MAX_SAFE_INTEGER)) invalid(`${k}: entier ≥ 0.`);
    }
    if (operation.text !== undefined && operation.text !== null) {
      assertCleanString("text", operation.text, 2000);
    }
    if (operation.params !== undefined && operation.params !== null) {
      if (typeof operation.params !== "object" || Array.isArray(operation.params)) {
        invalid("params: objet requis.");
      }
      assertParamsSafe(operation.params);
    }
  }
}

/**
 * Re-vérification serveur des arguments avant file (défense en profondeur).
 * Fail-closed : action/args/opérations inconnus, types inattendus, clés de
 * contournement, chemins et secrets = refus. Ne dépend d'aucune approbation :
 * plan_apply exige en plus approved=true, le hash du plan prévisualisé et
 * une clé d'idempotence (le backend local revérifie hash/révision).
 */
export function assertYourCutCommandArgsSafe(rawAction, args = {}) {
  const action = normalizeYourCutAction(rawAction);
  if (!(action in YOURCUT_DEVICE_ACTIONS)) invalid(`action inconnue: ${action}`);
  if (!args || typeof args !== "object" || Array.isArray(args)) invalid("args: objet requis.");
  const allowed = new Set(ALLOWED_ARGS[action]);
  for (const k of Object.keys(args)) {
    // approved/approval_hash ne sont légitimes qu'au niveau plan_apply.
    const legit = action === "plan_apply" && ["approved", "approval_hash", "approvalHash"].includes(k);
    if (!legit && FORBIDDEN_KEYS.test(fold(k).replace(/[^a-z]/g, ""))) {
      blocked("Argument interdit (contournement d'approbation, chemin, URL ou exécution libre) : refusé, pas négocié.");
    }
    if (!allowed.has(k)) invalid(`argument inconnu pour ${action}: ${k}`);
  }
  // Alias camelCase acceptés pour les champs requis snake_case.
  const get = (snake, camel) => args[snake] ?? args[camel];
  for (const name of REQUIRED_ARGS[action] ?? []) {
    const v = get(name, name.replace(/_([a-z])/g, (_, c) => c.toUpperCase()));
    if (v === undefined || v === null || v === "") invalid(`${name} requis.`);
  }
  if (action === "render_status" && !get("render_id", "renderId") && !get("job_id", "jobId")) {
    invalid("render_id requis.");
  }
  for (const [name, v] of Object.entries(args)) {
    if (v === undefined || v === null) continue;
    if (ID_ARGS.has(name)) assertId(name, v);
    else if (name === "limit") {
      const max = LIMIT_MAX[action] ?? 200;
      if (!Number.isInteger(v) || v < 1 || v > max) invalid(`limit: entier 1..${max}.`);
    } else if (name === "query") {
      if (typeof v !== "string" || !v.trim()) invalid("query: chaîne non vide.");
      assertCleanString("query", v, 200);
    } else if (name === "operations") assertOperationsSafe(v);
    else if (name === "expected_revision" || name === "expectedRevision") {
      if (!Number.isInteger(v) || v < 0) invalid("expected_revision: entier ≥ 0.");
    } else if (name === "approved") {
      if (v !== true) blocked("plan_apply: approved=true requis après approbation explicite du plan exact.");
    } else if (name === "approval_hash" || name === "approvalHash") {
      if (typeof v !== "string" || !/^[a-f0-9]{64}$/.test(v)) invalid("approval_hash: SHA-256 hex (64) du plan prévisualisé requis.");
    } else if (name === "idempotency_key" || name === "idempotencyKey") {
      if (typeof v !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/.test(v)) {
        invalid("idempotency_key: 8..128 caractères [A-Za-z0-9._-] requis.");
      }
    }
  }
  if (action === "plan_apply" && args.approved !== true) {
    blocked("plan_apply: approved=true requis après approbation explicite du plan exact.");
  }
  return true;
}
export const assertCommandArgsSafe = assertYourCutCommandArgsSafe;

/** Hash d'approbation lié à l'action EXACTE (action + args canoniques). */
export function yourcutApprovalHash(action, args = {}) {
  const canonical = JSON.stringify([action, Object.keys(args).sort().map((k) => [k, args[k] ?? null])]);
  return hash(canonical);
}
export const approvalHash = yourcutApprovalHash;
/** Résumé expurgé pour la carte d'approbation : jamais le texte/nom brut. */
export function yourcutApprovalSummary(action, args = {}) {
  const out = { action: normalizeYourCutAction(action), approval_scope: "exact-action" };
  for (const k of ["project_id", "projectId", "timeline_id", "render_id", "job_id"]) {
    if (typeof args[k] === "string") out[k] = args[k];
  }
  if (Array.isArray(args.operations)) {
    out.operations_count = args.operations.length;
    out.operations = args.operations.slice(0, 50).map((o) => String(o?.op ?? "?").slice(0, 60));
    out.operations_hash = hash(JSON.stringify(args.operations)).slice(0, 16);
  }
  const revision = args.expected_revision ?? args.expectedRevision;
  if (Number.isInteger(revision)) out.expected_revision = revision;
  if (typeof args.query === "string") { out.query_length = args.query.length; out.query_hash = hash(args.query).slice(0, 16); }
  return out;
}
export const approvalSummary = yourcutApprovalSummary;

export function createYourCutDeviceService({ store, now = () => Date.now(), baseUrl = null } = {}) {
  if (!store) throw new Error("yourcut-device: store requis");
  const nowIso = () => new Date(now()).toISOString();
  const pairKey = (code) => `yourcut-pair:${hash(normalizeCode(code))}`;
  const deviceKey = (id) => `yourcut-device:${id}`;
  const revokedKey = (id) => `yourcut-revoked:${id}`;
  const indexKey = (subject) => `yourcut-devices:${hash(subject)}`;
  const queueKey = (id) => `yourcut-queue:${id}`;
  const commandKey = (id) => `yourcut-command:${id}`;
  const journalKey = (id) => `yourcut-journal:${id}`;
  const sessionKey = (id) => `yourcut-session:${id}`;

  const isRevoked = async (id) => Boolean(await store.get(revokedKey(id)));
  async function freshDevice(id) {
    if (!id || typeof id !== "string" || await isRevoked(id)) return null;
    const d = await store.get(deviceKey(id));
    if (!d || d.revoked) return null;
    const expiresAt = d.expiresAt ?? (Date.parse(d.pairedAt) + DEVICE_TTL_SEC * 1000);
    if (!Number.isFinite(expiresAt) || expiresAt <= now()) return null; // expiration absolue, fail-closed
    return d;
  }
  // Mutation atomique quand le store expose cas (tous les backends réels) ;
  // repli get+set uniquement pour un store injecté minimal (tests/embedding).
  async function mutate(key, fn, ttlSec) {
    if (typeof store.cas === "function") {
      const { value } = await updateStoreValue(store, key, (current) => {
        const next = fn(current);
        return next === undefined ? undefined : { value: next, ttlSec };
      }, { ttlSec });
      return value;
    }
    const current = await store.get(key);
    const next = fn(current);
    if (next === undefined) return current;
    if (next === null) { await store.delete(key); return null; }
    await store.set(key, next, ttlSec);
    return next;
  }
  function publicDevice(d) {
    return {
      device_id: d.deviceId, name: d.name, app_version: d.appVersion,
      backend_version: d.backendVersion ?? null, platform: d.platform ?? null,
      capabilities: d.capabilities, paired_at: d.pairedAt, last_seen_at: d.lastSeenAt,
      online: now() - Date.parse(d.lastSeenAt) < 90_000,
    };
  }
  async function listDevices(subject) {
    const ids = (await store.get(indexKey(subject))) ?? [];
    const devices = [];
    for (const id of Array.isArray(ids) ? ids : []) {
      const d = await freshDevice(id);
      if (d && d.subject === subject) devices.push(publicDevice(d));
    }
    return devices;
  }
  async function pickDevice(subject, deviceId) {
    const devices = await listDevices(subject);
    if (!devices.length) return null;
    return deviceId ? devices.find((d) => d.device_id === deviceId) ?? null : devices[0];
  }
  // Tombstone atomique d'abord : même si l'écriture appareil concurrente
  // ressuscite l'enregistrement, l'accès reste mort (vérifié partout).
  async function tombstone(id) {
    if (typeof store.setIfAbsent === "function") {
      await store.setIfAbsent(revokedKey(id), { revokedAt: nowIso() }, DEVICE_TTL_SEC);
    } else {
      await store.set(revokedKey(id), { revokedAt: nowIso() }, DEVICE_TTL_SEC);
    }
  }
  const cleanCapabilities = (capabilities) => (Array.isArray(capabilities)
    ? [...new Set(capabilities
        .filter((c) => typeof c === "string")
        .map((c) => normalizeYourCutAction(c))
        .filter((c) => c in YOURCUT_DEVICE_ACTIONS))].slice(0, 64)
    : []);
  const cleanLabel = (v, fallback, max) => {
    const s = typeof v === "string" && v.trim() ? v.trim().slice(0, max) : fallback;
    return scrubSecrets(s).slice(0, max);
  };

  const service = {
    protocol: YOURCUT_RELAY_PROTOCOL,

    async pairingStart(subject, { accountLabel = null } = {}) {
      if (typeof subject !== "string" || !subject || subject.length > 200) {
        invalid("subject requis.");
      }
      const bytes = randomBytes(8);
      const chars = [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]);
      const code = `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
      await store.set(pairKey(code),
        { subject, expiresAt: now() + YOURCUT_PAIRING_TTL_SEC * 1000, attempts: 0 },
        YOURCUT_PAIRING_TTL_SEC);
      const claimUrl = baseUrl ? `${baseUrl.replace(/\/$/, "")}/yourcut/pair/claim` : "/yourcut/pair/claim";
      return {
        protocol: YOURCUT_RELAY_PROTOCOL, code, expires_in_sec: YOURCUT_PAIRING_TTL_SEC,
        claim_url: claimUrl,
        qr_payload: JSON.stringify({
          protocol: "quantum-yourcut-pairing/1", claim_url: claimUrl,
          code: normalizeCode(code),
          account: accountLabel ? cleanLabel(accountLabel, null, 80) : null,
        }),
        instructions: "Dans YourCut : Réglages > IA / MCP > Lier ce backend local, scanne le QR ou tape le code, puis confirme le compte affiché. Code à usage unique, expire dans 10 minutes.",
      };
    },

    /** Réclamation par le backend local (endpoint public, code = preuve). Usage unique. */
    async pairingClaim(code, { deviceName, appVersion, backendVersion, platform, capabilities } = {}) {
      if (typeof code !== "string" || normalizeCode(code).length !== 8) {
        throw new YourCutDeviceError("pairing-unknown-code", "Code inconnu, expiré ou déjà utilisé.");
      }
      const pending = await store.consume(pairKey(code));
      if (!pending) throw new YourCutDeviceError("pairing-unknown-code", "Code inconnu, expiré ou déjà utilisé.");
      if (!pending.subject || pending.expiresAt <= now()) {
        throw new YourCutDeviceError("pairing-expired", "Code expiré : génère un nouveau code.");
      }
      const deviceId = `yc_${randomBytes(9).toString("base64url")}`;
      const deviceToken = randomBytes(32).toString("base64url");
      const device = {
        deviceId, subject: pending.subject, tokenHash: hash(deviceToken),
        name: cleanLabel(deviceName, "YourCut (backend local)", 80),
        appVersion: appVersion ? cleanLabel(appVersion, null, 40) : null,
        backendVersion: backendVersion ? cleanLabel(backendVersion, null, 40) : null,
        platform: platform ? cleanLabel(platform, null, 40) : null,
        capabilities: cleanCapabilities(capabilities),
        pairedAt: nowIso(), lastSeenAt: nowIso(), revoked: false,
        expiresAt: now() + DEVICE_TTL_SEC * 1000,
      };
      await store.set(deviceKey(deviceId), device, DEVICE_TTL_SEC);
      const ids = (await store.get(indexKey(pending.subject))) ?? [];
      const next = [...new Set([...(Array.isArray(ids) ? ids : []), deviceId])];
      // Au-delà du plafond, les plus anciens sont RÉVOQUÉS (tombstone), pas
      // simplement éjectés de l'index en restant authentifiables.
      for (const evicted of next.slice(0, Math.max(0, next.length - MAX_DEVICES_PER_ACCOUNT))) {
        await tombstone(evicted);
        const old = await store.get(deviceKey(evicted));
        if (old) { old.revoked = true; await store.set(deviceKey(evicted), old, DEVICE_TTL_SEC); }
        await store.delete(queueKey(evicted));
      }
      await store.set(indexKey(pending.subject), next.slice(-MAX_DEVICES_PER_ACCOUNT), DEVICE_TTL_SEC);
      // Session "running" uniquement après confirmation sur l'appareil
      // (le claim) ; si cette écriture échoue, sessionState = stopped.
      await store.set(sessionKey(deviceId), { state: "running", updatedAt: nowIso() }, DEVICE_TTL_SEC);
      return {
        device_id: deviceId, device_token: deviceToken, protocol: YOURCUT_RELAY_PROTOCOL,
        note: "Jeton d'appareil à stocker dans le coffre du backend local (jamais affiché, jamais journalisé). Révocable à tout moment, expire au plus tard dans 90 jours.",
      };
    },

    async authenticateDevice(deviceId, token) {
      if (!deviceId || !token || typeof token !== "string" || token.length > 200) return null;
      const d = await freshDevice(deviceId);
      if (!d || typeof d.tokenHash !== "string") return null;
      const a = Buffer.from(d.tokenHash, "hex"); const b = Buffer.from(hash(token), "hex");
      if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
      d.lastSeenAt = nowIso();
      await store.set(deviceKey(deviceId), d, DEVICE_TTL_SEC);
      // Re-vérification après écriture : une révocation concurrente a posé
      // le tombstone ; cette auth ne doit ni réussir ni ressusciter l'accès.
      if (await isRevoked(deviceId)) return null;
      return d;
    },

    async deviceStatus(subject) {
      const devices = await listDevices(subject);
      const first = devices[0] ?? null;
      return {
        status: devices.length ? "ok" : "device_not_linked",
        ...(devices.length ? {} : { code: "yourcut_not_linked" }),
        device_linked: devices.length > 0, devices,
        session: first ? { state: await service.sessionState(first.device_id) } : null,
        protocol: YOURCUT_RELAY_PROTOCOL,
        actions: Object.keys(YOURCUT_DEVICE_ACTIONS),
        note: devices.length
          ? "Backend local YourCut lié : les outils yourcut.* pilotent le montage avec approbation par action exacte sur l'appareil pour les écritures et rendus."
          : "Aucun backend local YourCut lié : appelle l'outil d'appairage YourCut puis fais scanner/taper le code dans YourCut (Réglages > IA / MCP > Lier ce backend local).",
      };
    },

    async revokeDevice(subject, deviceId) {
      const d = await store.get(deviceKey(deviceId));
      if (!d || d.subject !== subject) return { revoked: false };
      await tombstone(deviceId); // atomique, avant toute mutation
      d.revoked = true;
      await store.set(deviceKey(deviceId), d, DEVICE_TTL_SEC);
      await store.set(sessionKey(deviceId), { state: "stopped", updatedAt: nowIso() }, DEVICE_TTL_SEC);
      await store.delete(queueKey(deviceId));
      return { revoked: true, device_id: deviceId };
    },

    async sessionControl(subject, control, deviceId = null) {
      if (!["pause", "resume", "stop", "start"].includes(control)) {
        invalid("control: pause|resume|stop|start");
      }
      const device = await pickDevice(subject, deviceId);
      if (!device) return notLinked();
      const state = control === "pause" ? "paused" : control === "stop" ? "stopped" : "running";
      await store.set(sessionKey(device.device_id), { state, updatedAt: nowIso() }, DEVICE_TTL_SEC);
      if (state === "stopped") await store.delete(queueKey(device.device_id));
      await service.appendJournal(device.device_id,
        [{ type: "session", state, narration: `Session ${state} (MCP)` }]);
      return { device_id: device.device_id, session_state: state };
    },

    /** Fail-closed : absente/expirée/invalide => "stopped", jamais "running". */
    async sessionState(deviceId) {
      const s = await store.get(sessionKey(deviceId));
      return ["running", "paused", "stopped"].includes(s?.state) ? s.state : "stopped";
    },

    /** Crée une commande et attend le résultat (borné) ou rend pending. */
    async dispatch(subject, rawAction, args = {}, { deviceId = null, waitMs = 20_000 } = {}) {
      const action = normalizeYourCutAction(rawAction);
      if (!(action in YOURCUT_DEVICE_ACTIONS)) invalid(`action inconnue: ${action}`);
      assertYourCutCommandArgsSafe(action, args);
      const device = await pickDevice(subject, deviceId);
      if (!device) return notLinked(action);
      // Capacités déclarées non vides = contrat réel du backend : une
      // action absente n'est pas mise en file, réponse honnête.
      if (device.capabilities.length && !device.capabilities.includes(action)) {
        return {
          status: "unsupported", device_id: device.device_id, action,
          capabilities: device.capabilities,
          note: "Le backend local YourCut lié ne déclare pas cette action : rien n'a été mis en file. Mets YourCut à jour ou choisis une action déclarée.",
        };
      }
      const state = await service.sessionState(device.device_id);
      if (state !== "running") {
        return {
          status: state, device_id: device.device_id, action,
          note: state === "paused"
            ? "Pilotage YourCut en pause : l'utilisateur peut reprendre (session_control resume ou bouton dans YourCut)."
            : "Pilotage YourCut arrêté (ou session expirée, fail-closed) : relancer explicitement avec session_control start.",
        };
      }
      const commandId = `ycmd_${randomBytes(9).toString("base64url")}`;
      const command = {
        commandId, deviceId: device.device_id, subject, action, args,
        requiresApproval: YOURCUT_DEVICE_ACTIONS[action].approval,
        approvalHash: yourcutApprovalHash(action, args),
        approvalSummary: yourcutApprovalSummary(action, args),
        status: "pending", createdAt: nowIso(), result: null,
      };
      await store.set(commandKey(commandId), command, COMMAND_TTL_SEC);
      await mutate(queueKey(device.device_id),
        (queue) => [...(Array.isArray(queue) ? queue : []), commandId].slice(-MAX_QUEUE),
        COMMAND_TTL_SEC);
      const deadline = now() + Math.max(0, Math.min(waitMs, 25_000));
      for (let i = 0; i < 120 && now() < deadline; i++) {
        const current = await store.get(commandKey(commandId));
        if (current && current.status !== "pending") return commandView(current);
        await new Promise((r) => setTimeout(r, 250));
      }
      return {
        status: "pending", command_id: commandId, device_id: device.device_id, action,
        requires_approval: command.requiresApproval, approval_hash: command.approvalHash,
        note: device.online
          ? "Commande envoyée au backend local (approbation de l'action exacte sur l'appareil si requise) : suis avec command_status."
          : "Backend local hors ligne : commande en file, elle partira à la reconnexion. Suis avec command_status.",
      };
    },

    async commandStatus(subject, commandId) {
      const command = await store.get(commandKey(commandId));
      if (!command || command.subject !== subject) return { status: "unknown", command_id: commandId };
      return commandView(command);
    },

    /** Le backend local récupère la prochaine commande (polling sortant). */
    async poll(device, { capabilities, appVersion } = {}) {
      const id = device?.device_id ?? device?.deviceId;
      const fresh = await freshDevice(id);
      if (!fresh) return { session_state: "stopped", command: null, revoked: true };
      if (Array.isArray(capabilities) || appVersion) {
        // Le poll fait aussi office de heartbeat (contrat app.js).
        fresh.lastSeenAt = nowIso();
        if (Array.isArray(capabilities)) fresh.capabilities = cleanCapabilities(capabilities);
        if (appVersion) fresh.appVersion = cleanLabel(appVersion, fresh.appVersion, 40);
        await store.set(deviceKey(id), fresh, DEVICE_TTL_SEC);
        if (await isRevoked(id)) return { session_state: "stopped", command: null, revoked: true };
      }
      const state = await service.sessionState(id);
      if (state !== "running") return { session_state: state, command: null };
      for (;;) {
        let commandId = null;
        await mutate(queueKey(id), (queue) => {
          const list = Array.isArray(queue) ? [...queue] : [];
          commandId = list.shift() ?? null;
          return list;
        }, COMMAND_TTL_SEC);
        if (!commandId) return { session_state: state, command: null };
        const command = await store.get(commandKey(commandId));
        if (!command || command.status !== "pending" || command.deviceId !== id) continue;
        // Re-validation à la délivrance : une commande mise en file avant
        // un durcissement (ou altérée) ne part jamais telle quelle.
        try {
          assertYourCutCommandArgsSafe(command.action, command.args ?? {});
          if (command.approvalHash
              && command.approvalHash !== yourcutApprovalHash(command.action, command.args ?? {})) {
            throw new YourCutDeviceError("POLICY_BLOCKED", "Hash d'approbation incohérent.");
          }
          if (now() - Date.parse(command.createdAt) > COMMAND_TTL_SEC * 1000) {
            command.status = "expired";
            command.result = { error: "Commande expirée avant délivrance." };
            command.finishedAt = nowIso();
            await store.set(commandKey(commandId), command, COMMAND_TTL_SEC);
            continue;
          }
        } catch {
          command.status = "failed";
          command.result = { error: "Commande bloquée par la politique de sécurité à la délivrance." };
          command.finishedAt = nowIso();
          await store.set(commandKey(commandId), command, COMMAND_TTL_SEC);
          continue;
        }
        return {
          session_state: state,
          command: {
            command_id: command.commandId, action: command.action, args: command.args,
            requires_approval: command.requiresApproval,
            approval_hash: command.approvalHash ?? yourcutApprovalHash(command.action, command.args ?? {}),
            approval_summary: command.approvalSummary ?? yourcutApprovalSummary(command.action, command.args ?? {}),
            created_at: command.createdAt,
          },
        };
      }
    },

    /** Le backend local rend le résultat + événements du journal. */
    async reportResult(device, commandId, { ok, data, error, events } = {}) {
      const id = device?.device_id ?? device?.deviceId;
      if (!(await freshDevice(id))) throw new YourCutDeviceError("device-revoked", "Appareil révoqué ou expiré.");
      const command = await store.get(commandKey(commandId));
      if (!command || command.deviceId !== id) {
        throw new YourCutDeviceError("unknown-command", "Commande inconnue pour cet appareil.");
      }
      if (command.status !== "pending") return { accepted: false, status: command.status };
      if ((await service.sessionState(id)) === "stopped") return { accepted: false, status: "stopped" };
      if (ok === true && data !== undefined) {
        let size;
        try { size = JSON.stringify(data)?.length ?? 0; } catch { invalid("data: JSON sérialisable requis."); }
        if (size > MAX_RESULT_BYTES) invalid(`data: résultat trop volumineux (> ${MAX_RESULT_BYTES} octets), résume côté backend local.`);
      }
      command.status = ok === true ? "done" : "failed";
      command.result = ok === true
        ? sanitizeYourCutResult(data)
        : { error: bounded(scrubSecrets(String(error ?? "échec backend local")), 300) };
      command.finishedAt = nowIso();
      await store.set(commandKey(commandId), command, COMMAND_TTL_SEC);
      if (Array.isArray(events) && events.length) await service.appendJournal(id, events);
      return { accepted: true, status: command.status };
    },

    async appendJournal(deviceId, events) {
      if (!(await freshDevice(deviceId))) return 0;
      let lastSeq = 0;
      await mutate(journalKey(deviceId), (current) => {
        const journal = Array.isArray(current) ? [...current] : [];
        let seq = journal.length ? journal[journal.length - 1].seq : 0;
        for (const e of (Array.isArray(events) ? events : []).slice(0, 100)) {
          if (!e || typeof e !== "object") continue;
          journal.push({
            seq: ++seq, at: typeof e.at === "string" ? e.at.slice(0, 40) : nowIso(),
            type: bounded(String(e.type ?? "action"), 40),
            action: e.action ? bounded(String(e.action), 60) : null,
            narration: e.narration ? bounded(scrubSecrets(String(e.narration)), 500) : null,
            state: e.state ? bounded(String(e.state), 20) : null,
            // Jamais de texte brut, de chemin local ni d'URL dans le journal.
            progress_percent: Number.isFinite(e.progressPercent)
              ? Math.min(100, Math.max(0, e.progressPercent)) : null,
          });
        }
        lastSeq = seq;
        return journal.slice(-MAX_JOURNAL);
      }, JOURNAL_TTL_SEC);
      return lastSeq;
    },

    async liveEvents(subject, { deviceId = null, sinceSeq = 0, limit = 100 } = {}) {
      const device = await pickDevice(subject, deviceId);
      if (!device) return notLinked();
      const journal = (await store.get(journalKey(device.device_id))) ?? [];
      const list = Array.isArray(journal) ? journal : [];
      const events = list.filter((e) => e.seq > (Number(sinceSeq) || 0))
        .slice(0, Math.min(300, Math.max(1, Number(limit) || 100)));
      return {
        device_id: device.device_id,
        session_state: await service.sessionState(device.device_id),
        last_seq: list.length ? list[list.length - 1].seq : 0, events,
      };
    },

    async heartbeat(device, { capabilities, appVersion, backendVersion } = {}) {
      const id = device?.device_id ?? device?.deviceId;
      const d = await freshDevice(id);
      if (!d) return null;
      d.lastSeenAt = nowIso();
      if (Array.isArray(capabilities)) d.capabilities = cleanCapabilities(capabilities);
      if (appVersion) d.appVersion = cleanLabel(appVersion, d.appVersion, 40);
      if (backendVersion) d.backendVersion = cleanLabel(backendVersion, d.backendVersion, 40);
      await store.set(deviceKey(id), d, DEVICE_TTL_SEC);
      if (await isRevoked(id)) return null;
      // Renouvelle pause/arrêt (jamais "running" : une course ne doit pas
      // ressusciter une pause ; running expiré retombe en stopped).
      const state = await service.sessionState(id);
      if (state !== "running") {
        await store.set(sessionKey(id), { state, updatedAt: nowIso() }, DEVICE_TTL_SEC);
      }
      return { ok: true, session_state: state, protocol: YOURCUT_RELAY_PROTOCOL };
    },
  };
  // Alias du contrat app.js (claim/result/authenticate) + status.
  service.claim = service.pairingClaim;
  service.result = service.reportResult;
  service.authenticate = service.authenticateDevice;
  service.status = service.deviceStatus;
  return service;

  function notLinked(action = null) {
    return {
      status: "device_not_linked", code: "yourcut_not_linked", device_linked: false, ...(action ? { action } : {}),
      note: "Aucun backend local YourCut lié à ce compte. Appelle l'outil d'appairage YourCut et fais scanner/taper le code dans YourCut (Réglages > IA / MCP > Lier ce backend local). N'invente jamais de projet, de timeline ni de rendu.",
    };
  }
  function commandView(c) {
    return {
      status: c.status, command_id: c.commandId, device_id: c.deviceId, action: c.action,
      requires_approval: c.requiresApproval, approval_hash: c.approvalHash ?? null,
      created_at: c.createdAt,
      ...(c.finishedAt ? { finished_at: c.finishedAt } : {}),
      ...(c.status !== "pending" ? { result: c.result, untrusted_content: true } : {}),
    };
  }
}

/** Masque secrets et chemins locaux dans un texte libre. */
function scrubSecrets(s) {
  return String(s)
    .replace(new RegExp(JWT_RE.source, "g"), "[masqué]")
    .replace(new RegExp(SECRET_TEXT_RE.source, "gi"), "[masqué]")
    .replace(/file:\/\/[^\s"']+/gi, "[chemin masqué]")
    .replace(/(?:[A-Za-z]:\\|\/(?:home|Users|var|tmp|etc|mnt|media|opt|root|private|Volumes)\/)[^\s"']*/g, "[chemin masqué]")
    .replace(/https?:\/\/[^\s"']+/gi, "[url masquée]");
}

/** Résultat backend local : borné, secrets/chemins/URLs retirés. */
export function sanitizeYourCutResult(data, depth = 0) {
  if (typeof data === "string") return scrubSecrets(data.slice(0, 50_000));
  if (!data || typeof data !== "object" || depth > 6) {
    return typeof data === "number" && !Number.isFinite(data) ? null : data ?? null;
  }
  if (Array.isArray(data)) {
    return data.slice(0, 200).map((v) => sanitizeYourCutResult(v, depth + 1));
  }
  const out = {};
  for (const [k, v] of Object.entries(data).slice(0, 100)) {
    if (/password|token|secret|cookie|api[-_]?key/i.test(k)) { out[k] = "[masqué]"; continue; }
    if (/^(path|filePath|filepath|localPath|outputPath|directory|folder)$/i.test(k)) {
      out[k] = "[chemin masqué]"; continue;
    }
    out[k] = sanitizeYourCutResult(v, depth + 1);
  }
  return out;
}

// Exports testables (zone test séparée : l'intégrateur peut tester sans
// toucher ce fichier).
export const __test__ = Object.freeze({
  ALLOWED_ARGS, REQUIRED_ARGS, ACTION_ALIASES,
  normalizeCode, scrubSecrets, MAX_QUEUE, MAX_RESULT_BYTES,
  DEVICE_TTL_SEC, COMMAND_TTL_SEC,
});
