// Relais Quantum Search : appairage d'appareil + file de commandes + vue live.
//
// Modèle (module séparé, survit aux updates de l'app : l'app ne parle que ce
// contrat versionné, sortant uniquement, aucun port ouvert sur l'appareil) :
//   1. L'IA (scope quantum:search:write) appelle search.pairing_start ->
//      code court + QR, lié au compte Quantum (subject OAuth).
//   2. L'utilisateur scanne/tape le code DANS Quantum Search et confirme
//      sur l'écran de l'app ; l'app POST /search/pair/claim -> jeton
//      d'appareil (affiché une fois, stocké hashé côté serveur).
//   3. Les outils search.* créent des commandes ; l'app les récupère en
//      polling sortant (POST /search/device/poll), affiche la vue live
//      (page réelle, curseur IA, narration), demande l'approbation par
//      action sur l'appareil, exécute via l'adapter, puis POST le résultat
//      et les événements du journal (POST /search/device/result).
//   4. Pause/Reprendre/Arrêter (search.session_control ou boutons dans
//      l'app) : en pause/arrêt, aucune commande n'est délivrée ni acceptée.
// Blocages durs (privé, mot de passe, paiement, cookies/captcha, domaines
// sensibles) : appliqués côté app par l'adapter ET re-vérifiés ici sur les
// arguments (URL) avant mise en file. Le serveur ne voit jamais de mot de
// passe, de cookie ni de contenu d'onglet privé.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const SEARCH_RELAY_PROTOCOL = "quantum-search-relay/1";
const PAIRING_TTL_SEC = 600;
const DEVICE_TTL_SEC = 90 * 24 * 3600;
const COMMAND_TTL_SEC = 3600;
const JOURNAL_TTL_SEC = 7 * 24 * 3600;
const MAX_JOURNAL = 300;
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

