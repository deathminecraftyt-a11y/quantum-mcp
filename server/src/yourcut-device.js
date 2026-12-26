// Relais appareil YourCut (phase B, activé par défaut, kill-switch QUANTUM_YOURCUT_ACCOUNT=0).
//
// Même modèle que le relais Quantum Search, contrat client =
// YourCut-ai yourcut/mcp/relay.py :
//   POST /yourcut/pair/claim    {code, device_name, capabilities}
//   POST /yourcut/device/poll   {device_id, capabilities} + Bearer appareil
//   POST /yourcut/device/result {device_id, command_id, ok, result}
//   POST /yourcut/device/revoke {device_id} + Bearer appareil
//   POST /yourcut/device/subject-hash {device_id} + Bearer appareil (L2)
// L2 : chaque commande porte granted_scopes (filtrés yourcut/full),
// subject_hash = HMAC-SHA256(pepper serveur, "yourcut-subject-v1:"+sujet)
// (jamais sha256(sujet brut), sujet brut jamais descendu) et
// expires_at = dispatch + 600 s ; service après seconde vérification
// à +5 s (décision 2026-12-24 01:13 CET), résultat accepté jusqu'à
// dispatch + 3600 s TOTAL (décision 01:14 CET « Maximum 1 heure »,
// réconciliation cycle16 agent-11 : grâce = 3000 s après expires_at,
// jamais 4200 s). Fail-closed serveur (cycle11 agent-04,
// 3 P1 cycle10 §1.4) : pepper absent = aucun dispatch ; poll re-valide
// forme/scopes/hash/cohérence tool↔action (legacy ou corrompu = jamais
// servi, échec typé, aucun expires_at ré-émis) ; résultat rapporté après
// dispatch + 3600 s ou sans poll préalable = jamais accepté `done`.
// Sortant uniquement côté appareil ; jeton d'appareil hashé serveur,
// jamais journalisé ni rendu à l'IA. Capacités annoncées intersectées
// avec les 117 actions branchées : tout brut
// (shell/command_run/…) ne sont jamais dispatchés, même si l'appareil
// les annonce. Un compte ne voit/dispatch que ses propres appareils
// et commandes (refus sans oracle). Approbation plan/hash/révision :
// enforced sur l'appareil, le serveur transporte l'erreur typée
// (approval_required + approval_request_id assaini) sans l'inventer.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { YOURCUT_ACTIONS, YOURCUT_APPROVAL, YOURCUT_WIRED_TOOLS } from "./yourcut-tools.js";

export const YOURCUT_RELAY_PROTOCOL = "quantum-yourcut-relay/1";
const PAIRING_TTL_SEC = 600;
const DEVICE_TTL_SEC = 90 * 24 * 3600;
const COMMAND_TTL_SEC = 3600;
const MAX_DEVICES_PER_ACCOUNT = 5;
const MAX_RESULT_BYTES = 8 * 1024 * 1024;
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const ACTION_SET = new Set(YOURCUT_ACTIONS);
const TOOL_SCOPE = Object.fromEntries(YOURCUT_WIRED_TOOLS.map((t) => [t.name, t.scope]));
export const YOURCUT_COMMAND_TTL_SEC = 600;
// Grâce d'horloge (cycle12 agent-20, défaut combiné agent-18 §3.1) :
// la borne supérieure F1 suppose une horloge monotone entre dispatch
// et poll/résultat. Un pas NTP arrière ou un écart inter-instances
// rendait une commande légitime (expiresAt = dispatch + 600)
// « trop future » et la détruisait en command_malformed terminal —
// au résultat, effet déjà exécuté puis done rejeté = double écriture
// au re-dispatch. Plafond = TTL + 60 s des deux côtés (serveur ici,
// relais _MAX_EXPIRES_AHEAD_S) ; prix assumé : un consentement forgé
// peut dépasser le TTL de 60 s au plus, jamais 3600 s. Aucune grâce
// sur la borne basse : expiré reste expiré.
export const YOURCUT_CLOCK_GRACE_SEC = 60;
const MAX_EXPIRES_AHEAD_SEC = YOURCUT_COMMAND_TTL_SEC + YOURCUT_CLOCK_GRACE_SEC;
// Double poll (décision Nlox 2026-12-24 01:13 CET : « Deuxième
// vérification après 5 secondes ») : la première vérification (premier
// poll valide) ne sert RIEN, elle horodate verifyAfterSec = now + 5 s
// par CAS. Une seule seconde vérification a lieu, au premier poll à
// now >= verifyAfterSec : re-validation complète (forme/scopes/hash/
// expiration, ci-dessus) puis transition pending -> dispatched par CAS
// et service unique. Polls avant l'échéance : idle + retry_after_sec,
// aucun ré-horodatage. Le +5 s seul ne ferme pas la course entre deux
// polls simultanés de la seconde vérification ; c'est le CAS (déjà
// exposé par les trois backends store) qui garantit un seul service du
// même command_id. Sans CAS : fail-closed, rien servi.
export const YOURCUT_SECOND_VERIFY_AFTER_SEC = 5;
// Exécutions longues (décision Nlox 2026-12-24 01:14 CET : « Maximum
// 1 heure ») : lecture stricte réconciliée cycle16 agent-11 — 3600 s
// est le TOTAL depuis le dispatch, pas une grâce après expiration.
// Un résultat servi avant expiration reste donc accepté jusqu'à
// dispatch + 3600 s inclus (grâce = 3600 - 600 = 3000 s après
// expiresAt) ; au-delà, command_expired terminal. Le service (poll)
// reste borné par expiresAt (dispatch + 600 s, grâce horloge +660 au
// plus) : seule l'acceptation du résultat est prolongée, pas le
// consentement de service. Jamais 600 + 3600 = 4200 s.
// L'ancre est stockée en millisecondes au dispatch
// (resultDeadlineAtMs = dispatchMs + 3_600_000) pour que la borne
// incluse soit exacte à la milliseconde (une comparaison en secondes
// floor accepterait jusqu'à 3600,999 s). Legacy sans ce champ :
// aucune grâce (ancien refus après expiresAt), pas d'extension
// rétroactive. Champ présent mais incohérent avec expiresAt
// (±1000 ms, floor de expiresAt) : command_malformed (anti-forge).
export const YOURCUT_RESULT_DEADLINE_SEC = 3600;
export const YOURCUT_RESULT_GRACE_SEC =
  YOURCUT_RESULT_DEADLINE_SEC - YOURCUT_COMMAND_TTL_SEC; // 3000
