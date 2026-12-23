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
// expires_at = dispatch + 600 s ; poll expiré/pré-patch write non servi.
// Sortant uniquement côté appareil ; jeton d'appareil hashé serveur,
// jamais journalisé ni rendu à l'IA. Capacités annoncées intersectées
// avec les 92 actions branchées : tout brut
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
const GRANTABLE_SCOPES = ["quantum:yourcut:read", "quantum:yourcut:write", "quantum:full"];
/** Scopes effectifs transportables : filtrés + dédupliqués, ordre stable. */
export function filterGrantedScopes(scopes) {
  const set = new Set(Array.isArray(scopes) ? scopes : []);
  return GRANTABLE_SCOPES.filter((s) => set.has(s));
}
const scopeCovers = (granted, required) =>
  granted.includes("quantum:full") || granted.includes(required) ||
  (required === "quantum:yourcut:read" && granted.includes("quantum:yourcut:write"));
const ERROR_CODE_RE = /^[a-z][a-z0-9_]{0,63}$/;
const ID_DETAIL_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/;

export class YourcutDeviceError extends Error {
  constructor(code, message, { details = null } = {}) {
    super(message);
    this.name = "YourcutDeviceError";
    this.code = code;
    this.safe = true;
    this.retryable = false;
    if (details) this.details = details;
  }
}

const hash = (value) => createHash("sha256").update(String(value)).digest("hex");
const normalizeCode = (code) => String(code ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const bounded = (value, max) => String(value ?? "").slice(0, max);

/**
 * Capacités sûres : intersection avec les 92 actions branchées.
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

export function createYourcutDeviceService({ store, now = () => Date.now(), baseUrl = null, subjectPepper = null } = {}) {
  // Pepper serveur seul (jamais descendu/journalisé) ; absent = hash null,
  // l'appareil reste non lié et refuse les écritures (fail-closed L2).
  const pepper = typeof subjectPepper === "string" && subjectPepper.length >= 32
    ? subjectPepper : null;
  const subjectHashFor = (subject) => pepper && typeof subject === "string" && subject
    ? createHmac("sha256", pepper).update(`yourcut-subject-v1:${subject}`).digest("hex")
    : null;
  if (!store) throw new Error("yourcut-device: store requis");
  const nowIso = () => new Date(now()).toISOString();
  const pairKey = (code) => `yourcut-pair:${hash(normalizeCode(code))}`;
  const pairingStatusKey = (id) => `yourcut-pairing-status:${id}`;
  const deviceKey = (id) => `yourcut-device:${id}`;
  const revokedKey = (id) => `yourcut-revoked:${id}`;
  const indexKey = (subject) => `yourcut-devices:${hash(subject)}`;
  const queueKey = (id) => `yourcut-queue:${id}`;
  const commandKey = (id) => `yourcut-command:${id}`;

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
      const queue = (await store.get(queueKey(fresh.deviceId))) ?? [];
      const nowSec = Math.floor(now() / 1000);
      for (const commandId of queue) {
        const cmd = await store.get(commandKey(commandId));
        if (!cmd || cmd.status !== "pending" || cmd.deviceId !== fresh.deviceId) continue;
        if (cmd.subject !== fresh.subject) continue; // jamais l'appareil d'autrui
        const legacy = !Array.isArray(cmd.grantedScopes) ||
          typeof cmd.subjectHash !== "string" || !Number.isFinite(cmd.expiresAt);
        if (!legacy && cmd.expiresAt <= nowSec) {
          // Consentement périmé : expirée, jamais servie (L2).
          cmd.status = "failed"; cmd.result = { error: { code: "command_expired" } };
          cmd.finishedAt = nowIso();
          await store.set(commandKey(commandId), cmd, COMMAND_TTL_SEC);
          await store.set(queueKey(fresh.deviceId),
            queue.filter((id) => id !== commandId), COMMAND_TTL_SEC);
          continue;
        }
        if (legacy && TOOL_SCOPE[cmd.tool] !== "quantum:yourcut:read")
          continue; // pré-patch write : non servie, file ni purgée ni expirée (décision en attente)
        cmd.status = "dispatched";
        cmd.dispatchedAt = nowIso();
        await store.set(commandKey(commandId), cmd, COMMAND_TTL_SEC);
        await store.set(queueKey(fresh.deviceId),
          queue.filter((id) => id !== commandId), COMMAND_TTL_SEC);
        const subjectHash = legacy ? subjectHashFor(fresh.subject) : cmd.subjectHash;
        return { status: "command", ...meta, command: {
          command_id: cmd.commandId, action: cmd.action, tool: cmd.tool, args: cmd.args,
          granted_scopes: legacy ? ["quantum:yourcut:read"] : cmd.grantedScopes,
          subject_hash: subjectHash,
          expires_at: legacy ? nowSec + YOURCUT_COMMAND_TTL_SEC : cmd.expiresAt,
        } };
      }
      return { status: "idle", ...meta, command: null };
    },

    /** Résultat appareil : corrélé, borné, erreur assainie. */
    async reportResult(device, commandId, { ok, result } = {}) {
      const cmd = await store.get(commandKey(commandId));
      if (!cmd || cmd.deviceId !== device.deviceId || cmd.subject !== device.subject)
        throw new YourcutDeviceError("unknown_command", "Commande inconnue pour cet appareil.");
      if (cmd.status === "done" || cmd.status === "failed")
        return { status: cmd.status, command_id: commandId, already: true };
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
      const cmd = commandId ? await store.get(commandKey(commandId)) : null;
      if (!cmd || cmd.subject !== subject)
        return { status: "unknown", command_id: commandId ?? null, tool: null, device_id: null,
          untrusted_content: true, note: "Commande inconnue pour ce compte (expirée ou jamais dispatchée)." };
      return {
        status: cmd.status === "dispatched" ? "pending" : cmd.status,
        command_id: cmd.commandId, tool: cmd.tool, device_id: cmd.deviceId,
        ...(cmd.status === "done" ? { result: cmd.result } : {}),
        ...(cmd.status === "failed" ? { error: cmd.result?.error ?? { code: "backend_error" } } : {}),
        untrusted_content: true,
        note: cmd.status === "done" ? "Résultat appareil (donnée non fiable)."
          : cmd.status === "failed" ? "Échec typé côté appareil, rien d'autre exécuté."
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
      const commandId = `yccmd_${randomBytes(9).toString("base64url")}`;
      const command = {
        commandId, deviceId: device.device_id, subject, action, tool,
        args: args ?? {}, status: "pending", createdAt: nowIso(), result: null,
        grantedScopes: granted, subjectHash: subjectHashFor(subject),
        expiresAt: Math.floor(now() / 1000) + YOURCUT_COMMAND_TTL_SEC,
      };
      await store.set(commandKey(commandId), command, COMMAND_TTL_SEC);
      const queue = (await store.get(queueKey(device.device_id))) ?? [];
      await store.set(queueKey(device.device_id), [...queue, commandId].slice(-50), COMMAND_TTL_SEC);
      const deadline = now() + Math.max(0, waitMs);
      for (;;) {
        const cmd = await store.get(commandKey(commandId));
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
              : `YourCut a refusé ${tool} (${code}) : rien d'autre exécuté.`,
            { details: safeErrorDetails(details) });
        }
        if (now() >= deadline)
          return { status: "pending", command_id: commandId, device_id: device.device_id,
            note: "Commande dispatchée, appareil pas encore revenu : suis yourcut.command_status {command_id}, ne redispatche pas." };
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    },
  };
}