const hash = (v) => createHash("sha256").update(String(v)).digest("hex");
const normalizeCode = (c) => String(c ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const bounded = (v, max) => (typeof v === "string" ? v.slice(0, max) : v);

export class SearchDeviceError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// Actions délivrables à l'appareil et leur exigence d'approbation sur l'appareil.
export const DEVICE_ACTIONS = {
  "tabs.list": { approval: false },
  "tab.read": { approval: false },
  "tab.screenshot": { approval: false },
  "page.search": { approval: false },
  "bookmarks.list": { approval: false },
  "history.list": { approval: false },
  "tab.open": { approval: true },
  "tab.navigate": { approval: true },
  "tab.close": { approval: true },
  "page.click": { approval: true },
  "page.type": { approval: true },
  "page.scroll": { approval: true },
  "search.web": { approval: true },
  "bookmarks.add": { approval: true },
  "bookmarks.remove": { approval: true },
};

const SENSITIVE_HOST = /(^|[.-])(banque|bank|mail|webmail|sante|health|ameli|impots|gouv|login|auth|account|compte|admin)([.-]|$)/i;
const PAYMENT_URL = /\/(checkout|paiement|payments?|pay|billing)(\/|$|\?)/i;

/** Re-vérification serveur des arguments avant file (défense en profondeur). */
export function assertCommandArgsSafe(action, args = {}) {
  const url = args.url;
  if (typeof url === "string" && url) {
    let parsed;
    try { parsed = new URL(url); } catch { throw new SearchDeviceError("VALIDATION_ERROR", "URL invalide."); }
    if (!["http:", "https:"].includes(parsed.protocol)) {
      throw new SearchDeviceError("POLICY_BLOCKED", "Schéma d'URL interdit (http/https uniquement).");
    }
    if (parsed.username || parsed.password) {
      throw new SearchDeviceError("POLICY_BLOCKED", "URL avec identifiants embarqués interdite.");
    }
    if (PAYMENT_URL.test(parsed.pathname) || /(stripe|paypal|adyen)\.com$/i.test(parsed.hostname)) {
      throw new SearchDeviceError("POLICY_BLOCKED", "Page de paiement : l'utilisateur paie lui-même, jamais l'IA.");
    }
    if (SENSITIVE_HOST.test(parsed.hostname) || parsed.hostname.endsWith(".gouv.fr") || parsed.hostname === "gmail.com") {
      throw new SearchDeviceError("POLICY_BLOCKED", "Domaine sensible (banque/mail/santé/compte/État) : l'utilisateur prend la main.");
    }
  }
  const label = `${args.selector ?? ""} ${args.label ?? ""}`.toLowerCase();
  if (/password|mot.de.passe|passwd|captcha|cookie|otp|one-time|card|cvv|iban|payer|checkout|commander/.test(label)) {
    throw new SearchDeviceError("POLICY_BLOCKED", "Cible sensible (mot de passe/paiement/cookies/captcha) : toujours l'utilisateur.");
  }
  if (typeof args.text === "string" && /\d[ -]?\d[ -]?\d[ -]?\d[ -]?\d[ -]?\d[ -]?\d[ -]?\d[ -]?\d[ -]?\d[ -]?\d[ -]?\d/.test(args.text)) {
    throw new SearchDeviceError("POLICY_BLOCKED", "Texte ressemblant à un numéro de carte refusé.");
  }
  return true;
}

export function createSearchDeviceService({ store, now = () => Date.now(), baseUrl = null } = {}) {
  if (!store) throw new Error("search-device: store requis");
  const nowIso = () => new Date(now()).toISOString();
  const pairKey = (code) => `search-pair:${hash(normalizeCode(code))}`;
  const deviceKey = (id) => `search-device:${id}`;
  const indexKey = (subject) => `search-devices:${hash(subject)}`;
  const queueKey = (id) => `search-queue:${id}`;
  const commandKey = (id) => `search-command:${id}`;
  const journalKey = (id) => `search-journal:${id}`;
  const sessionKey = (id) => `search-session:${id}`;

  async function listDevices(subject) {
    const ids = (await store.get(indexKey(subject))) ?? [];
    const devices = [];
    for (const id of ids) {
      const d = await store.get(deviceKey(id));
      if (d && !d.revoked) devices.push(publicDevice(d));
    }
    return devices;
  }
  function publicDevice(d) {
    return {
      device_id: d.deviceId, name: d.name, app_version: d.appVersion,
      capabilities: d.capabilities, paired_at: d.pairedAt, last_seen_at: d.lastSeenAt,
      online: now() - Date.parse(d.lastSeenAt) < 90_000,
    };
  }
  async function pickDevice(subject, deviceId) {
    const devices = await listDevices(subject);
    if (!devices.length) return null;
    return deviceId ? devices.find((d) => d.device_id === deviceId) ?? null : devices[0];
  }

  return {
    protocol: SEARCH_RELAY_PROTOCOL,

    async pairingStart(subject, { accountLabel = null } = {}) {
      const bytes = randomBytes(8);
      const chars = [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]);
      const code = `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
      await store.set(pairKey(code), { subject, expiresAt: now() + PAIRING_TTL_SEC * 1000, attempts: 0 }, PAIRING_TTL_SEC);
      const claimUrl = baseUrl ? `${baseUrl.replace(/\/$/, "")}/search/pair/claim` : "/search/pair/claim";
      return {
        protocol: SEARCH_RELAY_PROTOCOL, code, expires_in_sec: PAIRING_TTL_SEC,
        claim_url: claimUrl,
        qr_payload: JSON.stringify({ protocol: "quantum-search-pairing/1", claim_url: claimUrl, code: normalizeCode(code), account: accountLabel }),
        instructions: "Dans Quantum Search : Réglages > IA / MCP > Lier cet appareil, scanne le QR ou tape le code, puis confirme le compte affiché. Code à usage unique, expire dans 10 minutes.",
      };
    },

    /** Réclamation par l'app (endpoint public, code = preuve). Usage unique. */
    async pairingClaim(code, { deviceName, appVersion, capabilities } = {}) {
      const pending = await store.consume(pairKey(code));
      if (!pending) throw new SearchDeviceError("pairing-unknown-code", "Code inconnu, expiré ou déjà utilisé.");
      if (pending.expiresAt <= now()) throw new SearchDeviceError("pairing-expired", "Code expiré : génère un nouveau code.");
      const deviceId = `dev_${randomBytes(9).toString("base64url")}`;
      const deviceToken = randomBytes(32).toString("base64url");
      const device = {
        deviceId, subject: pending.subject, tokenHash: hash(deviceToken),
        name: bounded(String(deviceName ?? "Quantum Search"), 80),
        appVersion: appVersion ? bounded(String(appVersion), 40) : null,
        capabilities: Array.isArray(capabilities) ? capabilities.filter((c) => typeof c === "string").slice(0, 64) : [],
        pairedAt: nowIso(), lastSeenAt: nowIso(), revoked: false,
      };
      await store.set(deviceKey(deviceId), device, DEVICE_TTL_SEC);
      const ids = (await store.get(indexKey(pending.subject))) ?? [];
      await store.set(indexKey(pending.subject), [...new Set([...ids, deviceId])].slice(-10), DEVICE_TTL_SEC);
      await store.set(sessionKey(deviceId), { state: "running", updatedAt: nowIso() }, DEVICE_TTL_SEC);
      return { device_id: deviceId, device_token: deviceToken, protocol: SEARCH_RELAY_PROTOCOL,
        note: "Jeton d'appareil à stocker dans le coffre de l'app (jamais affiché, jamais journalisé). Révocable à tout moment." };
    },

    async authenticateDevice(deviceId, token) {
      if (!deviceId || !token) return null;
      const d = await store.get(deviceKey(deviceId));
      if (!d || d.revoked) return null;
      const a = Buffer.from(d.tokenHash, "hex"); const b = Buffer.from(hash(token), "hex");
      if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
      d.lastSeenAt = nowIso();
      await store.set(deviceKey(deviceId), d, DEVICE_TTL_SEC);
      return d;
    },

    async deviceStatus(subject) {
      const devices = await listDevices(subject);
      const first = devices[0] ?? null;
      const session = first ? await store.get(sessionKey(first.device_id)) : null;
      return {
        device_linked: devices.length > 0, devices,
        session: session ? { state: session.state, updated_at: session.updatedAt } : null,
        protocol: SEARCH_RELAY_PROTOCOL,
        note: devices.length
          ? "Appareil lié : les outils search.* pilotent Quantum Search avec approbation par action sur l'appareil et vue live."
          : "Aucun appareil lié : appelle search.pairing_start puis fais scanner/taper le code dans Quantum Search (Réglages > IA / MCP > Lier cet appareil).",
      };
    },

    async revokeDevice(subject, deviceId) {
      const d = await store.get(deviceKey(deviceId));
      if (!d || d.subject !== subject) return { revoked: false };
      d.revoked = true;
      await store.set(deviceKey(deviceId), d, DEVICE_TTL_SEC);
      await store.delete(queueKey(deviceId));
      return { revoked: true, device_id: deviceId };
    },

    async sessionControl(subject, control, deviceId = null) {
      if (!["pause", "resume", "stop", "start"].includes(control)) {
        throw new SearchDeviceError("VALIDATION_ERROR", "control: pause|resume|stop|start");
      }
      const device = await pickDevice(subject, deviceId);
      if (!device) return notLinked();
      const state = control === "pause" ? "paused" : control === "stop" ? "stopped" : "running";
      await store.set(sessionKey(device.device_id), { state, updatedAt: nowIso() }, DEVICE_TTL_SEC);
      if (state === "stopped") await store.delete(queueKey(device.device_id));
      await this.appendJournal(device.device_id, [{ type: "session", state, narration: `Session ${state} (MCP)` }]);
      return { device_id: device.device_id, session_state: state };
    },

    async sessionState(deviceId) {
      return (await store.get(sessionKey(deviceId)))?.state ?? "running";
    },

    /** Crée une commande et attend le résultat (borné) ou rend pending. */
    async dispatch(subject, action, args = {}, { deviceId = null, waitMs = 20_000 } = {}) {
      if (!(action in DEVICE_ACTIONS)) throw new SearchDeviceError("VALIDATION_ERROR", `action inconnue: ${action}`);
      assertCommandArgsSafe(action, args);
      const device = await pickDevice(subject, deviceId);
      if (!device) return notLinked(action);
      const state = await this.sessionState(device.device_id);
      if (state !== "running") {
        return { status: state, device_id: device.device_id, action,
          note: state === "paused" ? "Navigation IA en pause : l'utilisateur peut reprendre (search.session_control resume ou bouton dans l'app)."
            : "Navigation IA arrêtée par l'utilisateur : relancer avec search.session_control start." };
      }
      const commandId = `cmd_${randomBytes(9).toString("base64url")}`;
      const command = {
        commandId, deviceId: device.device_id, subject, action, args,
        requiresApproval: DEVICE_ACTIONS[action].approval,
        status: "pending", createdAt: nowIso(), result: null,
      };
      await store.set(commandKey(commandId), command, COMMAND_TTL_SEC);
      const queue = (await store.get(queueKey(device.device_id))) ?? [];
      await store.set(queueKey(device.device_id), [...queue, commandId].slice(-50), COMMAND_TTL_SEC);
      const deadline = now() + Math.max(0, Math.min(waitMs, 25_000));
      for (let i = 0; i < 120 && now() < deadline; i++) {
        const current = await store.get(commandKey(commandId));
        if (current && current.status !== "pending") return commandView(current);
        await new Promise((r) => setTimeout(r, 250));
      }
      return { status: "pending", command_id: commandId, device_id: device.device_id, action,
        requires_approval: command.requiresApproval,
        note: device.online ? "Commande envoyée à l'appareil (approbation sur l'appareil si requise) : suis avec search.command_status et search.live_events."
          : "Appareil hors ligne : commande en file, elle partira à la reconnexion. Suis avec search.command_status." };
    },

    async commandStatus(subject, commandId) {
      const command = await store.get(commandKey(commandId));
      if (!command || command.subject !== subject) return { status: "unknown", command_id: commandId };
      return commandView(command);
    },

    /** L'app récupère la prochaine commande (polling sortant). */
    async poll(device) {
      const state = await this.sessionState(device.device_id ?? device.deviceId);
      if (state !== "running") return { session_state: state, command: null };
      const id = device.device_id ?? device.deviceId;
      const queue = (await store.get(queueKey(id))) ?? [];
      while (queue.length) {
        const commandId = queue.shift();
        const command = await store.get(commandKey(commandId));
        if (command && command.status === "pending") {
          await store.set(queueKey(id), queue, COMMAND_TTL_SEC);
          return { session_state: state, command: {
            command_id: command.commandId, action: command.action, args: command.args,
            requires_approval: command.requiresApproval, created_at: command.createdAt } };
        }
      }
      await store.set(queueKey(id), [], COMMAND_TTL_SEC);
      return { session_state: state, command: null };
    },

    /** L'app rend le résultat + événements live du journal. */
    async reportResult(device, commandId, { ok, data, error, events } = {}) {
      const id = device.device_id ?? device.deviceId;
      const command = await store.get(commandKey(commandId));
      if (!command || command.deviceId !== id) throw new SearchDeviceError("unknown-command", "Commande inconnue pour cet appareil.");
      if (command.status !== "pending") return { accepted: false, status: command.status };
      command.status = ok ? "done" : "failed";
      command.result = ok ? sanitizeResult(data) : { error: bounded(String(error ?? "échec appareil"), 300) };
      command.finishedAt = nowIso();
      await store.set(commandKey(commandId), command, COMMAND_TTL_SEC);
      if (Array.isArray(events) && events.length) await this.appendJournal(id, events);
      return { accepted: true, status: command.status };
    },

    async appendJournal(deviceId, events) {
      const journal = (await store.get(journalKey(deviceId))) ?? [];
      let seq = journal.length ? journal[journal.length - 1].seq : 0;
      for (const e of events.slice(0, 100)) {
        if (!e || typeof e !== "object") continue;
        journal.push({
          seq: ++seq, at: typeof e.at === "string" ? e.at : nowIso(),
          type: bounded(String(e.type ?? "action"), 40),
          action: e.action ? bounded(String(e.action), 60) : null,
          narration: e.narration ? bounded(String(e.narration), 500) : null,
          state: e.state ? bounded(String(e.state), 20) : null,
          // Jamais de texte tapé ni d'URL brute dans le journal serveur.
          url: typeof e.url === "string" ? redactUrlLight(e.url) : null,
          cursor: e.cursor && typeof e.cursor === "object"
            ? { x: clamp01(e.cursor.x), y: clamp01(e.cursor.y) } : null,
        });
      }
      await store.set(journalKey(deviceId), journal.slice(-MAX_JOURNAL), JOURNAL_TTL_SEC);
      return seq;
    },

    async liveEvents(subject, { deviceId = null, sinceSeq = 0, limit = 100 } = {}) {
      const device = await pickDevice(subject, deviceId);
      if (!device) return notLinked();
      const journal = (await store.get(journalKey(device.device_id))) ?? [];
      const events = journal.filter((e) => e.seq > (Number(sinceSeq) || 0)).slice(0, Math.min(300, Math.max(1, limit)));
      return { device_id: device.device_id, session_state: await this.sessionState(device.device_id),
        last_seq: journal.length ? journal[journal.length - 1].seq : 0, events };
    },

    async heartbeat(device, { capabilities, appVersion } = {}) {
      const id = device.device_id ?? device.deviceId;
      const d = await store.get(deviceKey(id));
      if (!d || d.revoked) return null;
      d.lastSeenAt = nowIso();
      if (Array.isArray(capabilities)) d.capabilities = capabilities.filter((c) => typeof c === "string").slice(0, 64);
      if (appVersion) d.appVersion = bounded(String(appVersion), 40);
      await store.set(deviceKey(id), d, DEVICE_TTL_SEC);
      return { ok: true, session_state: await this.sessionState(id), protocol: SEARCH_RELAY_PROTOCOL };
    },
  };

  function notLinked(action = null) {
    return { status: "device_not_linked", device_linked: false, ...(action ? { action } : {}),
      note: "Aucun appareil Quantum Search lié à ce compte. Appelle search.pairing_start et fais scanner/taper le code dans l'app (Réglages > IA / MCP > Lier cet appareil). N'invente jamais de contenu d'onglet." };
  }
  function commandView(c) {
    return { status: c.status, command_id: c.commandId, device_id: c.deviceId, action: c.action,
      requires_approval: c.requiresApproval, created_at: c.createdAt,
      ...(c.finishedAt ? { finished_at: c.finishedAt } : {}),
      ...(c.status !== "pending" ? { result: c.result, untrusted_content: true } : {}) };
  }
}

function clamp01(v) { return Math.min(1, Math.max(0, Number(v) || 0)); }
function redactUrlLight(raw) {
  try {
    const u = new URL(raw);
    u.username = ""; u.password = ""; u.hash = "";
    for (const k of [...u.searchParams.keys()]) {
      if (/token|secret|password|api[-_]?key|auth|session/i.test(k)) u.searchParams.set(k, "[redacted]");
    }
    return u.toString().slice(0, 500);
  } catch { return "[url masquée]"; }
}
/** Résultat appareil : borné, URL expurgées, jamais de secret renvoyé tel quel. */
function sanitizeResult(data, depth = 0) {
  if (typeof data === "string") {
    const s = data.slice(0, 50_000);
    return /^https?:\/\//i.test(s.trim()) ? redactUrlLight(s.trim()) : s;
  }
  if (!data || typeof data !== "object" || depth > 6) return data ?? null;
  if (Array.isArray(data)) return data.slice(0, 200).map((v) => sanitizeResult(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(data).slice(0, 100)) {
    if (/password|token|secret|cookie/i.test(k)) { out[k] = "[masqué]"; continue; }
    out[k] = sanitizeResult(v, depth + 1);
  }
  return out;
}