// Orphelines pending (agent-18 §3.2) : une commande pending absente
// de la file de son appareil (file corrompue purgée, tronquée
// slice(-50), TTL file écoulé) ne sera jamais servie. Grâce de 2 s
// après createdAt pour ne pas confondre l'orpheline avec la fenêtre
// dispatch (commande écrite avant l'ajout en file, deux écritures
// store non atomiques).
const ORPHAN_GRACE_MS = 2_000;
const GRANTABLE_SCOPES = ["quantum:yourcut:read", "quantum:yourcut:write", "quantum:full"];
/** Scopes effectifs transportables : filtrés + dédupliqués, ordre stable. */
export function filterGrantedScopes(scopes) {
  const set = new Set(Array.isArray(scopes) ? scopes : []);
  return GRANTABLE_SCOPES.filter((s) => set.has(s));
}
/**
 * JSON canonique strict (F4 cycle16) : clés triées récursivement,
 * valeurs non JSON rejetées (undefined/fonction/symbole/bigint,
 * nombre non fini, circulaire, objet non simple) au lieu d'être
 * hashées de travers ou silencieusement perdues par JSON.stringify.
 */
export function canonicalJson(value, seen = new Set()) {
  if (value === null || typeof value === "boolean" || typeof value === "string")
    return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("nombre non fini non JSON");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) throw new TypeError("structure circulaire non JSON");
    seen.add(value);
    const out = `[${value.map((v) => canonicalJson(v, seen)).join(",")}]`;
    seen.delete(value);
    return out;
  }
  if (typeof value === "object") {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null)
      throw new TypeError("objet non simple non JSON");
    if (seen.has(value)) throw new TypeError("structure circulaire non JSON");
    seen.add(value);
    const out = `{${Object.keys(value).sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k], seen)}`).join(",")}}`;
    seen.delete(value);
    return out;
  }
  throw new TypeError(`valeur ${typeof value} non JSON`);
}

/**
 * F4 (cycle16) : intégrité de la commande stockée. Le HMAC lie
 * commandId, deviceId, subjectHash, tool, action, args, scopes
 * (ordre canonique filtré : la permutation F6 reste valide,
 * l'élargissement non) et expiresAt. Qui écrit le store sans le
 * pepper ne peut plus altérer une commande pending/dispatched sans
 * invalider le poll et le résultat. Intégrité seulement : les args
 * restent en clair dans le store. Exporté pour les fixtures de test
 * de l'intégrateur (le pepper est fourni par l'appelant, jamais lu ici).
 */
export function computeYourcutCommandHash(pepper, cmd) {
  if (typeof pepper !== "string" || !pepper || !cmd || typeof cmd !== "object")
    return null;
  try {
    return createHmac("sha256", pepper).update(`yourcut-command-v1:${canonicalJson({
      commandId: cmd.commandId ?? null,
      deviceId: cmd.deviceId ?? null,
      subjectHash: cmd.subjectHash ?? null,
      tool: cmd.tool ?? null,
      action: cmd.action ?? null,
      args: cmd.args ?? null,
      grantedScopes: filterGrantedScopes(cmd.grantedScopes),
      expiresAt: cmd.expiresAt ?? null,
    })}`).digest("hex");
  } catch { return null; }
}
const scopeCovers = (granted, required) =>
  granted.includes("quantum:full") || granted.includes(required) ||
  (required === "quantum:yourcut:read" && granted.includes("quantum:yourcut:write"));
const ERROR_CODE_RE = /^[a-z][a-z0-9_]{0,63}$/;
const ID_DETAIL_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/;

export class YourcutDeviceError extends Error {
  constructor(code, message, { details = null, retryable = false } = {}) {
    super(message);
    this.name = "YourcutDeviceError";
    this.code = code;
    this.safe = true;
    this.retryable = retryable === true;
    if (details) this.details = details;
  }
}

const hash = (value) => createHash("sha256").update(String(value)).digest("hex");
const normalizeCode = (code) => String(code ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const bounded = (value, max) => String(value ?? "").slice(0, max);

/**
 * Capacités sûres : intersection avec les 117 actions branchées.
 * Tolère le préfixe d'outil (`yourcut.project_list`, forme que le client
 * web annonce naturellement) et les espaces, puis normalise en noms nus :
 * l'allowlist reste stricte, un exclu préfixé (`yourcut.community_catalog`)
 * reste refusé. Sans cette normalisation, l'intersection tombait à vide
 * en silence et tout dispatch rendait `unsupported_action` (audit 03).
 */
export function safeCapabilities(capabilities) {
  if (!Array.isArray(capabilities)) return [];
  return [...new Set(capabilities
    .map((c) => (typeof c === "string" ? c.trim().replace(/^yourcut\./i, "") : c))
    .filter((c) => ACTION_SET.has(c)))].sort();
}

/** Détails d'erreur appareil postables : allowlist stricte (relay.py). */
export function safeErrorDetails(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const safe = {};
  if (typeof raw.approval_request_id === "string" && ID_DETAIL_RE.test(raw.approval_request_id))
    safe.approval_request_id = raw.approval_request_id;
  if (["none", "plan", "enhanced"].includes(raw.approval_level))
    safe.approval_level = raw.approval_level;
  if (ACTION_SET.has(raw.action)) safe.action = raw.action;
  if (typeof raw.missing_scope === "string" &&
      /^quantum:yourcut:(read|write)$/.test(raw.missing_scope))
    safe.missing_scope = raw.missing_scope;
  for (const key of ["missing", "malformed"]) {
    const values = raw[key];
    if (Array.isArray(values) && values.length <= 16 &&
        values.every((v) => typeof v === "string" && ERROR_CODE_RE.test(v)))
      safe[key] = [...values];
  }
  return safe;
}

export function createYourcutDeviceService({ store, now = () => Date.now(), baseUrl = null, subjectPepper = null, dispatchPaused = false } = {}) {
  // Pause dispatch (voie B drainage pepper, cycle20 agent-04) : refus
  // typé des NOUVEAUX dispatch seulement ; poll, résultat, subject-hash
  // et appairage continuent pour laisser le vol atterrir (600 s). Lu à
  // la construction du service (via createApp) : basculer la variable
  // d'environnement exige une nouvelle instance (redéploiement), et le
  // code du drapeau doit être déployé AVANT la bascule pepper, sinon
  // les pending pré-bascule meurent subject_hash_mismatch malgré la pause.
  const paused = dispatchPaused === true;
  // Pepper serveur seul (jamais descendu/journalisé). Absent/trop court =
  // fail-closed SERVEUR : dispatch refusé (subject_hash_unavailable),
  // poll ne sert rien (commandes conservées jusqu'à expiration ou retour
  // du pepper), jamais de repli « legacy » qui servirait des lectures.
  const pepper = typeof subjectPepper === "string" && subjectPepper.length >= 32
    ? subjectPepper : null;
  const subjectHashFor = (subject) => pepper && typeof subject === "string" && subject
    ? createHmac("sha256", pepper).update(`yourcut-subject-v1:${subject}`).digest("hex")
    : null;
  // F4 : hash absent/tronqué/non hex, pepper absent ou contenu altéré
  // (y compris args devenus non JSON dans le store) = invalide.
  const commandHashValid = (cmd) => {
    if (!pepper || typeof cmd?.commandHash !== "string" ||
        !/^[0-9a-f]{64}$/.test(cmd.commandHash)) return false;
    const expected = computeYourcutCommandHash(pepper, cmd);
    if (!expected) return false;
    const a = Buffer.from(expected, "hex");
    const b = Buffer.from(cmd.commandHash, "hex");
    return a.length === b.length && timingSafeEqual(a, b);
  };
  if (!store) throw new Error("yourcut-device: store requis");
  const nowIso = () => new Date(now()).toISOString();
  const pairKey = (code) => `yourcut-pair:${hash(normalizeCode(code))}`;
  const pairingStatusKey = (id) => `yourcut-pairing-status:${id}`;
  const deviceKey = (id) => `yourcut-device:${id}`;
  const revokedKey = (id) => `yourcut-revoked:${id}`;
  const indexKey = (subject) => `yourcut-devices:${hash(subject)}`;
  const queueKey = (id) => `yourcut-queue:${id}`;
  const commandKey = (id) => `yourcut-command:${id}`;
  // Échéance résultat (ms) ou null si legacy sans grâce ; "malformed"
  // si le champ stocké est présent mais incohérent avec expiresAt.
  function resultDeadlineMs(cmd) {
    if (cmd.resultDeadlineAtMs === undefined) return null;
    if (!Number.isFinite(cmd.resultDeadlineAtMs) || !Number.isFinite(cmd.expiresAt))
      return "malformed";
    const expected = (cmd.expiresAt - YOURCUT_COMMAND_TTL_SEC
      + YOURCUT_RESULT_DEADLINE_SEC) * 1000;
    return Math.abs(cmd.resultDeadlineAtMs - expected) <= 1000
      ? cmd.resultDeadlineAtMs : "malformed";
  }

  // Réconciliation orpheline : pending + absente de la file (après la
  // grâce anti-course) = échec terminal typé queue_corrupt_purged,
  // au lieu d'un pending trompeur « ne redispatche pas » jusqu'au TTL
  // store puis unknown (perte silencieuse, agent-18 §3.2). Le store
  // n'a pas d'index commandes-par-appareil : la réconciliation se
  // fait au point d'observation (commandStatus, attente dispatch),
  // seule surface où l'orpheline est identifiable. Rien n'a été
  // servi ni exécuté pour une orpheline : re-dispatcher est sûr.
  async function reconcileOrphan(cmd) {
    if (!cmd || cmd.status !== "pending") return cmd;
    const created = Date.parse(cmd.createdAt ?? "");
    if (Number.isFinite(created) && now() - created < ORPHAN_GRACE_MS) return cmd;
    const rawQueue = await store.get(queueKey(cmd.deviceId));
    if (Array.isArray(rawQueue) && rawQueue.includes(cmd.commandId)) return cmd;
    cmd.status = "failed";
    cmd.result = { error: { code: "queue_corrupt_purged" } };
    cmd.finishedAt = nowIso();
    await store.set(commandKey(cmd.commandId), cmd, COMMAND_TTL_SEC);
    return cmd;
  }
  // Diagnostic d'une pending encore en file mais bloquée par une
  // corruption (sujet appareil invalide, file non-tableau) : le
  // statut reste pending (préservée, servable après réparation avant
  // expiration) mais l'appelant reçoit le motif au lieu du conseil
  // trompeur « appareil pas encore revenu, ne redispatche pas ».
  async function pendingWarning(cmd) {
    if (!cmd || cmd.status !== "pending") return null;
    const rawQueue = await store.get(queueKey(cmd.deviceId));
    if (rawQueue != null && !Array.isArray(rawQueue)) return "queue_corrupt_purged";
    const dev = await store.get(deviceKey(cmd.deviceId));
    if (dev && !(typeof dev.subject === "string" && dev.subject.length > 0))
      return "device_subject_corrupt";
    if (!pepper) return "subject_hash_unavailable";
    return null;
  }

  function randomCodeChars(n) {
    const limit = 256 - (256 % CODE_ALPHABET.length);
    const out = [];
    while (out.length < n) {
      for (const b of randomBytes(n * 2)) {
        if (b < limit) out.push(CODE_ALPHABET[b % CODE_ALPHABET.length]);
        if (out.length === n) break;
      }
    }
    return out;
  }
  const isRevoked = async (id) => Boolean(await store.get(revokedKey(id)));
  async function freshDevice(id) {
    if (!id) return null;
    const [revoked, d] = await Promise.all([store.get(revokedKey(id)), store.get(deviceKey(id))]);
    if (revoked || !d || d.revoked) return null;
    if (!Number.isFinite(d.expiresAt) || d.expiresAt <= now()) return null;
    return d;
  }
  function publicDevice(d) {
    return {
      device_id: d.deviceId, name: d.name,
      online: now() - Date.parse(d.lastSeenAt) < 90_000,
      capabilities: d.capabilities, paired_at: d.pairedAt, last_seen_at: d.lastSeenAt,
    };
  }
  async function listDevices(subject) {
    const ids = (await store.get(indexKey(subject))) ?? [];
    const found = await Promise.all(ids.map((id) => freshDevice(id)));
    return found.filter((d) => d && d.subject === subject).map(publicDevice)
      .sort((a, b) => Number(b.online) - Number(a.online) ||
        Date.parse(b.last_seen_at || 0) - Date.parse(a.last_seen_at || 0));
  }
  async function tombstone(id) {
    if (typeof store.setIfAbsent === "function")
      await store.setIfAbsent(revokedKey(id), { revokedAt: nowIso() }, DEVICE_TTL_SEC);
    else await store.set(revokedKey(id), { revokedAt: nowIso() }, DEVICE_TTL_SEC);
  }
  async function revokeById(deviceId) {
    await tombstone(deviceId);
    const d = await store.get(deviceKey(deviceId));
    if (d) { d.revoked = true; await store.set(deviceKey(deviceId), d, DEVICE_TTL_SEC); }
    await store.delete(queueKey(deviceId));
  }
  const notLinked = (tool = null) => ({
    status: "device_not_linked", device_linked: false,
    ...(tool ? { tool } : {}),
    note: "Aucun appareil YourCut lié à ce compte Quantum : appelle yourcut.pairing_start et fais saisir le code dans YourCut (connexion Quantum). Rien n'a été lu ni modifié, n'invente aucun projet.",
  });

  return {
    protocol: YOURCUT_RELAY_PROTOCOL,

    async pairingStart(subject) {
      // Pepper dédié absent = aucun code émis (cycle19 agent-04) :
      // émettre puis refuser au claim gaspillerait un code et lierait
      // un appareil sans subject_hash. Refus typé, rien en store.
      if (!pepper) throw new YourcutDeviceError("subject_hash_unavailable",
        "Pepper serveur non configuré : appairage refusé avant émission du code, réessaie après correction serveur.");
      const chars = randomCodeChars(8);
      const code = `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
      const pairingId = `pair_${randomBytes(9).toString("base64url")}`;
      const expiresAt = now() + PAIRING_TTL_SEC * 1000;
      await store.set(pairKey(code),
        { subject, pairingId, codeNormalized: normalizeCode(code), expiresAt }, PAIRING_TTL_SEC);
      await store.set(pairingStatusKey(pairingId),
        { subject, status: "pending", expiresAt, deviceId: null }, PAIRING_TTL_SEC + 3600);
      return {
        protocol: YOURCUT_RELAY_PROTOCOL, code, pairing_id: pairingId,
        expires_in_sec: PAIRING_TTL_SEC,
        claim_url: baseUrl ? `${baseUrl.replace(/\/$/, "")}/yourcut/pair/claim` : "/yourcut/pair/claim",
        instructions: "Dans YourCut : connexion Quantum > Lier cet appareil, saisis ce code et confirme le compte affiché. Code à usage unique, expire dans 10 minutes. Suis l'état avec yourcut.pairing_status.",
      };
    },

    async pairingStatus(subject, pairingId) {
      const rec = pairingId ? await store.get(pairingStatusKey(pairingId)) : null;
      if (!rec || rec.subject !== subject) return { status: "unknown", pairing_id: pairingId ?? null };
      const status = rec.status === "pending" && rec.expiresAt <= now() ? "expired" : rec.status;
      return {
        status, pairing_id: pairingId, device_id: rec.deviceId ?? null,
        expires_at: new Date(rec.expiresAt).toISOString(),
        note: status === "claimed" ? "Appareil lié : vérifie avec yourcut.device_status."
          : status === "pending" ? "En attente de la saisie du code dans YourCut."
          : "Code expiré : relance yourcut.pairing_start.",
      };
    },

    /** Réclamation par l'appareil (code = preuve, usage unique). */
    async pairingClaim(code, { deviceName, capabilities } = {}) {
      // Refus AVANT lecture/consommation : le code reste utilisable
      // une fois le pepper corrigé (cycle19 agent-04).
      if (!pepper) throw new YourcutDeviceError("subject_hash_unavailable",
        "Pepper serveur non configuré : appairage refusé avant consommation du code, réessaie après correction serveur.");
      const pending = await store.get(pairKey(code));
      if (!pending) throw new YourcutDeviceError("pairing-unknown-code", "Code inconnu, expiré ou déjà utilisé.");
      if (pending.expiresAt <= now()) throw new YourcutDeviceError("pairing-expired", "Code expiré : génère un nouveau code.");
      const consumed = await store.consume(pairKey(code));
      if (!consumed || consumed.pairingId !== pending.pairingId)
        throw new YourcutDeviceError("pairing-unknown-code", "Code inconnu, expiré ou déjà utilisé.");
      const deviceId = `ycdev_${randomBytes(9).toString("base64url")}`;
      const deviceToken = randomBytes(32).toString("base64url");
      const device = {
        deviceId, subject: pending.subject, tokenHash: hash(deviceToken),
        name: bounded(deviceName ?? "YourCut local", 80) || "YourCut local",
        capabilities: safeCapabilities(capabilities),
        pairedAt: nowIso(), lastSeenAt: nowIso(), revoked: false,
        expiresAt: now() + DEVICE_TTL_SEC * 1000,
      };
      await store.set(deviceKey(deviceId), device, DEVICE_TTL_SEC);
      const ids = (await store.get(indexKey(pending.subject))) ?? [];
      const next = [...new Set([...ids, deviceId])];
      for (const evicted of next.slice(0, Math.max(0, next.length - MAX_DEVICES_PER_ACCOUNT)))
        await revokeById(evicted);
      await store.set(indexKey(pending.subject), next.slice(-MAX_DEVICES_PER_ACCOUNT), DEVICE_TTL_SEC);
      if (pending.pairingId)
        await store.set(pairingStatusKey(pending.pairingId),
          { subject: pending.subject, status: "claimed", expiresAt: pending.expiresAt, deviceId }, 3600);
      const subjectHash = subjectHashFor(pending.subject);
      return {
        device_id: deviceId, device_token: deviceToken, protocol: YOURCUT_RELAY_PROTOCOL,
        // L2 : même hash que les commandes ; sujet brut jamais descendu.
        subject_hash: subjectHash,
        subject_fingerprint: subjectHash ? subjectHash.slice(0, 12) : null,
        capabilities: device.capabilities,
        // Reçu vs accepté : le client détecte seul un format non reconnu
        // (capacités envoyées mais intersection vide) au lieu d'un
        // appairage « lié » silencieux qui refusera tout dispatch.
        capabilities_received: Array.isArray(capabilities) ? capabilities.length : 0,
        ...(device.capabilities.length === 0
          ? { capabilities_warning: "none_accepted" } : {}),
        note: "Jeton d'appareil à stocker dans le coffre YourCut (jamais affiché, jamais journalisé). Révocable à tout moment, expire au plus tard dans 90 jours.",
      };
    },

    async authenticateDevice(deviceId, token) {
      if (!deviceId || !token) return null;
      const d = await freshDevice(deviceId);
      if (!d) return null;
      const a = Buffer.from(d.tokenHash, "hex");
      const b = Buffer.from(hash(token), "hex");
      if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
      d.lastSeenAt = nowIso();
      await store.set(deviceKey(deviceId), d, DEVICE_TTL_SEC);
      if (await isRevoked(deviceId)) return null;
      return d;
    },

    async deviceStatus(subject) {
      const devices = await listDevices(subject);
      const subjectHash = subjectHashFor(subject);
      return {
        device_linked: devices.length > 0, devices,
        // Empreinte compte (12 hex du HMAC) pour comparaison propriétaire ;
        // jamais le hash complet ni le sujet brut sur cette surface.
        subject_fingerprint: subjectHash ? subjectHash.slice(0, 12) : null,
        note: devices.length
          ? "Appareil lié : les outils yourcut.* dispatchent vers YourCut, approbations plan/enhanced sur l'appareil."
          : "Aucun appareil lié : appelle yourcut.pairing_start puis fais saisir le code dans YourCut (connexion Quantum).",
      };
    },

    /** Révocation par le compte (outil MCP) : refus sans oracle. */
    async revokeDevice(subject, deviceId) {
      const d = await store.get(deviceKey(deviceId));
      if (!d || d.subject !== subject)
        return { revoked: false, status: "device_not_linked", device_linked: false,
          note: "Aucun appareil YourCut de ce compte avec cet id : rien révoqué." };
      await revokeById(deviceId);
      return { revoked: true, device_id: deviceId };
    },

    /** Révocation par l'appareil lui-même (jeton appareil authentifié). */
    async revokeSelf(device) {
      await revokeById(device.deviceId);
      return { revoked: true, device_id: device.deviceId, status: "revoked" };
    },

    /**
     * Poll appareil : au plus une commande, capacités re-intersectées.
     * Heartbeat autoritatif : `lastSeenAt` avance à CHAQUE poll réussi,
     * capacités fournies ou non (sinon un client qui ne renvoie pas ses
     * capacités paraît hors ligne alors qu'il poll). Un tableau qui
     * s'intersecte à vide n'écrase jamais des capacités connues : un
     * poll `[]`/mal formaté ne doit pas casser un claim correct.
     */
    async poll(device, { capabilities } = {}) {
      const fresh = await freshDevice(device.deviceId);
      if (!fresh) return { status: "revoked", revoked: true };
      let capabilitiesWarning = null;
      if (capabilities !== undefined) {
        const next = safeCapabilities(capabilities);
        if (next.length === 0 && (fresh.capabilities ?? []).length > 0) {
          capabilitiesWarning = "empty_ignored";
        } else {
          fresh.capabilities = next;
          if (next.length === 0 && Array.isArray(capabilities) && capabilities.length > 0)
            capabilitiesWarning = "none_accepted";
        }
      }
      fresh.lastSeenAt = nowIso();
      await store.set(deviceKey(fresh.deviceId), fresh, DEVICE_TTL_SEC);
      if (await isRevoked(fresh.deviceId)) return { status: "revoked", revoked: true };
      const meta = {
        capabilities: fresh.capabilities,
        capabilities_received: capabilities === undefined
          ? null : (Array.isArray(capabilities) ? capabilities.length : 0),
        ...(capabilitiesWarning ? { capabilities_warning: capabilitiesWarning } : {}),
        last_seen_at: fresh.lastSeenAt,
      };
      // F2 (cycle12) : file corrompue non-tableau = traitée comme vide
      // et purgée, jamais un TypeError qui bloque durablement le poll.
      const rawQueue = await store.get(queueKey(fresh.deviceId));
      const queueCorrupt = rawQueue != null && !Array.isArray(rawQueue);
      const queue = Array.isArray(rawQueue) ? rawQueue : [];
      const subjectValid = typeof fresh.subject === "string" && fresh.subject.length > 0;
      // F2 idle silencieux (agent-18 §3.2) : toute corruption qui
      // bloque le service est nommée dans la réponse poll au lieu
      // d'un idle nu. relay_warning = motif principal (compat),
      // relay_warnings = tous les motifs actifs.
      const relayWarnings = [
        ...(!subjectValid ? ["device_subject_corrupt"] : []),
        ...(queueCorrupt ? ["queue_corrupt_purged"] : []),
        ...(!pepper ? ["subject_hash_unavailable"] : []),
      ];
      const warningMeta = relayWarnings.length
        ? { relay_warning: relayWarnings[0], relay_warnings: relayWarnings } : {};
      const nowSec = Math.floor(now() / 1000);
      // Fail-closed + défense en profondeur : le poll RE-VALIDE chaque
      // commande stockée (forme, scopes, hash, tool↔action) au lieu de
      // faire confiance à l'écriture du dispatch. Legacy pré-L2 et
      // commande corrompue sont indistinguables (un champ manquant) :
      // les deux échouent fermé, jamais servis, jamais d'expires_at
      // frais ré-émis. La file est réécrite UNE fois (retraits accumulés,
      // pas de résurrection d'ID expiré par réécritures successives).
      const remaining = [];
      let served = null;
      let verifyRetryAfterSec = null;
      const failStored = async (cmd, code, details = null, keyId = cmd.commandId) => {
        cmd.status = "failed";
        cmd.result = { error: { code, ...(details ?? {}) } };
        cmd.finishedAt = nowIso();
        await store.set(commandKey(keyId), cmd, COMMAND_TTL_SEC);
      };
      for (const commandId of queue) {
        // Service unique déjà fait, ou première commande en attente de
        // sa seconde vérification : les suivantes restent en file
        // (ordre FIFO, aucun dépassement pendant les 5 s).
        if (served || verifyRetryAfterSec !== null) { remaining.push(commandId); continue; }
        const cmd = await store.get(commandKey(commandId));
        // Entrée absente/terminale/autre appareil/autre sujet : retirée de
        // CETTE file, commande jamais servie ici (refus sans oracle).
        if (!cmd || cmd.status !== "pending" || cmd.deviceId !== fresh.deviceId) continue;
        if (cmd.subject !== fresh.subject) {
          // Sujet d'appareil corrompu (vide/non-chaîne) : préserver les
          // commandes d'un sujet valide au lieu de les déqueue-er ; elles
          // redeviennent servables après réparation de l'enregistrement.
          // Exception (agent-18 §3.2) : une commande déjà expirée ne
          // redeviendra jamais servable — échec terminal au lieu d'une
          // préservation indéfinie re-scannée à chaque poll.
          if (!subjectValid) {
            if (Number.isFinite(cmd.expiresAt) && cmd.expiresAt <= nowSec)
              await failStored(cmd, "command_expired", null, commandId);
            else remaining.push(commandId);
          }
          continue;
        }
        if (Number.isFinite(cmd.expiresAt) && cmd.expiresAt <= nowSec) {
          await failStored(cmd, "command_expired", null, commandId); // consentement périmé
          continue;
        }
        const granted = filterGrantedScopes(cmd.grantedScopes);
        const malformed =
          cmd.commandId !== commandId ||
          !ACTION_SET.has(cmd.action) || cmd.tool !== `yourcut.${cmd.action}` ||
          !Array.isArray(cmd.grantedScopes) ||
          // F6 (cycle16) : comparaison en ensemble, pas en ordre.
          // filterGrantedScopes déduplique et écarte les inconnus :
          // l'égalité des longueurs prouve donc « mêmes scopes, sans
          // doublon ni inconnu » ; seul l'ordre stocké cesse d'être
          // significatif (déploiement mixte). Servi en ordre canonique.
          granted.length !== cmd.grantedScopes.length ||
          typeof cmd.subjectHash !== "string" || !/^[0-9a-f]{64}$/.test(cmd.subjectHash) ||
          !Number.isFinite(cmd.expiresAt) ||
          // F1 (cycle12) + grâce horloge (agent-20) : borne
          // supérieure TTL + 60 s — une commande légitime a
          // expiresAt - now <= 600 s à horloge monotone, <= 660 s
          // après un recul NTP/écart d'instances de 60 s au plus ;
          // au-delà, donnée stockée corrompue/forgée, le
          // consentement n'est pas borné.
          cmd.expiresAt > nowSec + MAX_EXPIRES_AHEAD_SEC;
        if (malformed) { await failStored(cmd, "command_malformed", null, commandId); continue; }
        if (!pepper) { remaining.push(commandId); continue; } // transitoire : non servie, conservée
        // F2 (cycle12) : sujet vide/non-chaîne -> hash null ; échec typé
        // terminal au lieu du TypeError de Buffer.from(null).
        const expectedHash = subjectHashFor(fresh.subject);
        if (!expectedHash) { await failStored(cmd, "command_malformed", null, commandId); continue; }
        const expected = Buffer.from(expectedHash, "hex");
        const storedHash = Buffer.from(cmd.subjectHash, "hex");
        if (expected.length !== storedHash.length || !timingSafeEqual(expected, storedHash)) {
          await failStored(cmd, "subject_hash_mismatch", null, commandId);
          continue;
        }
        // Résolution combinée cycle17 (agent-13) : ordre sémantique
        // F4 -> scope -> F3 AVANT l'horodatage double poll. Un premier
        // poll invalide (altération, scope insuffisant, capacité
        // retirée) échoue terminalement sans créer d'attente de
        // seconde vérification ; un premier poll valide horodate ;
        // la seconde vérification repasse par TOUTE cette boucle
        // (expiration, forme F6, sujet, F4, scope, F3) avant le CAS,
        // donc une altération ou un retrait pendant les 5 s est
        // détecté avant service, jamais servi.
        // F4 (cycle16) : intégrité du contenu stocké, avant scope et
        // capacité — une altération est command_malformed terminal,
        // jamais servie. Legacy sans commandHash : même échec fermé.
        if (!commandHashValid(cmd)) {
          await failStored(cmd, "command_malformed", null, commandId);
          continue;
        }
        const requiredScope = TOOL_SCOPE[cmd.tool] ?? "quantum:yourcut:write";
        if (!scopeCovers(granted, requiredScope)) {
          await failStored(cmd, "insufficient_scope",
            { missing_scope: requiredScope, action: cmd.action }, commandId);
          continue;
        }
        // F3 (cycle16) : capacité re-contrôlée au poll, pas seulement
        // au dispatch. Une ré-annonce non vide sans l'action est un
        // retrait explicite (la liste vide reste empty_ignored plus
        // haut) : commande non servie, échec terminal typé
        // unsupported_action — sémantique (a) agent-04 cycle15, à
        // confirmer par l'intégrateur ; alternative (b) = conserver
        // pending jusqu'à expiration/ré-annonce.
        if (!(fresh.capabilities ?? []).includes(cmd.action)) {
          await failStored(cmd, "unsupported_action", { action: cmd.action }, commandId);
          continue;
        }
        // --- Double poll +5 s (voir constantes en tête) ---
        if (typeof store.cas !== "function") {
          // Fail-closed : sans transition atomique, deux polls de la
          // seconde vérification pourraient servir deux fois.
          remaining.push(commandId);
          verifyRetryAfterSec = YOURCUT_SECOND_VERIFY_AFTER_SEC;
          continue;
        }
        if (cmd.verifyAfterSec === undefined) {
          // Première vérification : horodater, ne rien servir.
          const stamped = { ...cmd, firstPollAtSec: nowSec,
            verifyAfterSec: nowSec + YOURCUT_SECOND_VERIFY_AFTER_SEC };
          await store.cas(commandKey(commandId), cmd, stamped, COMMAND_TTL_SEC);
          // CAS perdu = un poll concurrent a horodaté (ou servi) :
          // dans les deux cas ce poll ne sert rien.
          remaining.push(commandId);
          verifyRetryAfterSec = YOURCUT_SECOND_VERIFY_AFTER_SEC;
          continue;
        }
        // Cohérence de l'horodatage (ajout résolution combinée) :
        // verifyAfterSec/firstPollAtSec ne sont pas liés par le
        // commandHash F4 (ils naissent après le dispatch) ; un
        // horodatage incohérent ou antérieur au dispatch
        // (expiresAt - TTL - grâce horloge 60 s) est forgé/corrompu.
        // Résiduel assumé : un horodatage cohérent pré-écrit par un
        // écrivain du store reste indiscernable d'un vrai premier
        // poll (le CAS garantit toujours un seul service) ; le lier
        // par MAC pepper est une décision intégrateur, non prise ici.
        if (!Number.isFinite(cmd.verifyAfterSec) ||
            !Number.isFinite(cmd.firstPollAtSec) ||
            cmd.verifyAfterSec !== cmd.firstPollAtSec + YOURCUT_SECOND_VERIFY_AFTER_SEC ||
            cmd.firstPollAtSec < cmd.expiresAt - YOURCUT_COMMAND_TTL_SEC - 60 ||
            cmd.firstPollAtSec >= cmd.expiresAt) {
          await failStored(cmd, "command_malformed", null, commandId);
          continue;
        }
        if (nowSec < cmd.verifyAfterSec) {
          remaining.push(commandId);
          verifyRetryAfterSec = cmd.verifyAfterSec - nowSec;
          continue;
        }
        // Seconde (et unique) vérification : re-validation complète
        // déjà faite dans cette passe ; transition atomique unique.
        const dispatched = { ...cmd, status: "dispatched", dispatchedAt: nowIso() };
        // Rétention store couvrant la borne résultat dispatch + 3600 s
        // (= expiresAt + 3000 s) + 600 s de marge : sans elle,
        // COMMAND_TTL_SEC = 3600 s depuis le dispatch expirerait
        // exactement à l'échéance inclusive (course d'éviction,
        // agent-04 §3.1). La rétention n'est pas un consentement :
        // après l'échéance le résultat reste refusé, la marge sert à
        // répondre command_expired plutôt que unknown.
        const recordTtlSec = Math.max(COMMAND_TTL_SEC,
          cmd.expiresAt + YOURCUT_RESULT_GRACE_SEC - nowSec + 600);
        const won = await store.cas(commandKey(commandId), cmd, dispatched, recordTtlSec);
        if (!won) {
          // Un poll concurrent a gagné la seconde vérification (ou
          // l'état a changé) : ce poll ne sert rien. L'id peut être
          // réécrit en file par la réécriture ci-dessous ; le statut
          // dispatched le fera écarter au poll suivant, jamais re-servi.
          remaining.push(commandId);
          verifyRetryAfterSec = YOURCUT_SECOND_VERIFY_AFTER_SEC;
          continue;
        }
        cmd.status = "dispatched";
        cmd.dispatchedAt = dispatched.dispatchedAt;
        served = { status: "command", ...meta, ...warningMeta, command: {
          command_id: cmd.commandId, action: cmd.action, tool: cmd.tool, args: cmd.args,
          granted_scopes: granted,
          subject_hash: cmd.subjectHash,
          expires_at: cmd.expiresAt,
        } };
      }
      if (queueCorrupt || remaining.length !== queue.length)
        await store.set(queueKey(fresh.deviceId), remaining, COMMAND_TTL_SEC);
      if (served) return served;
      return { status: "idle", ...meta, ...warningMeta, command: null,
        ...(verifyRetryAfterSec !== null
          ? { verification_pending: true, retry_after_sec: verifyRetryAfterSec } : {}) };
    },

    /** Résultat appareil : corrélé, borné, erreur assainie. */
    async reportResult(device, commandId, { ok, result } = {}) {
      const fresh = await freshDevice(device?.deviceId);
      if (!fresh || fresh.subject !== device.subject)
        throw new YourcutDeviceError("unknown_command", "Commande inconnue pour cet appareil.");
      const cmd = await store.get(commandKey(commandId));
      if (!cmd || cmd.deviceId !== device.deviceId || cmd.subject !== device.subject)
        throw new YourcutDeviceError("unknown_command", "Commande inconnue pour cet appareil.");
      if (cmd.status === "done" || cmd.status === "failed")
        return { status: cmd.status, command_id: commandId, already: true };
      // Fail-closed résultat : l'expiration borne aussi l'acceptation,
      // pas seulement le poll. Un résultat après expires_at (ou pour une
      // commande legacy/corrompue sans expiration) n'est JAMAIS `done` :
      // échec typé terminal, le résultat rapporté est jeté. Idempotence
      // ci-dessus : un `done` accepté dans la fenêtre le reste.
      const failResult = async (code) => {
        cmd.status = "failed"; cmd.result = { error: { code } };
        cmd.finishedAt = nowIso();
        await store.set(commandKey(commandId), cmd, COMMAND_TTL_SEC);
        return { status: "failed", command_id: commandId, error: { code } };
      };
      if (!Number.isFinite(cmd.expiresAt)) return failResult("command_malformed");
      // F1 (cycle12) + grâce horloge (agent-20) : même borne
      // supérieure qu'au poll, pour ne pas rejeter en failed un
      // effet déjà exécuté après un recul d'horloge <= 60 s.
      if (cmd.expiresAt > Math.floor(now() / 1000) + MAX_EXPIRES_AHEAD_SEC)
        return failResult("command_malformed");
      // Borne longue (décision 01:14 CET, lecture stricte agent-11) :
      // résultat accepté jusqu'à dispatch + 3600 s inclus, réception
      // serveur en millisecondes (l'heure déclarée par l'appareil ne
      // compte jamais). Legacy sans resultDeadlineAtMs : aucune
      // grâce, ancien refus dès expiresAt atteint. Avant cette borne,
      // un statut pending tombe dans le refus command_not_dispatched
      // ci-dessous (jamais servie = jamais done, même dans la grâce).
      const deadlineMs = resultDeadlineMs(cmd);
      if (deadlineMs === "malformed") return failResult("command_malformed");
      if (deadlineMs === null
        ? cmd.expiresAt <= Math.floor(now() / 1000)
        : now() > deadlineMs)
        return failResult("command_expired");
      // F4 (cycle16) : intégrité re-vérifiée au résultat — altération
      // après service, legacy sans hash ou pepper absent/roté =
      // jamais `done`, échec typé terminal (rotation : voir F5 ops).
      if (!commandHashValid(cmd)) return failResult("command_malformed");
      if (cmd.status === "pending")
        // Jamais pollée = jamais servie : résultat refusé, commande
        // conservée pending (l'appareil peut encore la poller à temps).
        throw new YourcutDeviceError("command_not_dispatched",
          "Commande jamais servie à cet appareil (poll requis avant résultat) : résultat refusé, rien accepté.");
      if (cmd.status !== "dispatched") return failResult("command_malformed");
      let stored = result ?? null;
      try {
        if (JSON.stringify(stored)?.length > MAX_RESULT_BYTES)
          stored = { error: { code: "result_too_large" } }, ok = false;
      } catch { stored = { error: { code: "invalid_result" } }; ok = false; }
      if (ok !== true) {
        const rawError = stored && typeof stored === "object" ? stored.error : null;
        const code = typeof rawError?.code === "string" && ERROR_CODE_RE.test(rawError.code)
          ? rawError.code : "backend_error";
        stored = { error: { code, ...safeErrorDetails(rawError) } };
      }
      cmd.status = ok === true ? "done" : "failed";
      cmd.result = stored;
      cmd.finishedAt = nowIso();
      await store.set(commandKey(commandId), cmd, COMMAND_TTL_SEC);
      return { status: cmd.status, command_id: commandId };
    },

    async commandStatus(subject, commandId) {
      let cmd = commandId ? await store.get(commandKey(commandId)) : null;
      if (!cmd || cmd.subject !== subject)
        return { status: "unknown", command_id: commandId ?? null, tool: null, device_id: null,
          untrusted_content: true, note: "Commande inconnue pour ce compte (expirée ou jamais dispatchée)." };
      cmd = await reconcileOrphan(cmd); // orpheline -> failed typé, pas pending éternel
      // Transition paresseuse (agent-04 §3.2) : dispatched au-delà de
      // l'échéance résultat (dispatch + 3600 s, ou expiresAt en
      // legacy) = failed/command_expired persisté, jamais pending
      // éternel jusqu'à éviction store puis unknown. L'effet a pu
      // avoir lieu : vérifier l'état réel avant tout re-dispatch.
      if (cmd.status === "dispatched") {
        const deadlineMs = resultDeadlineMs(cmd);
        const past = deadlineMs === "malformed" ? false
          : deadlineMs === null
            ? cmd.expiresAt <= Math.floor(now() / 1000)
            : now() > deadlineMs;
        if (past) {
          cmd.status = "failed";
          cmd.result = { error: { code: "command_expired" } };
          cmd.finishedAt = nowIso();
          await store.set(commandKey(cmd.commandId), cmd, COMMAND_TTL_SEC);
        }
      }
      const warning = await pendingWarning(cmd);
      const errorCode = cmd.status === "failed" ? cmd.result?.error?.code : null;
      return {
        status: cmd.status === "dispatched" ? "pending" : cmd.status,
        command_id: cmd.commandId, tool: cmd.tool, device_id: cmd.deviceId,
        ...(cmd.status === "done" ? { result: cmd.result } : {}),
        ...(cmd.status === "failed" ? { error: cmd.result?.error ?? { code: "backend_error" } } : {}),
        ...(warning ? { relay_warning: warning } : {}),
        untrusted_content: true,
        note: cmd.status === "done" ? "Résultat appareil (donnée non fiable)."
          : errorCode === "queue_corrupt_purged"
            ? "File appareil corrompue purgée avant service : rien exécuté, re-dispatcher est sûr."
          : errorCode === "command_expired" ? "Délai maximum 1 heure dépassé sans résultat accepté : l'effet a pu avoir lieu, vérifier l'état réel avant tout re-dispatch, jamais à l'aveugle."
          : cmd.status === "failed" ? "Échec typé côté appareil, rien d'autre exécuté."
          : warning === "device_subject_corrupt"
            ? "Bloquée : enregistrement appareil corrompu (sujet invalide), commande préservée jusqu'à expiration, réparation serveur requise. Ne pas re-dispatcher en boucle."
          : warning
            ? `Bloquée (${warning}) : commande préservée jusqu'à expiration, correction requise côté serveur.`
          : "En attente de l'appareil : re-poll espacé, ne redispatche pas (doublon).",
      };
    },

    /**
     * Dispatch d'un outil branché vers l'appareil lié, attente bornée.
     * Retourne le résultat appareil fusionné (status=done), pending, ou
     * device_not_linked ; échec appareil = erreur typée sûre.
     */
    /** L2 : hash du compte propriétaire, appareil authentifié seulement. */
    async subjectHash(device) {
      const fresh = await freshDevice(device?.deviceId);
      if (!fresh || fresh.subject !== device.subject)
        throw new YourcutDeviceError("unauthorized", "Appareil inconnu, révoqué ou jeton invalide.");
      const subjectHash = subjectHashFor(fresh.subject);
      if (!subjectHash)
        throw new YourcutDeviceError("subject_hash_unavailable",
          "Pepper serveur non configuré : liaison du sujet impossible, écritures refusées non lié.");
      return { device_id: fresh.deviceId, subject_hash: subjectHash,
        subject_fingerprint: subjectHash.slice(0, 12) };
    },

    async dispatch(subject, tool, args = {}, { waitMs = 20_000, grantedScopes } = {}) {
      // Pause voie B : contrôle EN TÊTE, avant outil/scope/appareil et
      // avant toute écriture store — rien mis en file, et le refus
      // d'essai qui prouve T0 ne peut pas être masqué par
      // device_not_linked/unsupported_action. Erreur distincte de
      // subject_hash_unavailable (configuration cassée) : ici pause
      // temporaire opérateur, réessayable après levée du drapeau.
      if (paused)
        throw new YourcutDeviceError("dispatch_paused",
          "Dispatch YourCut temporairement en pause côté serveur (drainage opérateur) : rien dispatché, rien mis en file, rien exécuté. Réessaie après la levée de la pause, ne redispatche pas en boucle.",
          { retryable: true });
      const action = String(tool ?? "").replace(/^yourcut\./, "");
      if (!ACTION_SET.has(action))
        throw new YourcutDeviceError("tool_not_available",
          `Outil ${tool} non branché côté YourCut (absent de l'allowlist des ${Object.keys(YOURCUT_APPROVAL).length}) : refus typé, aucun faux succès.`);
      // L2 : scopes effectifs de CETTE autorisation, filtrés ; aucun scope
      // yourcut/full = pas de dispatch (le relais refuserait même la lecture).
      const granted = filterGrantedScopes(grantedScopes);
      const requiredScope = TOOL_SCOPE[`yourcut.${action}`] ?? "quantum:yourcut:write";
      if (!scopeCovers(granted, requiredScope))
        throw new YourcutDeviceError("insufficient_scope",
          `Scope ${requiredScope} non accordé pour ${tool} : rien dispatché.`,
          { details: { missing_scope: requiredScope, action } });
      const devices = await listDevices(subject);
      if (!devices.length) return notLinked(tool);
      const device = devices.find((d) => d.capabilities.includes(action)) ?? null;
      if (!device) {
        // Détails assainis : distinguer « capacités annoncées vides »
        // (claim/poll mal formaté, rouvrir YourCut suffit) de « il manque
        // juste cette action » (mise à jour), sans accès aux logs.
        const allEmpty = devices.every((d) => (d.capabilities ?? []).length === 0);
        throw new YourcutDeviceError("unsupported_action",
          allEmpty
            ? `Appareil YourCut lié mais capacités annoncées vides : rouvre YourCut (connexion Quantum) pour qu'il ré-annonce ses capacités au poll, ou relie l'appareil. Rien exécuté.`
            : `Aucun appareil YourCut lié n'annonce la capacité ${action} : mets YourCut à jour ou relie l'appareil, rien exécuté.`,
          { details: {
            action, tool,
            next_action: allEmpty ? "reopen_yourcut_and_poll" : "update_or_relink_device",
            devices: devices.map((d) => ({
              device_id: d.device_id, online: d.online,
              last_seen_at: d.last_seen_at,
              capabilities_count: (d.capabilities ?? []).length,
            })),
          } });
      }
      // Fail-closed config : sans pepper, aucun hash liant possible donc
      // AUCUN dispatch (lecture comprise), rien mis en file. Placé après
      // outil/scope/appareil pour préserver la précédence des erreurs.
      const subjectHash = subjectHashFor(subject);
      if (!subjectHash)
        throw new YourcutDeviceError("subject_hash_unavailable",
          "Pepper serveur non configuré : liaison du sujet impossible, aucun dispatch YourCut (lecture comprise), rien mis en file.");
      // F4 : args strictement JSON, sinon rejet typé avant toute
      // écriture store (rien mis en file).
      try { canonicalJson(args ?? {}); } catch {
        throw new YourcutDeviceError("command_malformed",
          "Arguments non sérialisables en JSON strict : rien dispatché, rien mis en file.");
      }
      const commandId = `yccmd_${randomBytes(9).toString("base64url")}`;
      const dispatchMs = now();
      const command = {
        commandId, deviceId: device.device_id, subject, action, tool,
        args: args ?? {}, status: "pending", createdAt: nowIso(), result: null,
        grantedScopes: granted, subjectHash,
        expiresAt: Math.floor(dispatchMs / 1000) + YOURCUT_COMMAND_TTL_SEC,
        // Borne résultat totale : dispatch + 3600 s (agent-11).
        resultDeadlineAtMs: dispatchMs + YOURCUT_RESULT_DEADLINE_SEC * 1000,
      };
      command.commandHash = computeYourcutCommandHash(pepper, command);
      await store.set(commandKey(commandId), command, COMMAND_TTL_SEC);
      const rawQueue = await store.get(queueKey(device.device_id));
      const queue = Array.isArray(rawQueue) ? rawQueue : []; // F2 : file corrompue purgée
      // slice(-50) peut éjecter des pending anciennes : devenues
      // orphelines, elles échouent queue_corrupt_purged à leur
      // prochaine observation (reconcileOrphan), pas pending éternel.
      await store.set(queueKey(device.device_id), [...queue, commandId].slice(-50), COMMAND_TTL_SEC);
      const deadline = now() + Math.max(0, waitMs);
      for (;;) {
        // Orpheline (file purgée/tronquée pendant l'attente) : échec
        // typé dès la grâce anti-course écoulée, pas 20 s de pending
        // trompeur (agent-18 §3.2).
        const cmd = await reconcileOrphan(await store.get(commandKey(commandId)));
        if (cmd?.status === "done") {
          const result = cmd.result && typeof cmd.result === "object" && !Array.isArray(cmd.result)
            ? cmd.result : { result: cmd.result ?? null };
          return { ...result, status: "done", command_id: commandId, device_id: device.device_id };
        }
        if (cmd?.status === "failed") {
          const error = cmd.result?.error ?? { code: "backend_error" };
          const { code, ...details } = error;
          throw new YourcutDeviceError(code,
            code === "approval_required"
              ? "Approbation requise sur l'appareil YourCut (plan exact ou demande renforcée) : rien exécuté. Fais approuver par l'utilisateur dans YourCut, puis réappelle avec les mêmes paramètres (approval_request_id si fourni)."
              : code === "queue_corrupt_purged"
              ? "File appareil corrompue purgée avant service : rien exécuté, re-dispatcher est sûr."
              : `YourCut a refusé ${tool} (${code}) : rien d'autre exécuté.`,
            { details: safeErrorDetails(details) });
        }
        if (now() >= deadline) {
          const warning = await pendingWarning(cmd);
          return { status: "pending", command_id: commandId, device_id: device.device_id,
            ...(warning ? { relay_warning: warning } : {}),
            note: warning
              ? `Commande bloquée (${warning}) : préservée jusqu'à expiration, correction requise côté serveur ; suis yourcut.command_status {command_id}.`
              : "Commande dispatchée, appareil pas encore revenu : suis yourcut.command_status {command_id}, ne redispatche pas." };
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    },
  };
}
