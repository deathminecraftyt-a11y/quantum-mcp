// Liaison du compte Wiki-AI dédié au MCP — module isolé, prêt à intégrer.
//
// Modèle (prototypes L1 page /wiki/link, L2 coffre AES-GCM + CAS, L3 compte
// dédié, L4 révocation, 2026-12-20) :
// - Le mot de passe du compte dédié est saisi UNE fois sur /wiki/link, échangé
//   immédiatement contre une session Supabase (grant_type=password), puis
//   oublié : jamais stocké, jamais journalisé, jamais renvoyé. Seul le
//   refresh token est persisté, chiffré AES-256-GCM (clé dédiée de 32 octets,
//   distincte des secrets MCP/bridge), dans le store injecté.
// - FAIL-CLOSED : sans store Upstash (kind === "upstash", interface CAS +
//   verrou ci-dessous), sans clé de chiffrement dédiée valide, sans UUID du
//   compte dédié ou sans URL/clé publishable Supabase, le service refuse de
//   se construire. Aucun repli mémoire/fichier, aucun usage du legacy
//   QUANTUM_WIKI_REFRESH_TOKEN / QUANTUM_WIKI_ACCESS_TOKEN d'environnement.
// - Compte dédié imposé : la session obtenue doit appartenir exactement à
//   QUANTUM_WIKI_DEDICATED_ACCOUNT_ID (et à l'e-mail dédié si configuré) ;
//   un rôle privilégié visible dans les métadonnées auth est refusé. Le
//   compte personnel de l'opérateur ne peut donc pas être lié par erreur.
// - Rotation persistée : chaque échange refresh -> access se fait sous un
//   verrou distribué du store, et le nouveau refresh token (Supabase le fait
//   tourner à chaque usage) est persisté en compare-and-swap sur la
//   génération AVANT que l'access token soit rendu. Deux instances ne
//   présentent jamais le même refresh token.
// - Révocation : kill-switch (env QUANTUM_WIKI_LINK_DISABLED, valeur inconnue
//   = fermé, ou drapeau store), déliaison (logout Supabase local/global +
//   tombstone CAS sans chiffré, donc une rotation en vol ne ressuscite pas
//   la liaison), et classification session morte -> wiki_link_revoked.
//
// Interface store injectée requise (à ajouter à src/store.js, voir rapport
// d'intégration) — toutes les méthodes sont async, valeurs JSON, clés
// opaques construites ici, ttlSec === null = pas d'expiration :
//   kind === "upstash"
//   get(key) -> value|null
//   set(key, value, ttlSec|null)
//   setIfAbsent(key, value, ttlSec|null) -> boolean
//   delete(key)
//   consume(key) -> value|null            (lecture + suppression atomiques)
//   casGeneration(key, expectedGeneration, value, ttlSec|null)
//       -> {status:"ok",generation} | {status:"conflict",generation}
//          | {status:"missing"}
//       Atomique : n'écrit que si l'enregistrement existant a exactement
//       generation === expectedGeneration (value.generation doit valoir
//       expectedGeneration + 1).
//   acquireLock(key, ttlMs) -> lockId|null (SET NX PX côté Upstash)
//   releaseLock(key, lockId) -> boolean   (ne libère que si lockId correspond)
//
// Aucune fonction de ce module ne journalise : l'audit optionnel ne reçoit
// que des champs construits ici (événement, génération, compte, résultat),
// jamais mot de passe, jeton ou corps de requête.
import {
  createCipheriv, createDecipheriv, createHash, createHmac,
  randomBytes, randomUUID, timingSafeEqual,
} from "node:crypto";

export class WikiLinkError extends Error {
  constructor(code, message, retryable = false) {
    super(message);
    this.name = "WikiLinkError";
    this.code = code;
    this.retryable = retryable;
    this.safe = true; // message sûr à montrer (aucun détail amont ni secret)
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;
const KEY_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const B64URL_RE = /^[A-Za-z0-9_-]+$/;
const RECORD_KEY = "wiki-link:v1:record";
const DISABLED_KEY = "wiki-link:v1:disabled";
const LOCK_KEY = "wiki-link:v1:lock";
const CHALLENGE_PREFIX = "wiki-link:v1:challenge:";
const CHALLENGE_TTL_SEC = 600;
const LOCK_TTL_MS = 35_000; // > timeouts réseau (10 s + 10 s) ci-dessous
const FETCH_TIMEOUT_MS = 10_000;
const MAX_TOKEN_CHARS = 8192;
const ALWAYS_REFUSED_ROLES = new Set([
  "administrator", "service_role", "superadmin", "owner",
]);
const KNOWN_WIKI_ROLES = new Set(["user", "moderator", "mod", "admin"]);

// Rôles Wiki acceptés pour le compte configuré. Défaut sûr : "user" seul.
// L'opérateur peut autoriser explicitement moderator/admin côté hébergeur
// (ex. compte personnel de Nlox) via QUANTUM_WIKI_LINK_ALLOWED_ROLES ;
// service_role/superadmin restent toujours refusés.
export function parseWikiAllowedRoles(value) {
  const raw = Array.isArray(value) ? value : String(value ?? "").split(",");
  const roles = [...new Set(raw.map((r) => String(r).trim().toLowerCase()).filter(Boolean))];
  if (!roles.length) return ["user"];
  return roles.every((r) => KNOWN_WIKI_ROLES.has(r)) ? roles : null;
}

const notConfigured = (missing) => new WikiLinkError(
  "wiki_link_not_configured",
  `liaison Wiki-AI non configurée (fail-closed), manquant/invalide: ${missing.join(", ")}. ` +
  "Configurer le store Upstash, une clé de chiffrement dédiée et le compte Wiki dédié côté hébergeur, jamais dans le chat ni Git.",
);

// ---- Configuration ----------------------------------------------------------

function parseKey(value) {
  if (Buffer.isBuffer(value)) return value.length === 32 ? value : null;
  if (typeof value !== "string" || !value.trim()) return null;
  const raw = value.trim();
  const buf = /^[0-9a-fA-F]{64}$/.test(raw)
    ? Buffer.from(raw, "hex")
    : /^[A-Za-z0-9+/_-]+={0,2}$/.test(raw) ? Buffer.from(raw, "base64url") : null;
  return buf && buf.length === 32 ? buf : null;
}

export function wikiLinkConfigFromEnv(env = process.env) {
  let previousKeys = {};
  if (env.QUANTUM_WIKI_LINK_PREVIOUS_KEYS) {
    try {
      const parsed = JSON.parse(env.QUANTUM_WIKI_LINK_PREVIOUS_KEYS);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) previousKeys = parsed;
    } catch { previousKeys = { __invalid__: "" }; } // rejeté par l'inspection
  }
  return {
    supabaseUrl: env.QUANTUM_WIKI_SUPABASE_URL ?? "",
    publishableKey: env.QUANTUM_WIKI_SUPABASE_PUBLISHABLE_KEY ?? "",
    encryptionKey: env.QUANTUM_WIKI_LINK_ENCRYPTION_KEY ?? "",
    keyId: env.QUANTUM_WIKI_LINK_KEY_ID || "v1",
    previousKeys,
    dedicatedAccountId: env.QUANTUM_WIKI_DEDICATED_ACCOUNT_ID ?? "",
    dedicatedEmail: env.QUANTUM_WIKI_DEDICATED_EMAIL ?? "",
    allowedRoles: env.QUANTUM_WIKI_LINK_ALLOWED_ROLES ?? "",
    disabled: env.QUANTUM_WIKI_LINK_DISABLED ?? "",
    // Présence seulement (jamais la valeur) : le legacy env-token est ignoré.
    legacyEnvTokenPresent: Boolean(env.QUANTUM_WIKI_REFRESH_TOKEN || env.QUANTUM_WIKI_ACCESS_TOKEN),
  };
}

const TRUTHY = new Set(["1", "true", "on", "yes", "oui"]);
const FALSY = new Set(["0", "false", "off", "no", "non", ""]);
export function wikiLinkKillSwitch(value) {
  if (value === true) return { disabled: true, source: "env" };
  if (value === false || value === undefined || value === null) {
    return { disabled: false, source: "env" };
  }
  const raw = String(value).trim().toLowerCase();
  if (TRUTHY.has(raw)) return { disabled: true, source: "env" };
  if (FALSY.has(raw)) return { disabled: false, source: "env" };
  return { disabled: true, source: "env_valeur_inconnue_fail_closed" };
}

const STORE_METHODS = [
  "get", "set", "setIfAbsent", "delete", "consume",
  "casGeneration", "acquireLock", "releaseLock",
];

/**
 * Inspection sans secret : noms de ce qui manque, jamais de valeurs.
 * options: {store, config, forbiddenSecrets} — forbiddenSecrets = secrets
 * MCP/bridge : la clé de chiffrement dédiée ne doit réutiliser aucun d'eux
 * (comparaison sur les formes encodées fournies et sur les octets décodés).
 */
export function inspectWikiLinkConfig(options = {}) {
  const config = options.config ?? wikiLinkConfigFromEnv(options.env ?? process.env);
  const missing = [];
  const store = options.store ?? null;
  if (!store || store.kind !== "upstash") missing.push("store Upstash (UPSTASH_REDIS_REST_URL/TOKEN)");
  else {
    for (const m of STORE_METHODS) {
      if (typeof store[m] !== "function") missing.push(`store.${m}()`);
    }
  }
  const url = String(config.supabaseUrl ?? "").replace(/\/+$/, "");
  let urlOk = false;
  try {
    const parsed = new URL(url);
    urlOk = parsed.protocol === "https:" && !parsed.username && !parsed.password;
  } catch { urlOk = false; }
  if (!urlOk) missing.push("QUANTUM_WIKI_SUPABASE_URL (https)");
  const publishable = String(config.publishableKey ?? "");
  if (!publishable || publishable.startsWith("sb_secret_") || /service_role/.test(publishable)) {
    missing.push("QUANTUM_WIKI_SUPABASE_PUBLISHABLE_KEY (publishable, jamais secret/service-role)");
  }
  const key = parseKey(config.encryptionKey);
  if (!key) missing.push("QUANTUM_WIKI_LINK_ENCRYPTION_KEY (32 octets base64/base64url ou hex)");
  const keyId = String(config.keyId ?? "");
  if (!KEY_ID_RE.test(keyId)) missing.push("QUANTUM_WIKI_LINK_KEY_ID");
  const previousKeys = {};
  for (const [id, value] of Object.entries(config.previousKeys ?? {})) {
    const parsed = KEY_ID_RE.test(id) && id !== keyId ? parseKey(value) : null;
    if (!parsed) missing.push(`QUANTUM_WIKI_LINK_PREVIOUS_KEYS[${id}]`);
    else previousKeys[id] = parsed;
  }
  if (key) {
    for (const forbidden of options.forbiddenSecrets ?? []) {
      if (!forbidden) continue;
      const forbiddenKey = parseKey(forbidden);
      const sameBytes = forbiddenKey && timingSafeEqual(forbiddenKey, key);
      const sameText = typeof config.encryptionKey === "string" &&
        config.encryptionKey.trim() === String(forbidden).trim();
      if (sameBytes || sameText) {
        missing.push("QUANTUM_WIKI_LINK_ENCRYPTION_KEY dédiée (distincte des secrets MCP/bridge)");
        break;
      }
    }
  }
  const accountId = String(config.dedicatedAccountId ?? "").trim().toLowerCase();
  if (accountId && !UUID_RE.test(accountId)) missing.push("QUANTUM_WIKI_DEDICATED_ACCOUNT_ID (UUID du compte dédié)");
  const email = String(config.dedicatedEmail ?? "").trim().toLowerCase();
  if (email && !EMAIL_RE.test(email)) missing.push("QUANTUM_WIKI_DEDICATED_EMAIL");
  // Premier lien : l'e-mail dédié suffit, l'UUID de la session vérifiée est
  // épinglé dans l'enregistrement chiffré et imposé ensuite. Sans e-mail,
  // l'UUID configuré reste obligatoire (jamais les deux absents).
  if (!accountId && !email) {
    missing.push("QUANTUM_WIKI_DEDICATED_EMAIL (ou QUANTUM_WIKI_DEDICATED_ACCOUNT_ID)");
  }
  const allowedRoles = parseWikiAllowedRoles(config.allowedRoles);
  if (!allowedRoles) {
    missing.push("QUANTUM_WIKI_LINK_ALLOWED_ROLES (user,moderator,admin uniquement)");
  }
  return {
    configured: missing.length === 0,
    missing,
    legacyEnvTokenPresent: Boolean(config.legacyEnvTokenPresent),
    killSwitch: wikiLinkKillSwitch(config.disabled),
    normalized: missing.length === 0 ? {
      supabaseUrl: url, publishableKey: publishable, key, keyId, previousKeys,
      dedicatedAccountId: accountId || null, dedicatedEmail: email || null,
      allowedRoles,
    } : null,
  };
}

// ---- Chiffrement AES-256-GCM -------------------------------------------------
// AAD = compte + génération : recopier un ancien chiffré (rollback) ou le
// déplacer vers un autre compte fait échouer le déchiffrement.

const aad = (accountId, generation) =>
  Buffer.from(`quantum-wiki-link:v1:${accountId}:${generation}`, "utf8");

export function encryptWikiRefreshToken({ key, keyId, accountId, generation, plaintext }) {
  const keyBuf = parseKey(key);
  if (!keyBuf || !KEY_ID_RE.test(String(keyId ?? "")) || !UUID_RE.test(String(accountId ?? "")) ||
      !Number.isSafeInteger(generation) || generation < 1 ||
      typeof plaintext !== "string" || !plaintext || plaintext.length > MAX_TOKEN_CHARS) {
    throw new WikiLinkError("wiki_link_crypto_invalid", "chiffrement du jeton Wiki impossible (paramètres invalides)");
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyBuf, iv, { authTagLength: 16 });
  cipher.setAAD(aad(accountId.toLowerCase(), generation));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return {
    keyId, iv: iv.toString("base64url"),
    tag: cipher.getAuthTag().toString("base64url"),
    ciphertext: ciphertext.toString("base64url"),
  };
}

export function decryptWikiRefreshToken({ keys, record }) {
  try {
    const keyBuf = parseKey(keys?.[record?.keyId]);
    if (!keyBuf) throw new Error("key");
    const iv = Buffer.from(record.iv, "base64url");
    const tag = Buffer.from(record.tag, "base64url");
    if (iv.length !== 12 || tag.length !== 16 || !B64URL_RE.test(record.ciphertext)) {
      throw new Error("shape");
    }
    const decipher = createDecipheriv("aes-256-gcm", keyBuf, iv, { authTagLength: 16 });
    decipher.setAAD(aad(String(record.accountId).toLowerCase(), record.generation));
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(record.ciphertext, "base64url")), decipher.final(),
    ]).toString("utf8");
    if (!plaintext || plaintext.length > MAX_TOKEN_CHARS) throw new Error("shape");
    return plaintext;
  } catch {
    // Générique et fail-closed : ni clé, ni jeton, ni cause précise.
    throw new WikiLinkError(
      "wiki_link_decrypt_failed",
      "jeton Wiki lié illisible (clé dédiée ou enregistrement invalide) : vérifier la clé côté hébergeur puis relier le compte dédié, ne pas réessayer en boucle",
    );
  }
}

// ---- Page /wiki/link (sans JavaScript) --------------------------------------

const PAGE_CSS = [
  "body{font-family:system-ui,sans-serif;margin:0;padding:24px;background:#0b1220;color:#e8eefc}",
  "main{max-width:520px;margin:0 auto;background:#131c30;border:1px solid #2a3a5f;border-radius:16px;padding:24px}",
  "h1{font-size:22px;margin:0 0 12px}p{line-height:1.5;color:#b9c6e4}",
  "label{display:block;margin:16px 0 6px;font-weight:600}",
  "input[type=email],input[type=password]{width:100%;box-sizing:border-box;padding:12px;border-radius:10px;border:1px solid #2a3a5f;background:#0b1220;color:#e8eefc}",
  "button{margin-top:20px;width:100%;padding:12px;border:0;border-radius:10px;background:#1d4ed8;color:#fff;font-weight:700;cursor:pointer}",
  ".warn{border:1px solid #b45309;background:#2a1c07;color:#fcd9a0;border-radius:10px;padding:12px}",
  ".ok{border:1px solid #15803d;background:#0a2415;color:#a7f3c5;border-radius:10px;padding:12px}",
  ".err{border:1px solid #b91c1c;background:#2a0a0a;color:#fecaca;border-radius:10px;padding:12px}",
].join("");

const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");

export function wikiLinkPageHeaders() {
  const styleHash = createHash("sha256").update(PAGE_CSS).digest("base64");
  return {
    "content-type": "text/html; charset=utf-8",
    "content-security-policy":
      `default-src 'none'; style-src 'sha256-${styleHash}'; form-action 'self'; ` +
      "base-uri 'none'; object-src 'none'; frame-ancestors 'none'",
    "cache-control": "no-store",
    pragma: "no-cache",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "cross-origin-opener-policy": "same-origin",
    "cross-origin-resource-policy": "same-origin",
    "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  };
}

/**
 * Page autonome : aucun script, aucune ressource externe, formulaire POST
 * même origine. Le mot de passe n'est jamais réaffiché. `challenge` =
 * {csrfToken, signedState} émis par createChallenge (usage unique, 10 min).
 */
export function renderWikiLinkPage({ status = null, challenge = null, notice = null, error = null, operatorSession = null } = {}) {
  const linked = status?.linked === true;
  // Repli mobile : certains navigateurs intégrés perdent le cookie de
  // session opérateur entre l'ouverture du lien et le POST. La session
  // signée courte durée voyage alors aussi en champ caché (page no-store,
  // no-referrer, CSP stricte), vérifiée côté serveur comme le cookie.
  const hidden = challenge
    ? `<input type="hidden" name="csrf_token" value="${escapeHtml(challenge.csrfToken)}">` +
      `<input type="hidden" name="signed_state" value="${escapeHtml(challenge.signedState)}">` +
      (operatorSession
        ? `<input type="hidden" name="operator_session" value="${escapeHtml(operatorSession)}">`
        : "")
    : "";
  const form = !challenge ? "" : linked
    ? `<form method="post" action="/wiki/unlink">${hidden}` +
      `<label><input type="checkbox" name="confirm" value="1" required> ` +
      `Je confirme la déliaison : la session du compte Wiki-AI sera révoquée côté Wiki-AI et le jeton chiffré supprimé.</label>` +
      `<button type="submit">Délier le compte Wiki-AI</button></form>`
    : `<form method="post" action="/wiki/link">${hidden}` +
      `<label for="email">E-mail du compte Wiki-AI autorisé</label>` +
      `<input id="email" name="email" type="email" autocomplete="username" required maxlength="320" value="${escapeHtml(status?.dedicated_email ?? "")}">` +
      `<label for="password">Mot de passe du compte Wiki-AI (saisi une seule fois)</label>` +
      `<input id="password" name="password" type="password" autocomplete="current-password" required maxlength="1024">` +
      `<button type="submit">Lier le compte Wiki-AI</button></form>`;
  return "<!doctype html><html lang=\"fr\"><head><meta charset=\"utf-8\">" +
    "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">" +
    "<title>Liaison Wiki-AI — Quantum MCP</title>" +
    `<style>${PAGE_CSS}</style></head><body><main>` +
    "<h1>Liaison Wiki-AI du MCP Quantum</h1>" +
    `<p class="warn">Compte <strong>Wiki-AI configuré côté serveur</strong> uniquement — aucun autre compte. ` +
    "Le mot de passe est échangé une seule fois " +
    "contre une session Wiki-AI, puis oublié : il n'est ni stocké ni journalisé. Seul le " +
    "jeton de session, chiffré, est conservé côté serveur et peut être révoqué ici. " +
    "Si ce compte est admin/modérateur, sa session garde ces droits côté Wiki-AI : " +
    "ne le lier que sur choix explicite du propriétaire du compte.</p>" +
    (status?.disabled ? `<p class="err">Liaison coupée par le kill-switch serveur.</p>` : "") +
    (linked
      ? `<p class="ok">Compte Wiki-AI lié (génération ${escapeHtml(status.generation)}).</p>`
      : `<p>Aucun compte Wiki-AI lié pour le moment.</p>`) +
    (notice ? `<p class="ok">${escapeHtml(notice)}</p>` : "") +
    (error ? `<p class="err">${escapeHtml(error)}</p>` : "") +
    form +
    "</main></body></html>";
}

// ---- Service -----------------------------------------------------------------

export function createWikiLinkService(options = {}) {
  const inspection = inspectWikiLinkConfig(options);
  if (!inspection.configured) throw notConfigured(inspection.missing);
  const config = inspection.normalized;
  const store = options.store;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") throw notConfigured(["fetch"]);
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const audit = typeof options.audit === "function" ? options.audit : () => {};
  const verifyDedicatedAccount = options.verifyDedicatedAccount ?? null;
  const lockWaitMs = options.lockWaitMs ?? 12_000;
  const keys = { [config.keyId]: config.key, ...config.previousKeys };
  // Clé de signature des défis dérivée (séparation de domaine) de la clé dédiée.
  const stateKey = createHmac("sha256", config.key)
    .update("quantum-wiki-link:state-signing:v1").digest();
  let accessCache = null; // {accessToken, expiresAt, generation} mémoire seule

  const emit = (event, fields = {}) => {
    try { audit({ event, at: new Date(now()).toISOString(), ...fields }); } catch { /* audit ne casse rien */ }
  };
  const storeCall = async (fn) => {
    try { return await fn(); } catch (err) {
      if (err instanceof WikiLinkError) throw err;
      throw new WikiLinkError(
        "wiki_link_store_unavailable",
        "store de liaison Wiki indisponible : aucune écriture Wiki (fail-closed), réessaie plus tard", true,
      );
    }
  };

  async function readRecord() {
    const record = await storeCall(() => store.get(RECORD_KEY));
    if (record === null || record === undefined) return null;
    const valid = record && typeof record === "object" && record.version === 1 &&
      ["linked", "revoked"].includes(record.status) &&
      UUID_RE.test(String(record.accountId ?? "")) &&
      Number.isSafeInteger(record.generation) && record.generation >= 1;
    if (!valid) {
      throw new WikiLinkError("wiki_link_record_invalid",
        "enregistrement de liaison Wiki invalide : aucune écriture (fail-closed), délier puis relier le compte Wiki-AI");
    }
    if (config.dedicatedAccountId &&
        String(record.accountId).toLowerCase() !== config.dedicatedAccountId) {
      throw new WikiLinkError("wiki_link_account_mismatch",
        "la liaison stockée ne correspond pas au compte Wiki-AI autorisé configuré : aucune écriture (fail-closed)");
    }
    return record;
  }

  async function assertEnabled() {
    const fromEnv = wikiLinkKillSwitch(
      options.config?.disabled ?? options.env?.QUANTUM_WIKI_LINK_DISABLED ??
      (options.config || options.env ? "" : process.env.QUANTUM_WIKI_LINK_DISABLED ?? ""));
    if (fromEnv.disabled) {
      throw new WikiLinkError("wiki_link_disabled",
        `liaison Wiki-AI coupée par kill-switch (${fromEnv.source}) : aucune écriture, réactivation côté serveur uniquement`);
    }
    const flag = await storeCall(() => store.get(DISABLED_KEY));
    if (flag?.disabled === true) {
      throw new WikiLinkError("wiki_link_disabled",
        "liaison Wiki-AI coupée par kill-switch (store) : aucune écriture, réactivation côté serveur uniquement");
    }
  }

  async function status() {
    let disabled = wikiLinkKillSwitch(
      options.config?.disabled ?? options.env?.QUANTUM_WIKI_LINK_DISABLED ??
      (options.config || options.env ? "" : process.env.QUANTUM_WIKI_LINK_DISABLED ?? "")).disabled;
    if (!disabled) {
      const flag = await storeCall(() => store.get(DISABLED_KEY));
      disabled = flag?.disabled === true;
    }
    const record = await readRecord();
    return {
      configured: true,
      disabled,
      linked: record?.status === "linked",
      generation: record?.generation ?? null,
      account_id: record?.accountId ?? config.dedicatedAccountId,
      dedicated_email: config.dedicatedEmail,
      allowed_roles: config.allowedRoles,
      linked_at: record?.linkedAt ?? null,
      updated_at: record?.updatedAt ?? null,
    };
  }

  async function withLock(fn) {
    const deadline = now() + lockWaitMs;
    let lockId = null;
    for (;;) {
      lockId = await storeCall(() => store.acquireLock(LOCK_KEY, LOCK_TTL_MS));
      if (lockId) break;
      if (now() >= deadline) {
        throw new WikiLinkError("wiki_link_busy",
          "liaison Wiki occupée par une autre instance : réessaie dans quelques secondes", true);
      }
      await sleep(100);
    }
    try { return await fn(); } finally {
      const released = await storeCall(() => store.releaseLock(LOCK_KEY, lockId)).catch(() => false);
      if (!released) emit("wiki_link_lock_release_failed", {});
    }
  }

  // ---- Défis CSRF + état signé (usage unique, liés au sujet opérateur) ----
  const subjectHash = (subject) =>
    createHmac("sha256", stateKey).update(`subject:${subject}`).digest("hex");
  const csrfHash = (csrf) =>
    createHmac("sha256", stateKey).update(`csrf:${csrf}`).digest("hex");

  function assertSubject(subject) {
    if (typeof subject !== "string" || !subject || subject.length > 256) {
      throw new WikiLinkError("wiki_link_operator_required",
        "opérateur Quantum authentifié requis pour lier/délier le compte Wiki-AI");
    }
  }

  async function createChallenge({ subject, purpose }) {
    assertSubject(subject);
    if (!["link", "unlink"].includes(purpose)) {
      throw new WikiLinkError("validation", "purpose: link ou unlink");
    }
    // La déliaison reste possible sous kill-switch (séquence urgence
    // N1 -> N2) ; seule la liaison est bloquée quand le switch est fermé.
    if (purpose === "link") await assertEnabled();
    const nonce = randomUUID();
    const csrfToken = randomBytes(32).toString("base64url");
    const exp = Math.floor(now() / 1000) + CHALLENGE_TTL_SEC;
    const stored = await storeCall(() => store.setIfAbsent(
      CHALLENGE_PREFIX + createHmac("sha256", stateKey).update(`nonce:${nonce}`).digest("hex"),
      { subjectHash: subjectHash(subject), csrfHash: csrfHash(csrfToken), purpose, exp },
      CHALLENGE_TTL_SEC,
    ));
    if (!stored) {
      throw new WikiLinkError("wiki_link_busy", "défi de liaison déjà émis : recharge la page", true);
    }
    const payload = Buffer.from(JSON.stringify(
      { v: 1, purpose, sub: subjectHash(subject), nonce, exp }), "utf8").toString("base64url");
    const signature = createHmac("sha256", stateKey).update(payload).digest("base64url");
    return { csrfToken, signedState: `${payload}.${signature}`, expiresAt: exp * 1000 };
  }

  async function consumeChallenge({ subject, purpose, csrfToken, signedState }) {
    const invalid = () => new WikiLinkError("wiki_link_challenge_invalid",
      "formulaire de liaison expiré ou déjà utilisé : recharge la page /wiki/link et réessaie");
    assertSubject(subject);
    if (typeof csrfToken !== "string" || typeof signedState !== "string" ||
        csrfToken.length > 256 || signedState.length > 2048) throw invalid();
    const dot = signedState.lastIndexOf(".");
    if (dot <= 0) throw invalid();
    const payload = signedState.slice(0, dot);
    const given = Buffer.from(signedState.slice(dot + 1), "base64url");
    const expected = createHmac("sha256", stateKey).update(payload).digest();
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw invalid();
    let claims;
    try { claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")); }
    catch { throw invalid(); }
    if (claims?.v !== 1 || claims.purpose !== purpose ||
        claims.sub !== subjectHash(subject) ||
        typeof claims.exp !== "number" || claims.exp <= Math.floor(now() / 1000) ||
        typeof claims.nonce !== "string") throw invalid();
    const key = CHALLENGE_PREFIX +
      createHmac("sha256", stateKey).update(`nonce:${claims.nonce}`).digest("hex");
    // Lecture d'abord : un CSRF faux ne brûle pas le défi légitime ; la
    // consommation atomique ensuite rend le rejeu impossible.
    const pending = await storeCall(() => store.get(key));
    if (!pending || pending.purpose !== purpose ||
        pending.subjectHash !== claims.sub ||
        typeof pending.csrfHash !== "string") throw invalid();
    const givenCsrf = Buffer.from(csrfHash(csrfToken), "hex");
    const expectedCsrf = Buffer.from(pending.csrfHash, "hex");
    if (givenCsrf.length !== expectedCsrf.length ||
        !timingSafeEqual(givenCsrf, expectedCsrf)) throw invalid();
    const consumed = await storeCall(() => store.consume(key));
    if (!consumed || consumed.csrfHash !== pending.csrfHash) throw invalid();
  }

  // ---- Appels Supabase (publishable + jeton utilisateur, jamais service-role)
  async function supabase(path, { method = "POST", accessToken = null, body = null } = {}) {
    let res;
    try {
      res = await fetchImpl(`${config.supabaseUrl}${path}`, {
        method,
        headers: {
          apikey: config.publishableKey,
          "content-type": "application/json",
          ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
        },
        ...(body === null ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch {
      throw new WikiLinkError("wiki_upstream_unavailable",
        "Wiki-AI/Supabase injoignable, réessaie une fois puis signale", true);
    }
    const data = await res.json().catch(() => null);
    return { res, data };
  }

  function assertDedicatedSession(data, expectedAccountId = config.dedicatedAccountId) {
    const user = data?.user ?? null;
    const accountId = String(user?.id ?? "").toLowerCase();
    if (!data?.access_token || !data?.refresh_token ||
        String(data.access_token).length > MAX_TOKEN_CHARS ||
        String(data.refresh_token).length > MAX_TOKEN_CHARS) {
      throw new WikiLinkError("wiki_link_upstream_invalid",
        "réponse Wiki-AI sans session complète : rien n'a été lié, réessaie une fois", true);
    }
    if (expectedAccountId && accountId !== expectedAccountId) {
      throw new WikiLinkError("wiki_link_account_mismatch",
        "ce compte n'est pas le compte Wiki-AI autorisé configuré : liaison refusée, rien n'a été stocké");
    }
    if (config.dedicatedEmail && user?.email &&
        String(user.email).toLowerCase() !== config.dedicatedEmail) {
      throw new WikiLinkError("wiki_link_account_mismatch",
        "l'e-mail de la session ne correspond pas au compte Wiki-AI autorisé configuré : liaison refusée, rien n'a été stocké");
    }
    const roles = [user?.app_metadata?.role, user?.user_metadata?.role, user?.role]
      .filter((r) => typeof r === "string").map((r) => r.toLowerCase());
    if (roles.some((r) => ALWAYS_REFUSED_ROLES.has(r) ||
        (KNOWN_WIKI_ROLES.has(r) && !config.allowedRoles.includes(r)))) {
      throw new WikiLinkError("wiki_link_privileged_account",
        "rôle Wiki non autorisé pour le compte configuré : liaison refusée, rien n'a été stocké");
    }
    return accountId;
  }

  async function logoutQuietly(accessToken, scope = "local") {
    if (!accessToken) return false;
    try {
      const { res } = await supabase(`/auth/v1/logout?scope=${scope}`, { accessToken, body: {} });
      return res.ok || [401, 403, 404].includes(res.status);
    } catch { return false; }
  }

  function linkedRecord(generation, refreshToken, linkedAt, accountId = config.dedicatedAccountId) {
    const at = new Date(now()).toISOString();
    return {
      version: 1, status: "linked", accountId, generation,
      ...encryptWikiRefreshToken({
        key: config.key, keyId: config.keyId,
        accountId, generation, plaintext: refreshToken,
      }),
      linkedAt: linkedAt ?? at, updatedAt: at,
    };
  }

  // ---- Liaison (mot de passe saisi une fois, jamais conservé) ----
  async function linkWithPassword({ subject, csrfToken, signedState, email, password } = {}) {
    await assertEnabled();
    await consumeChallenge({ subject, purpose: "link", csrfToken, signedState });
    const cleanEmail = String(email ?? "").trim().toLowerCase();
    let pw = typeof password === "string" ? password : "";
    try {
      if (!EMAIL_RE.test(cleanEmail) || cleanEmail.length > 320 || !pw || pw.length > 1024) {
        throw new WikiLinkError("wiki_link_credentials_refused",
          "identifiants du compte Wiki-AI refusés : vérifier l'e-mail et le mot de passe du compte autorisé, rien n'a été stocké");
      }
      if (config.dedicatedEmail && cleanEmail !== config.dedicatedEmail) {
        throw new WikiLinkError("wiki_link_account_mismatch",
          "cet e-mail n'est pas celui du compte Wiki-AI autorisé configuré : liaison refusée, rien n'a été stocké");
      }
      const { res, data } = await supabase("/auth/v1/token?grant_type=password", {
        body: { email: cleanEmail, password: pw },
      });
      pw = ""; // oublié dès l'échange, avant tout autre traitement
      if (!res.ok) {
        if (res.status === 429) {
          throw new WikiLinkError("wiki_rate_limited", "Wiki-AI limite les tentatives, réessaie plus tard", true);
        }
        if (res.status >= 500) {
          throw new WikiLinkError("wiki_upstream_unavailable", "Wiki-AI/Supabase en erreur, réessaie une fois", true);
        }
        // Générique : pas d'énumération de compte, aucun détail amont.
        throw new WikiLinkError("wiki_link_credentials_refused",
          "identifiants du compte Wiki-AI refusés : vérifier l'e-mail et le mot de passe du compte autorisé, rien n'a été stocké");
      }
      let accountId;
      try {
        accountId = assertDedicatedSession(data);
        if (verifyDedicatedAccount) {
          const ok = await verifyDedicatedAccount({
            accessToken: data.access_token, accountId, supabaseUrl: config.supabaseUrl,
            publishableKey: config.publishableKey,
          });
          if (ok !== true) {
            throw new WikiLinkError("wiki_link_privileged_account",
              "rôle du compte Wiki-AI non confirmé comme autorisé : liaison refusée, rien n'a été stocké");
          }
        }
      } catch (err) {
        await logoutQuietly(data?.access_token); // session refusée = session tuée
        if (err instanceof WikiLinkError) throw err;
        throw new WikiLinkError("wiki_link_privileged_account",
          "rôle du compte Wiki-AI non confirmé comme autorisé : liaison refusée, rien n'a été stocké");
      }
      return await withLock(async () => {
        const existing = await readRecord();
        if (existing?.status === "linked") {
          await logoutQuietly(data.access_token);
          throw new WikiLinkError("wiki_link_already_linked",
            "un compte Wiki-AI est déjà lié : délier d'abord (révocation), puis relier");
        }
        if (existing && String(existing.accountId).toLowerCase() !== accountId) {
          await logoutQuietly(data.access_token);
          throw new WikiLinkError("wiki_link_account_mismatch",
            "ce compte n'est pas celui épinglé lors de la première liaison : liaison refusée, rien n'a été stocké");
        }
        const generation = existing ? existing.generation + 1 : 1;
        const record = linkedRecord(generation, data.refresh_token, null, accountId);
        const result = existing
          ? await storeCall(() => store.casGeneration(RECORD_KEY, existing.generation, record, null))
          : { status: await storeCall(() => store.setIfAbsent(RECORD_KEY, record, null)) ? "ok" : "conflict" };
        if (result.status !== "ok") {
          await logoutQuietly(data.access_token);
          throw new WikiLinkError("wiki_link_conflict",
            "liaison modifiée par une autre instance : recharge la page et réessaie", true);
        }
        accessCache = {
          accessToken: data.access_token, generation,
          expiresAt: now() + Math.max(60, Number(data.expires_in) || 3600) * 1000,
        };
        emit("wiki_link_linked", { generation, account_id: accountId });
        return { status: "linked", generation, account_id: accountId };
      });
    } finally {
      pw = "";
    }
  }

  // ---- Résolution d'access token + rotation persistée CAS ----
  async function resolveAccessToken() {
    await assertEnabled();
    const before = await readRecord();
    if (!before || before.status !== "linked") {
      accessCache = null;
      throw new WikiLinkError("wiki_not_linked",
        "compte Wiki-AI autorisé non lié côté serveur MCP : lier le compte Wiki-AI sur /wiki/link (jamais de mot de passe dans le chat ni Git). En attendant, wiki.draft_propose prépare le brouillon sans le poster.");
    }
    if (accessCache?.generation === before.generation &&
        accessCache.expiresAt > now() + 30_000) {
      return authResult(accessCache.accessToken, before.generation, before.accountId);
    }
    return withLock(async () => {
      await assertEnabled();
      const record = await readRecord();
      if (!record || record.status !== "linked") {
        accessCache = null;
        throw new WikiLinkError("wiki_link_revoked",
          "liaison Wiki-AI révoquée pendant l'opération : rien n'a été posté, ne pas réessayer");
      }
      if (accessCache?.generation === record.generation &&
          accessCache.expiresAt > now() + 30_000) {
        return authResult(accessCache.accessToken, record.generation, record.accountId);
      }
      const refreshToken = decryptWikiRefreshToken({ keys, record });
      const { res, data } = await supabase("/auth/v1/token?grant_type=refresh_token", {
        body: { refresh_token: refreshToken },
      });
      if (!res.ok) {
        accessCache = null;
        if ([400, 401, 403].includes(res.status)) {
          emit("wiki_link_session_dead", { generation: record.generation });
          throw new WikiLinkError("wiki_link_revoked",
            "session Wiki-AI révoquée ou expirée (déliaison ou changement de mot de passe du compte Wiki-AI) : relier le compte Wiki-AI sur /wiki/link, ne pas réessayer en boucle");
        }
        if (res.status === 429) {
          throw new WikiLinkError("wiki_rate_limited", "Wiki-AI limite les requêtes, réessaie plus tard", true);
        }
        throw new WikiLinkError("wiki_upstream_unavailable",
          "Wiki-AI/Supabase en erreur pendant le renouvellement, réessaie une fois", true);
      }
      assertDedicatedSession(data, record.accountId);
      // Persister la rotation AVANT de rendre l'access token : un crash
      // après l'échange ne doit jamais faire représenter l'ancien refresh.
      const generation = record.generation + 1;
      const next = linkedRecord(generation, data.refresh_token, record.linkedAt ?? null, record.accountId);
      const result = await storeCall(() =>
        store.casGeneration(RECORD_KEY, record.generation, next, null));
      if (result.status !== "ok") {
        accessCache = null;
        emit("wiki_link_rotation_conflict", { generation: record.generation });
        throw new WikiLinkError("wiki_link_conflict",
          "rotation de session Wiki en conflit avec une autre instance : rien n'a été posté, réessaie une fois", true);
      }
      accessCache = {
        accessToken: data.access_token, generation,
        expiresAt: now() + Math.max(60, Number(data.expires_in) || 3600) * 1000,
      };
      emit("wiki_link_rotated", { generation });
      return authResult(data.access_token, generation, record.accountId);
    });
  }

  const authResult = (accessToken, generation, accountId) => ({
    url: config.supabaseUrl, key: config.publishableKey,
    accessToken, authorId: accountId, generation,
  });

  // ---- Révocation ----
  async function setDisabled(disabled, { subject } = {}) {
    assertSubject(subject);
    if (disabled === true) {
      await storeCall(() => store.set(DISABLED_KEY,
        { disabled: true, at: new Date(now()).toISOString() }, null));
      accessCache = null;
    } else if (disabled === false) {
      await storeCall(() => store.delete(DISABLED_KEY));
    } else {
      throw new WikiLinkError("validation", "disabled: true ou false");
    }
    emit(disabled ? "wiki_link_disabled_set" : "wiki_link_disabled_cleared", {});
    return status();
  }

  async function unlink({ subject, csrfToken, signedState, confirm, scope = "local", verify = false } = {}) {
    if (confirm !== true) {
      throw new WikiLinkError("confirmation_required",
        "déliaison destructive : confirmation explicite requise, rien n'a été fait");
    }
    if (!["local", "global"].includes(scope)) {
      throw new WikiLinkError("validation", "scope: local (session MCP seule) ou global (toutes les sessions du compte Wiki-AI)");
    }
    await consumeChallenge({ subject, purpose: "unlink", csrfToken, signedState });
    return withLock(async () => {
      const record = await readRecord();
      accessCache = null; // stoppe cette instance avant tout appel réseau
      if (!record || record.status !== "linked") {
        return { status: "not_linked", server_revoked: false, secret_deleted: false, scope };
      }
      let serverRevoked = false;
      let latestRefresh = null;
      let failureCode = null;
      try {
        latestRefresh = decryptWikiRefreshToken({ keys, record });
        const { res, data } = await supabase("/auth/v1/token?grant_type=refresh_token", {
          body: { refresh_token: latestRefresh },
        });
        if (res.ok && data?.access_token) {
          latestRefresh = data.refresh_token ?? latestRefresh;
          serverRevoked = await logoutQuietly(data.access_token, scope);
          if (!serverRevoked) failureCode = "wiki_upstream_unavailable";
        } else if ([400, 401, 403].includes(res.status)) {
          serverRevoked = true; // session déjà morte (mot de passe changé, etc.)
        } else {
          failureCode = res.status === 429 ? "wiki_rate_limited" : "wiki_upstream_unavailable";
        }
      } catch (err) {
        failureCode = err instanceof WikiLinkError ? err.code : "wiki_upstream_unavailable";
      }
      // Tombstone CAS même si le logout serveur échoue : le secret local est
      // supprimé et aucune rotation en vol ne peut ressusciter la liaison.
      const generation = record.generation + 1;
      const tombstone = {
        version: 1, status: "revoked", accountId: record.accountId, generation,
        keyId: null, iv: null, tag: null, ciphertext: null,
        linkedAt: record.linkedAt ?? null, updatedAt: new Date(now()).toISOString(),
        revokedAt: new Date(now()).toISOString(),
      };
      const result = await storeCall(() =>
        store.casGeneration(RECORD_KEY, record.generation, tombstone, null));
      if (result.status !== "ok") {
        throw new WikiLinkError("wiki_link_conflict",
          "déliaison en conflit avec une autre instance : vérifier l'état puis réessayer", true);
      }
      let verifiedDead = null;
      if (verify && latestRefresh && serverRevoked) {
        try {
          const { res } = await supabase("/auth/v1/token?grant_type=refresh_token", {
            body: { refresh_token: latestRefresh },
          });
          verifiedDead = !res.ok;
        } catch { verifiedDead = null; }
      }
      emit("wiki_link_unlinked", { generation, scope, server_revoked: serverRevoked });
      return {
        status: serverRevoked ? "unlinked" : "unlinked_local_only",
        server_revoked: serverRevoked,
        secret_deleted: true,
        scope,
        generation,
        verified_refresh_dead: verifiedDead,
        ...(serverRevoked ? {} : {
          failure_code: failureCode ?? "inconnu",
          escalate: "logout serveur non confirmé : activer le kill-switch puis changer le mot de passe du compte Wiki-AI dans Wiki-AI (jamais via le chat/MCP)",
        }),
        note: "access token déjà émis : reste accepté par la RLS Wiki-AI jusqu'à son expiration (défaut 1 h)",
      };
    });
  }

  // ---- HTTP /wiki/link + /wiki/unlink (à brancher dans app.js) ----
  // L'authentification opérateur (subject) et le rate-limit restent à
  // l'appelant : ce module ne crée aucune session navigateur.
  async function handleHttp({ method, path, subject, form = {}, origin = null, baseUrl = null, operatorSession = null } = {}) {
    const headers = wikiLinkPageHeaders();
    const page = (statusCode, body) => ({ status: statusCode, headers, body });
    try {
      assertSubject(subject);
      if (method === "GET" && path === "/wiki/link") {
        const current = await status();
        const challenge = current.disabled && !current.linked ? null
          : await createChallenge({ subject, purpose: current.linked ? "unlink" : "link" });
        return page(200, renderWikiLinkPage({ status: current, challenge, operatorSession }));
      }
      if (method === "POST" && (path === "/wiki/link" || path === "/wiki/unlink")) {
        // POST navigateur : origine concrète étrangère refusée. Absente ou
        // "null" acceptée (navigateurs mobiles intégrés) : la session
        // opérateur signée + le défi CSRF usage unique protègent le POST.
        let expectedOrigin = null;
        try { expectedOrigin = new URL(baseUrl).origin; } catch { expectedOrigin = null; }
        if (!expectedOrigin || (origin && origin !== "null" && origin !== expectedOrigin)) {
          throw new WikiLinkError("wiki_link_origin_refused",
            "origine du formulaire refusée : rouvrir la page /wiki/link depuis Quantum");
        }
        if (path === "/wiki/link") {
          const result = await linkWithPassword({
            subject, csrfToken: form.csrf_token, signedState: form.signed_state,
            email: form.email, password: form.password,
          });
          return page(200, renderWikiLinkPage({
            status: await status(),
            notice: `Compte Wiki-AI lié (génération ${result.generation}). Tu peux fermer cette page.`,
          }));
        }
        const result = await unlink({
          subject, csrfToken: form.csrf_token, signedState: form.signed_state,
          confirm: form.confirm === "1" || form.confirm === true,
          // Page = scope local uniquement ; global réservé à l'appel
          // opérateur direct avec approbation explicite.
          scope: "local",
        });
        return page(200, renderWikiLinkPage({
          status: await status(),
          notice: result.server_revoked
            ? "Compte Wiki-AI délié et session révoquée côté Wiki-AI."
            : "Secret local supprimé, mais révocation serveur non confirmée : activer le kill-switch puis changer le mot de passe du compte dédié dans Wiki-AI.",
        }));
      }
      return page(404, renderWikiLinkPage({ error: "Page introuvable." }));
    } catch (err) {
      const known = err instanceof WikiLinkError;
      const statusCode = !known ? 500
        : err.code === "wiki_link_operator_required" ? 401
        : err.code === "wiki_link_origin_refused" ? 403
        : err.code === "wiki_link_disabled" ? 503
        : err.retryable ? 503 : 400;
      let current = null;
      try { current = await status(); } catch { current = null; }
      return page(statusCode, renderWikiLinkPage({
        status: current,
        error: known ? err.message : "Erreur interne de liaison : rien n'a été stocké, réessaie plus tard.",
      }));
    }
  }

  return {
    status, assertEnabled, createChallenge, linkWithPassword,
    resolveAccessToken, unlink, setDisabled, handleHttp,
    dedicatedAccountId: config.dedicatedAccountId,
  };
}
