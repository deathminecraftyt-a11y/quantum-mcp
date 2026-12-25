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
//
// SÉCURITÉ (fail-closed, défense en profondeur côté serveur — l'adapter app
// reste la dernière ligne et DOIT appliquer les mêmes blocages) :
//   - Blocages durs AVANT mise en file ET re-vérifiés à la délivrance (poll) :
//     domaines sensibles banque/mail/santé/admin/État (liste BE/FR curatée +
//     labels + chemins), paiement, mot de passe/OTP/captcha/cookies,
//     onglets privés, anti-SSRF (toute IP littérale, localhost, noms
//     internes, https uniquement), anti-exfiltration (paramètres secrets ou
//     haute entropie, JWT/Bearer/clés/IBAN/carte dans URL, texte et requête).
//     Aucun « tout accepter », aucun drapeau d'approbation dans les args ne
//     peut lever ces blocages : ils sont refusés, pas négociés.
//   - Approbation liée à l'action exacte : chaque commande porte un
//     approval_hash (SHA-256 de l'action + args canoniques) et un résumé
//     expurgé ; l'app doit lier le consentement à ce hash, jamais à la
//     seule origine/session.
//   - Session fail-closed : clé absente/expirée/invalide => "stopped",
//     jamais "running". Reprise uniquement par action explicite.
//   - Révocation atomique autant que le store le permet (sans CAS) :
//     tombstone `search-revoked:<id>` posé par setIfAbsent AVANT toute
//     mutation ; auth/heartbeat/poll/result/liste le vérifient, donc une
//     écriture concurrente qui ressuscite l'enregistrement appareil ne
//     ressuscite pas l'accès. Jeton à expiration absolue (90 j, non
//     glissante). Le serveur ne voit jamais de mot de passe, de cookie ni
//     de contenu d'onglet privé.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { sanitizeSnapshot, createLiveViewTokens } from "./search-live.js";

export const SEARCH_RELAY_PROTOCOL = "quantum-search-relay/1";
const PAIRING_TTL_SEC = 600;
const DEVICE_TTL_SEC = 90 * 24 * 3600;
const COMMAND_TTL_SEC = 3600;
const JOURNAL_TTL_SEC = 7 * 24 * 3600;
const MAX_JOURNAL = 300;
const MAX_DEVICES_PER_ACCOUNT = 10;
const CLAIM_LEASE_MS = 30_000; // sans résultat après 30 s, la commande est redélivrée (app crashée / contrat rejeté)
const MAX_DELIVERIES = 40;
const LONG_POLL_MAX_MS = 20_000;
// Correctif événementiel hybride (quota Upstash) : AUCUN contrôle Redis
// périodique rapide. Le long-poll dort en mémoire et n'est réveillé que
// par un événement (dispatch, changement de session, révocation) sur la
// même instance — l'événement est un simple « ding », jamais la
// commande : à chaque réveil, l'état complet (tombstone, session, file)
// est relu dans le store, seule vérité. Le filet de sécurité ne sert
// qu'au cas cross-instance (dispatch servi par une autre instance
// Vercel, qui ne peut pas réveiller celle-ci) et son rythme suit les
// heures d'activité réelles mesurées (750 commits, Europe/Brussels :
// 72 % entre 13h et 23h, pic 16h) :
//   13h–23h   filet 5 s   (abondance)
//   23h–3h30  filet 10 s  (soirée tardive moyenne)
//   3h30–13h  aucun filet, retry_after_ms 40 s (pause creuse côté app)
//   fenêtre active : filet 1,5 s pendant 2 min après une vraie
//   commande dispatchée/livrée/rendue — la réactivité quand on s'en
//   sert, pas en permanence. Attente toujours plafonnée à 20 s.
const SAFETY_PEAK_MS = 5_000;
const SAFETY_NIGHT_MS = 10_000;
const SAFETY_ACTIVE_MS = 1_500;
const ACTIVE_WINDOW_MS = 120_000;
const OFFPEAK_RETRY_AFTER_MS = 40_000;
const SUPERSEDED_RETRY_AFTER_MS = 5_000;
const brusselsClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Brussels", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
export function brusselsMinutesOfDay(nowMs) {
  const parts = brusselsClock.formatToParts(new Date(nowMs));
  const hour = Number(parts.find((x) => x.type === "hour")?.value ?? 0) % 24;
  const minute = Number(parts.find((x) => x.type === "minute")?.value ?? 0);
  return hour * 60 + minute;
}
/** Plan du filet à un instant donné. safetyMs null = aucun filet. */
export function pollSafetyPlan(nowMs, activeUntilMs = 0) {
  if (activeUntilMs > nowMs) return { band: "active", safetyMs: SAFETY_ACTIVE_MS, retryAfterMs: 0 };
  const mins = brusselsMinutesOfDay(nowMs);
  if (mins >= 13 * 60 && mins < 23 * 60) return { band: "peak", safetyMs: SAFETY_PEAK_MS, retryAfterMs: 0 };
  if (mins >= 23 * 60 || mins < 3 * 60 + 30) return { band: "night", safetyMs: SAFETY_NIGHT_MS, retryAfterMs: 0 };
  return { band: "offpeak", safetyMs: null, retryAfterMs: OFFPEAK_RETRY_AFTER_MS };
}
// Attente de résultat côté dispatch : uniquement quand une commande a
// réellement été demandée, donc un contrôle cross-instance toutes les
// 2 s reste négligeable (borné à 25 s, seulement pendant un appel).
const RESULT_SAFETY_CHECK_MS = 2_000;
// lastSeenAt n.est réécrit que s.il date de plus de 60 s (seuil "en ligne"
// = 90 s) : un SET par cycle de 20 s devenait un coût permanent à vide.
const LAST_SEEN_WRITE_MS = 60_000;
// Réveils intra-instance (dispatch -> long-poll, résultat -> dispatch).
// Le store partagé reste la vérité cross-instance, revérifiée à
// l'arrivée de chaque requête, à chaque réveil, et au contrôle de
// sécurité rare ci-dessus : un réveil perdu ne perd rien, il retarde
// au pire jusqu'au contrôle de sécurité ou au poll suivant.
// Registre mémoire par instance : attentes, fenêtres actives, poll
// actif par appareil. Rien ici n'est une vérité : le store décide.
const registries = new WeakMap();
function registryFor(store) {
  let registry = registries.get(store);
  if (!registry) {
    registry = { waiters: new Map(), activeUntil: new Map(), activePolls: new Map() };
    registries.set(store, registry);
  }
  return registry;
}
function notifyWaiters(store, key) {
  const registry = registryFor(store);
  const set = registry.waiters.get(key);
  if (!set) return;
  registry.waiters.delete(key);
  for (const resolve of set) resolve();
}
/**
 * Enregistre une attente SYNCHRONIQUEMENT, avant toute relecture du
 * store : c'est ce qui ferme la course du réveil perdu (un dispatch qui
 * écrit la file puis sonne entre la lecture vide et l'enregistrement).
 * L'appelant enregistre, relit, puis attend le signal ou son filet.
 */
function createSignal(store, key) {
  const registry = registryFor(store);
  let set = registry.waiters.get(key);
  if (!set) { set = new Set(); registry.waiters.set(key, set); }
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  set.add(resolve);
  return {
    promise,
    cancel() {
      set.delete(resolve);
      if (set.size === 0 && registry.waiters.get(key) === set) registry.waiters.delete(key);
    },
  };
}
function waitForSignal(store, key, timeoutMs) {
  const signal = createSignal(store, key);
  return Promise.race([
    signal.promise,
    new Promise((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      if (typeof timer.unref === "function") timer.unref();
    }),
  ]).finally(() => signal.cancel());
}
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

const hash = (v) => createHash("sha256").update(String(v)).digest("hex");
const normalizeCode = (c) => String(c ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const bounded = (v, max) => (typeof v === "string" ? v.slice(0, max) : v);
// Minuscules + accents retirés, pour comparer labels/chemins FR/EN.
const fold = (v) => String(v ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

export class SearchDeviceError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const blocked = (message) => { throw new SearchDeviceError("POLICY_BLOCKED", message); };
const invalid = (message) => { throw new SearchDeviceError("VALIDATION_ERROR", message); };

// Actions délivrables à l'appareil et leur exigence d'approbation sur l'appareil.
export const DEVICE_ACTIONS = {
  "tabs.list": { approval: false },
  "tab.read": { approval: false },
  "tab.screenshot": { approval: false },
  "page.search": { approval: false },
  "page.snapshot": { approval: false }, // arbre DOM/accessibilité expurgé (search-live.js)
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

// Noms de capacités annoncés par les builds existantes -> action canonique.
// L'app annonce historiquement `page.read`/`tabs.open`… (catalogue
// ecosystem.js) là où l'action relais est `tab.read`/`tab.open` : la garde
// capacité du dispatch normalise ces alias (et les noms d'outils MCP)
// avant de conclure qu'une action n'est pas supportée, sinon un appareil
// à jour serait refusé à tort.
const CAPABILITY_ALIASES = {
  "page.read": "tab.read", "page.screenshot": "tab.screenshot",
  "page.navigate": "tab.navigate", "tabs.open": "tab.open",
  "tabs.close": "tab.close",
  "search.tabs_list": "tabs.list", "search.tab_read": "tab.read",
  "search.tab_screenshot": "tab.screenshot",
  "search.page_search": "page.search", "search.page_snapshot": "page.snapshot",
  "search.bookmarks_list": "bookmarks.list",
  "search.history_search": "history.list", "search.tab_open": "tab.open",
  "search.tab_navigate": "tab.navigate", "search.tab_close": "tab.close",
  "search.page_click": "page.click", "search.page_type": "page.type",
  "search.page_scroll": "page.scroll", "search.web_search": "search.web",
  "search.bookmark_add": "bookmarks.add",
  "search.bookmark_remove": "bookmarks.remove",
};
function normalizeCapability(capability) {
  if (typeof capability !== "string") return null;
  const name = capability.trim();
  if (name in DEVICE_ACTIONS) return name;
  return CAPABILITY_ALIASES[name] ?? null;
}

// Clés d'args autorisées par action (fail-closed : toute clé inconnue, tout
// drapeau de contournement d'approbation ou de mode privé est refusé).
const ALLOWED_ARGS = {
  "tabs.list": [], "bookmarks.list": [],
  "tab.read": ["tabId"], "tab.screenshot": ["tabId"], "tab.close": ["tabId"],
  "page.search": ["tabId", "query"],
  "page.snapshot": ["tabId", "maxElements"],
  "history.list": ["query", "limit"],
  "tab.open": ["url"],
  "tab.navigate": ["tabId", "url"],
  "page.click": ["tabId", "selector", "label"],
  "page.type": ["tabId", "selector", "label", "fieldType", "text", "submit"],
  "page.scroll": ["tabId", "direction", "amount"],
  "search.web": ["query", "engine", "tabId"],
  "bookmarks.add": ["url", "title"],
  "bookmarks.remove": ["id"],
};
const PRIVATE_KEYS = /^(private|isprivate|incognito|isincognito|incognitomode|isprivatemode|privatebrowsing|anonymous|isanonymous|privatetab|istabprivate)$/;
const BYPASS_KEYS = /^(approval|approvalmode|requireapproval|autoapprove|autoapproval|skipapproval|sessionapproval|acceptall|toutaccepter|trusted|bypass|force)$/;

// --- Domaines sensibles -----------------------------------------------------
// Hôtes connus (suffixe exact : l'hôte ou un sous-domaine). Banque/mutuelle/
// santé/mail/compte/État BE+FR+internationaux courants. Liste à entretenir :
// elle complète, sans la remplacer, la règle par labels ci-dessous.
const SENSITIVE_HOSTS = [
  // Banques / finance BE
  "belfius.be", "kbc.be", "kbclive.be", "cbc.be", "ing.be", "bnpparibasfortis.be",
  "argenta.be", "beobank.be", "crelan.be", "axabank.be", "vdk.be", "europabank.be",
  "nagelmackers.be", "delen.be", "keytradebank.be", "hellobank.be", "fintro.be",
  "bpostbank.be", "triodos.be", "deutschebank.be", "rabobank.be", "vanbreda.be",
  "bancontact.be", "payconiq.be", "itsme.be", "itsme-id.be",
  // Banques / finance FR + internationaux
  "credit-agricole.fr", "societegenerale.fr", "bnpparibas.fr", "lcl.fr",
  "caisse-epargne.fr", "banquepopulaire.fr", "boursobank.com", "boursorama.com",
  "fortuneo.fr", "labanquepostale.fr", "cic.fr", "hsbc.fr", "santander.com",
  "bbva.com", "barclays.com", "revolut.com", "wise.com", "n26.com", "bunq.com",
  "monese.com", "paypal.com", "paypal.be", "paypal.fr", "stripe.com",
  "adyen.com", "checkout.com", "klarna.com", "coinbase.com", "binance.com",
  "kraken.com", "bitstamp.net", "etoro.com", "degiro.eu", "degiro.be", "degiro.fr",
  // Mutuelles / santé BE+FR
  "cm.be", "solidaris.be", "mutualites-chretiennes.be", "helan.be", "partenamut.be",
  "mutplus.be", "ameli.fr", "doctolib.fr", "doctolib.be", "mgen.fr", "harmonie-mutuelle.fr",
  // État / identité BE+FR
  "belgium.be", "mygov.be", "csam.be", "myminfin.be", "socialsecurity.be",
  "onem.be", "actiris.be", "vdab.be", "forem.be", "pensionstat.be", "gouv.fr",
  "service-public.fr", "franceconnect.gouv.fr", "impots.gouv.fr", "caf.fr",
  "pole-emploi.fr", "francetravail.fr", "urssaf.fr", "ants.gouv.fr",
  // Mail / cloud / compte
  "gmail.com", "mail.google.com", "accounts.google.com", "drive.google.com",
  "myaccount.google.com", "outlook.com", "outlook.live.com", "hotmail.com",
  "live.com", "icloud.com", "mail.yahoo.com", "proton.me", "protonmail.com",
  "tutanota.com", "tuta.com", "gmx.com", "gmx.fr", "laposte.net",
  "login.microsoftonline.com", "account.microsoft.com", "appleid.apple.com",
  "id.apple.com", "accountscenter.meta.com", "login.live.com",
];
// Labels d'hôte (token exact entre . ou -) sensibles. Token exact, pas de
// sous-chaîne : "accountant" et "author" passent ; "compte-rendu" est
// l'exception bénigne explicite ci-dessous.
const SENSITIVE_LABELS = new Set([
  "banque", "bank", "banking", "webbanking", "homebanking", "mail", "webmail",
  "sante", "health", "mutuelle", "hopital", "hospital", "clinique", "medecin",
  "impots", "tax", "taxes", "fiscal", "gouv", "gov", "egov", "mygov", "csam",
  "itsme", "login", "auth", "sso", "account", "accounts", "compte", "admin",
  "secure", "security", "identity", "identite", "paiement", "payment", "pay",
  "checkout", "billing", "wallet", "portefeuille", "assurance", "insurance",
  "pension", "retraite", "ameli", "doctolib",
  // Marques sensibles en label (anti-lookalike type belfius.be.evil.fr)
  "belfius", "kbc", "argenta", "beobank", "crelan", "revolut", "paypal",
  "stripe", "bancontact", "payconiq", "gmail", "hotmail", "outlook", "icloud",
]);
const BENIGN_LABELS = new Set(["compte-rendu", "compterendu", "accountant", "accountants"]);
// Segments de chemin sensibles (après décodage %XX répété et fold).
const SENSITIVE_PATH = new Set([
  "login", "signin", "sign-in", "connexion", "auth", "oauth", "oauth2", "sso",
  "account", "accounts", "mon-compte", "my-account", "compte", "settings",
  "parametres", "webmail", "inbox", "mail", "checkout", "paiement", "payment",
  "payments", "pay", "billing", "password", "mot-de-passe", "reset-password",
  "forgot-password", "2fa", "mfa", "otp", "verification", "identity", "kyc",
  "admin", "banque", "bank", "wallet", "portefeuille", "commande", "order-confirmation",
]);
const PAYMENT_HOSTS = /(^|\.)(stripe|paypal|adyen|checkout|klarna|bancontact|payconiq)\./i;

// --- Motifs secrets (anti-exfiltration) ------------------------------------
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
const EMAIL_RE = /\b[^\s@]+@[^\s@]+\.[^\s@]{2,}\b/;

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
/** Secret détectable dans un texte libre (texte tapé, requête, titre…). */
function assertNoSecretText(text, what) {
  const s = String(text);
  if (JWT_RE.test(s) || SECRET_TEXT_RE.test(s) || IBAN_RE.test(s.toUpperCase()) || containsCardNumber(s)) {
    blocked(`${what} : motif secret détecté (jeton/clé/IBAN/carte) — jamais transmis par l'IA.`);
  }
}

// Paramètres d'URL : noms secrets interdits ; valeurs longues/haute entropie
// interdites (exfiltration) ; seuls des paramètres bénins courts passent.
const SECRET_PARAM = /^(token|access_token|refresh_token|id_token|auth|authorization|secret|password|passwd|pass|pwd|otp|code|session|sessionid|api[-_]?key|apikey|key|cookie|credential|credentials|private|signature|sig|data|payload|email|mail|phone|tel|iban|card|cvv|pin)$/i;
const BENIGN_PARAM = /^(q|query|search|s|page|p|lang|locale|hl|gl|sort|order|category|cat|tag|type|view|format|ref|utm_[a-z]+|gclid|fbclid)$/i;
function assertQuerySafe(parsed) {
  for (const [k, v] of parsed.searchParams) {
    if (SECRET_PARAM.test(k)) blocked(`Paramètre d'URL sensible interdit (${k}=…) : exfiltration/secret refusé.`);
    if (!BENIGN_PARAM.test(k) && (v.length > 48 || /^[A-Za-z0-9+/=_-]{32,}$/.test(v))) {
      blocked("Valeur de paramètre d'URL trop longue/haute entropie : exfiltration refusée.");
    }
    if (v.length > 200) blocked("Valeur de paramètre d'URL trop longue : refusée.");
    assertNoSecretText(v, "URL");
    if (EMAIL_RE.test(v)) blocked("Adresse e-mail dans l'URL : exfiltration refusée.");
  }
  const frag = parsed.hash.replace(/^#/, "");
  if (frag && (frag.includes("=") || frag.length > 64 || JWT_RE.test(frag))) {
    blocked("Fragment d'URL porteur de données/secret : refusé.");
  }
}

// --- URL : SSRF + sensible + paiement ---------------------------------------
function normalizeHost(hostname) {
  return fold(hostname).replace(/^\[|\]$/g, "").replace(/\.+$/, "");
}
function isIpLiteral(host) {
  // Toute IP littérale est refusée (publique comprise) : c'est la forme
  // SSRF/métadonnées, et un site public légitime a un nom. new URL a déjà
  // normalisé décimal/hex/octal en IPv4 pointée et l'IPv6 mappée en hex
  // ([::ffff:7f00:1]) — d'où le refus de toute forme contenant ":" ou IPv4.
  return host.includes(":") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || /^\d+$/.test(host);
}
function hostIsSensitive(host) {
  if (SENSITIVE_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return true;
  if (PAYMENT_HOSTS.test(host)) return true;
  for (const label of host.split(".")) {
    if (BENIGN_LABELS.has(label)) continue;
    for (const token of label.split("-")) if (SENSITIVE_LABELS.has(token)) return true;
  }
  return false;
}
function decodePath(pathname) {
  let p = pathname;
  for (let i = 0; i < 3; i++) {
    try { const d = decodeURIComponent(p); if (d === p) break; p = d; } catch { break; }
  }
  return fold(p);
}
/** Valide une URL de navigation/favori. Lève POLICY_BLOCKED sinon. */
export function assertUrlSafe(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl || rawUrl.length > 2048 || /[\s\\]/.test(rawUrl)) {
    invalid("URL invalide (chaîne https ≤ 2048 caractères, sans espace).");
  }
  let parsed;
  try { parsed = new URL(rawUrl); } catch { invalid("URL invalide."); }
  if (parsed.protocol !== "https:") {
    blocked("Schéma d'URL interdit : https uniquement (http/file/javascript/data refusés).");
  }
  if (parsed.username || parsed.password) blocked("URL avec identifiants embarqués interdite.");
  if (parsed.port && parsed.port !== "443") blocked("Port non standard interdit (anti-SSRF).");
  const host = normalizeHost(parsed.hostname);
  if (!host || isIpLiteral(host)) blocked("Hôte IP littéral interdit (anti-SSRF/métadonnées).");
  if (!host.includes(".") || /(^|\.)(localhost|local|internal|intranet|home|lan|corp|onion|invalid|test|example)$/.test(host)
      || host === "localhost" || host.endsWith(".localhost")) {
    blocked("Hôte local/interne interdit (anti-SSRF).");
  }
  if (host.split(".").some((l) => l.length > 40 || /^[a-f0-9]{32,}$/.test(l) || /^[A-Za-z0-9_-]{40,}$/.test(l))) {
    blocked("Sous-domaine porteur de données (trop long/haute entropie) : exfiltration refusée.");
  }
  if (hostIsSensitive(host)) {
    blocked("Domaine sensible (banque/mail/santé/compte/État/paiement) : l'utilisateur prend la main, même en « tout accepter ».");
  }
  const segments = decodePath(parsed.pathname).split(/[/_-]+/).filter(Boolean);
  const pathJoined = decodePath(parsed.pathname);
  for (const seg of pathJoined.split("/").filter(Boolean)) {
    if (SENSITIVE_PATH.has(seg)) {
      blocked(`Chemin sensible (/${seg}) : login/compte/paiement/admin = toujours l'utilisateur.`);
    }
  }
  if (segments.some((s) => ["password", "passwd", "captcha"].includes(s))) {
    blocked("Chemin sensible (mot de passe/captcha) : toujours l'utilisateur.");
  }
  assertQuerySafe(parsed);
  assertNoSecretText(rawUrl, "URL");
  return parsed;
}

// --- Cibles click/type --------------------------------------------------------
// Labels/sélecteurs normalisés (accents retirés). Toute interaction
// cookies/captcha/mdp/paiement/login = utilisateur, quelle que soit la
// formulation FR/EN. Le descripteur DOM réel reste à vérifier côté app.
const SENSITIVE_TARGET = new RegExp([
  String.raw`password|passwd|mot de passe|one[- ]?time|otp|2fa|mfa|captcha|recaptcha|hcaptcha|turnstile`,
  String.raw`je ne suis pas un robot|i'?m not a robot|not a robot|verify (you are|you'?re) human|prouver que vous etes humain`,
  String.raw`cookie|consent|consentement|tout accepter|accepter tout|accept all|j'?accepte|autoriser les cookies|refuser les cookies|tout refuser|reject all|gdpr|rgpd`,
  String.raw`\bcvv\b|\bcvc\b|iban|card[-_ ]?number|numero de carte|carte bancaire|credit[-_ ]?card`,
  String.raw`\bpayer\b|pay now|checkout|commander|place order|buy now|acheter maintenant|confirmer (le|la|votre)? ?(paiement|commande)|valider (le|la|votre)? ?(paiement|commande)|finaliser (le|la)? ?(paiement|commande)`,
  String.raw`se connecter|sign[- ]?in|log[- ]?in|connexion|identifiant|itsme|franceconnect`,
].join("|"), "i");
const ALLOWED_FIELD_TYPES = new Set(["text", "search", "email", "url", "tel", "number", "textarea", "date", "time", "month", "week", "textbox", "contenteditable"]);

/**
 * Re-vérification serveur des arguments avant file (défense en profondeur).
 * Fail-closed : action/args inconnus, types inattendus, drapeaux de
 * contournement ou de mode privé = refus. Ne dépend d'aucune approbation :
 * les blocages durs valent même si l'utilisateur a « tout accepté ».
 */
export function assertCommandArgsSafe(action, args = {}) {
  if (!(action in DEVICE_ACTIONS)) invalid(`action inconnue: ${action}`);
  if (!args || typeof args !== "object" || Array.isArray(args)) invalid("args: objet requis.");
  const allowed = new Set(ALLOWED_ARGS[action]);
  for (const [k, v] of Object.entries(args)) {
    const key = fold(k).replace(/[^a-z]/g, "");
    if (PRIVATE_KEYS.test(key) && v) blocked("Onglet privé : jamais visible ni piloté par l'IA.");
    if (BYPASS_KEYS.test(key)) blocked("Drapeau de contournement d'approbation refusé : les blocages durs ne se négocient pas.");
    if (!allowed.has(k)) invalid(`argument inconnu pour ${action}: ${k}`);
  }
  const str = (name, max, required = false) => {
    const v = args[name];
    if (v === undefined || v === null) { if (required) invalid(`${name} requis.`); return null; }
    if (typeof v !== "string" || v.length > max) invalid(`${name}: chaîne ≤ ${max} requise.`);
    return v;
  };
  const tabId = str("tabId", 100, ["tab.read", "tab.screenshot", "tab.navigate", "tab.close", "page.search", "page.click", "page.type", "page.scroll"].includes(action));
  if (tabId && /private|incognito|anonymous/i.test(tabId)) blocked("Onglet privé : jamais visible ni piloté par l'IA.");
  str("id", 100, action === "bookmarks.remove");
  str("engine", 60);
  str("title", 200);
  if (args.title) assertNoSecretText(args.title, "Titre");
  if (args.limit !== undefined && args.limit !== null
      && (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 200)) invalid("limit: entier 1..200.");
  if (args.maxElements !== undefined && args.maxElements !== null
      && (!Number.isInteger(args.maxElements) || args.maxElements < 1 || args.maxElements > 200)) invalid("maxElements: entier 1..200.");
  if (args.amount !== undefined && args.amount !== null
      && (!Number.isInteger(args.amount) || args.amount < 0 || args.amount > 10000)) invalid("amount: entier 0..10000.");
  if (args.direction !== undefined && args.direction !== null
      && !["down", "up", "top", "bottom"].includes(args.direction)) invalid("direction: down|up|top|bottom.");

  const url = str("url", 2048, ["tab.navigate", "bookmarks.add"].includes(action));
  if (url) assertUrlSafe(url);

  const selector = str("selector", 500, ["page.click", "page.type"].includes(action));
  const label = str("label", 200);
  const target = fold(`${selector ?? ""} ${label ?? ""}`).replace(/[-_]+/g, " ");
  if ((selector || label) && SENSITIVE_TARGET.test(target)) {
    blocked("Cible sensible (mot de passe/paiement/cookies/captcha/login) : toujours l'utilisateur.");
  }

  if (action === "page.type") {
    const fieldType = fold(args.fieldType ?? "");
    if (!ALLOWED_FIELD_TYPES.has(fieldType)) {
      blocked("Saisie refusée : type de champ vérifié requis (text/search/email/url/tel/number/textarea/date…) — mot de passe/OTP/paiement/inconnu = utilisateur.");
    }
    const text = str("text", 10000, true);
    if (args.submit !== undefined && args.submit !== null && typeof args.submit !== "boolean") invalid("submit: booléen requis.");
    assertNoSecretText(text, "Texte tapé");
    if (/^\d{4,8}$/.test(text.trim())) blocked("Texte ressemblant à un code OTP/PIN refusé.");
    if (EMAIL_RE.test(text) && fieldType !== "email") blocked("Adresse e-mail hors champ e-mail : exfiltration refusée.");
  }
  const query = str("query", 500, ["page.search", "search.web"].includes(action));
  if (query) {
    assertNoSecretText(query, "Requête");
    if (EMAIL_RE.test(query)) blocked("Adresse e-mail dans la requête : exfiltration refusée.");
    if (/https?:\/\//i.test(query)) {
      for (const m of query.matchAll(/https?:\/\/[^\s]+/gi)) assertUrlSafe(m[0]);
    }
  }
  return true;
}

/** Hash d'approbation lié à l'action EXACTE (action + args canoniques). */
export function approvalHash(action, args = {}) {
  const canonical = JSON.stringify([action, Object.keys(args).sort().map((k) => [k, args[k] ?? null])]);
  return hash(canonical);
}
/** Résumé expurgé pour la carte d'approbation : jamais le texte tapé brut. */
export function approvalSummary(action, args = {}) {
  const out = { action, approval_scope: "exact-action" };
  if (typeof args.url === "string") out.destination = redactUrlLight(args.url);
  if (typeof args.selector === "string") out.selector = args.selector.slice(0, 200);
  if (typeof args.label === "string") out.label = args.label.slice(0, 200);
  if (typeof args.text === "string") { out.text_length = args.text.length; out.text_hash = hash(args.text).slice(0, 16); }
  if (typeof args.query === "string") { out.query_length = args.query.length; out.query_hash = hash(args.query).slice(0, 16); }
  if (typeof args.tabId === "string") out.tab_id = args.tabId;
  return out;
}

export function createSearchDeviceService({ store, now = () => Date.now(), baseUrl = null, signingSecret = null } = {}) {
  const liveViewTokens = createLiveViewTokens({ store, now });
  if (!store) throw new Error("search-device: store requis");
  const nowIso = () => new Date(now()).toISOString();
  const pairKey = (code) => `search-pair:${hash(normalizeCode(code))}`;
  const deviceKey = (id) => `search-device:${id}`;
  const revokedKey = (id) => `search-revoked:${id}`;
  const indexKey = (subject) => `search-devices:${hash(subject)}`;
  const queueKey = (id) => `search-queue:${id}`;
  const commandKey = (id) => `search-command:${id}`;
  const journalKey = (id) => `search-journal:${id}`;
  const sessionKey = (id) => `search-session:${id}`;
  const pairingStatusKey = (id) => `search-pairing-status:${id}`;
  // Code sans biais modulo : rejection sampling (256 % 31 != 0).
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
  function signQr(payload) {
    if (!signingSecret) return null;
    const canonical = JSON.stringify([payload.protocol, payload.v, payload.pairing_id, payload.claim_url, payload.code, payload.exp, payload.account ?? null]);
    return createHmac("sha256", signingSecret).update(canonical).digest("base64url");
  }
  function verifyQr(qrPayload, pending) {
    let q;
    try { q = typeof qrPayload === "string" ? JSON.parse(qrPayload) : qrPayload; } catch { return false; }
    if (!q || typeof q !== "object") return false;
    if (q.protocol !== "quantum-search-pairing/1" || q.v !== 2) return false;
    if (q.pairing_id !== pending.pairingId) return false;
    if (!Number.isFinite(q.exp) || q.exp <= now() || q.exp !== pending.expiresAt) return false;
    if (typeof q.claim_url !== "string" || !q.claim_url.endsWith("/search/pair/claim")) return false;
    if (normalizeCode(q.code) !== pending.codeNormalized) return false;
    if (!signingSecret || typeof q.sig !== "string") return false;
    const expected = signQr(q);
    const a = Buffer.from(q.sig); const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  const isRevoked = async (id) => Boolean(await store.get(revokedKey(id)));
  async function getMany(keys) {
    if (typeof store.getMany === "function") return store.getMany(keys);
    return Promise.all(keys.map((key) => store.get(key)));
  }
  // Fenêtre active (mémoire, par instance) : ouverte par un dispatch,
  // une livraison ou un résultat ; le filet passe à 1,5 s pendant 2 min.
  // Cross-instance, la livraison via filet l'ouvre sur l'instance du poll.
  const markActive = (deviceId) => {
    registryFor(store).activeUntil.set(deviceId, now() + ACTIVE_WINDOW_MS);
  };
  const activeUntilFor = (deviceId) => registryFor(store).activeUntil.get(deviceId) ?? 0;
  // Compteur d'heures de dispatch : 24 cases (heure Europe/Brussels),
  // incrémenté uniquement sur une vraie commande, pour mesurer les
  // heures d'arrivée réelles et recaler les tranches sur des données.
  // Coût : 1 lecture + 1 écriture par dispatch, jamais à vide. Course
  // concurrente possible entre instances : statistique, pas un compteur
  // de facturation — une incrémentation perdue de temps en temps est OK.
  const dispatchHoursKey = "search-dispatch-hours";
  async function recordDispatchHour() {
    const hour = Math.floor(brusselsMinutesOfDay(now()) / 60);
    const current = (await store.get(dispatchHoursKey)) ?? {};
    const counts = Array.isArray(current.counts) && current.counts.length === 24
      ? current.counts : Array(24).fill(0);
    counts[hour] = (Number(counts[hour]) || 0) + 1;
    await store.set(dispatchHoursKey,
      { counts, timezone: "Europe/Brussels", updatedAt: nowIso() }, DEVICE_TTL_SEC);
  }
  async function freshDevice(id) {
    if (!id) return null;
    const [revoked, d] = await getMany([revokedKey(id), deviceKey(id)]);
    if (revoked || !d || d.revoked) return null;
    const expiresAt = d.expiresAt ?? (Date.parse(d.pairedAt) + DEVICE_TTL_SEC * 1000);
    if (!Number.isFinite(expiresAt) || expiresAt <= now()) return null; // expiration absolue, fail-closed
    return d;
  }
  async function listDevices(subject) {
    const ids = (await store.get(indexKey(subject))) ?? [];
    // En parallèle : 3 appareils ne coûtent plus 6 allers-retours séquentiels.
    const found = await Promise.all(ids.map((id) => freshDevice(id)));
    return found.filter((d) => d && d.subject === subject).map(publicDevice);
  }
  function publicDevice(d) {
    return {
      device_id: d.deviceId, name: d.name, app_version: d.appVersion,
      capabilities: d.capabilities, paired_at: d.pairedAt, last_seen_at: d.lastSeenAt,
      online: now() - Date.parse(d.lastSeenAt) < 90_000,
    };
  }
  // Routage par défaut : JAMAIS le premier lié (ancien appareil hors ligne).
  // Appareil en ligne d'abord, puis heartbeat le plus récent. Un device_id
  // explicite reste respecté tel quel.
  function preferredDevices(devices) {
    return [...devices].sort((a, b) =>
      Number(b.online) - Number(a.online)
      || Date.parse(b.last_seen_at || 0) - Date.parse(a.last_seen_at || 0)
      || Date.parse(b.paired_at || 0) - Date.parse(a.paired_at || 0));
  }
  /**
   * Résolution d'appareil en distinguant « aucun appareil lié » de
   * « device_id explicite inconnu pour ce compte » (`device_unknown`,
   * sans oracle : un id d'un autre compte rend la même réponse).
   * L'ancien `pickDevice` confondait les deux en `device_not_linked`,
   * ce qui envoyait re-appairer alors qu'un appareil était lié.
   */
  async function resolveDevice(subject, deviceId) {
    const devices = await listDevices(subject);
    if (deviceId) {
      const device = devices.find((d) => d.device_id === deviceId) ?? null;
      return { device, devices, unknown: !device };
    }
    return { device: devices.length ? preferredDevices(devices)[0] : null,
      devices, unknown: false };
  }
  function deviceUnknown(deviceId, linkedCount) {
    return { status: "device_unknown", device_id: deviceId ?? null,
      device_linked: linkedCount > 0,
      next_action: linkedCount > 0 ? "use_linked_device_id" : "pair_device",
      note: linkedCount > 0
        ? "device_id inconnu pour ce compte Quantum : rien exécuté. Utilise un device_id de search.device_status, ou omets device_id pour viser l'appareil actif."
        : "device_id inconnu et aucun appareil lié à ce compte : appelle search.pairing_start et fais scanner/taper le code dans Quantum Search." };
  }
  /**
   * Session détaillée : l'état reste fail-closed (`stopped` si la clé est
   * absente/expirée/invalide, jamais `running`), mais `missing` distingue
   * « jamais écrite/perdue » d'un arrêt explicite, et `origin` dit qui
   * peut reprendre (kill-switch `device` = seule l'app ; `mcp`/absent =
   * un `search.session_control start` suffit). Sans cela, le message
   * affirmait « arrêtée sur l'appareil » sans preuve (audit 05).
   */
  async function sessionInfo(deviceId) {
    const s = await store.get(sessionKey(deviceId));
    const valid = s && ["running", "paused", "stopped"].includes(s.state);
    if (!valid) return { state: "stopped", origin: null, updated_at: null, missing: true };
    return { state: s.state,
      origin: ["device", "mcp"].includes(s.origin) ? s.origin : null,
      updated_at: typeof s.updatedAt === "string" ? s.updatedAt : null,
      missing: false };
  }
  function sessionReason(info) {
    if (info.missing) return "session_missing_fail_closed";
    if (info.state === "running") return null;
    return info.origin === "device"
      ? `session_${info.state}_on_device` : `session_${info.state}`;
  }
  function nextActionFor(info, device) {
    if (!device) return "pair_device";
    if (info.state !== "running" && !info.missing && info.origin === "device")
      return "open_app_and_resume";
    if (info.state !== "running") return "mcp_start_possible";
    return device.online ? "none" : "open_app";
  }
  function sessionNote(info) {
    if (info.missing)
      return "Aucune session enregistrée (clé absente/expirée, fail-closed = arrêtée) : ce n'est pas un arrêt posé sur l'appareil, relance avec search.session_control start.";
    if (info.state === "paused")
      return info.origin === "device"
        ? "Navigation IA en pause sur l'appareil (kill-switch) : seule l'app Quantum Search peut reprendre."
        : "Navigation IA en pause : reprends avec search.session_control resume ou le bouton dans l'app.";
    if (info.state === "stopped")
      return info.origin === "device"
        ? "Navigation IA arrêtée sur l'appareil (kill-switch) : seule l'app Quantum Search peut reprendre."
        : "Navigation IA arrêtée : relance explicitement avec search.session_control start.";
    return null;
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

  return {
    protocol: SEARCH_RELAY_PROTOCOL,

    async pairingStart(subject, { accountLabel = null } = {}) {
      const chars = randomCodeChars(8);
      const code = `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
      const pairingId = `pair_${randomBytes(9).toString("base64url")}`;
      const expiresAt = now() + PAIRING_TTL_SEC * 1000;
      await store.set(pairKey(code), { subject, pairingId, codeNormalized: normalizeCode(code), expiresAt, attempts: 0 }, PAIRING_TTL_SEC);
      await store.set(pairingStatusKey(pairingId), { subject, status: "pending", expiresAt, deviceId: null }, PAIRING_TTL_SEC + 3600);
      const claimUrl = baseUrl ? `${baseUrl.replace(/\/$/, "")}/search/pair/claim` : "/search/pair/claim";
      const qr = { protocol: "quantum-search-pairing/1", v: 2, pairing_id: pairingId, claim_url: claimUrl, code: normalizeCode(code), account: accountLabel ?? `compte Quantum ${hash(subject).slice(0, 8)}`, exp: expiresAt };
      qr.sig = signQr(qr);
      return {
        protocol: SEARCH_RELAY_PROTOCOL, code, pairing_id: pairingId, expires_in_sec: PAIRING_TTL_SEC,
        claim_url: claimUrl, qr_signed: Boolean(qr.sig),
        qr_payload: JSON.stringify(qr),
        instructions: "Dans Quantum Search : Réglages > IA / MCP > Lier cet appareil, scanne le QR ou tape le code, puis confirme le compte affiché. Code à usage unique, expire dans 10 minutes. Suis l'état avec search.pairing_status.",
      };
    },

    /** État d'un appairage pour l'initiateur (pending/claimed/expired/unknown). */
    async pairingStatus(subject, pairingId) {
      const rec = pairingId ? await store.get(pairingStatusKey(pairingId)) : null;
      if (!rec || rec.subject !== subject) return { status: "unknown", pairing_id: pairingId ?? null };
      const status = rec.status === "pending" && rec.expiresAt <= now() ? "expired" : rec.status;
      return { status, pairing_id: pairingId, device_id: rec.deviceId ?? null,
        expires_at: new Date(rec.expiresAt).toISOString(),
        note: status === "claimed" ? "Appareil lié : vérifie avec search.device_status."
          : status === "pending" ? "En attente du scan/saisie du code dans Quantum Search."
          : "Code expiré : relance search.pairing_start." };
    },

    /** Réclamation par l'app (endpoint public, code = preuve). Usage unique. */
    async pairingClaim(code, { deviceName, appVersion, capabilities, qrPayload = null } = {}) {
      const pending = await store.get(pairKey(code));
      if (!pending) throw new SearchDeviceError("pairing-unknown-code", "Code inconnu, expiré ou déjà utilisé.");
      if (pending.expiresAt <= now()) throw new SearchDeviceError("pairing-expired", "Code expiré : génère un nouveau code.");
      // QR présenté = signature HMAC exigée (intégrité compte/exp) ; code
      // manuel seul reste la preuve (usage unique, TTL court, rate-limité).
      // Vérification AVANT consommation : un QR altéré ne brûle pas le code.
      if (qrPayload != null && !verifyQr(qrPayload, pending)) {
        throw new SearchDeviceError("pairing-qr-invalid", "QR invalide, altéré ou expiré : régénère un code.");
      }
      const consumed = await store.consume(pairKey(code));
      if (!consumed || consumed.pairingId !== pending.pairingId) {
        throw new SearchDeviceError("pairing-unknown-code", "Code inconnu, expiré ou déjà utilisé.");
      }
      const deviceId = `dev_${randomBytes(9).toString("base64url")}`;
      const deviceToken = randomBytes(32).toString("base64url");
      const device = {
        deviceId, subject: pending.subject, tokenHash: hash(deviceToken),
        name: bounded(String(deviceName ?? "Quantum Search"), 80),
        appVersion: appVersion ? bounded(String(appVersion), 40) : null,
        capabilities: Array.isArray(capabilities) ? capabilities.filter((c) => typeof c === "string").slice(0, 64) : [],
        pairedAt: nowIso(), lastSeenAt: nowIso(), revoked: false,
        expiresAt: now() + DEVICE_TTL_SEC * 1000,
      };
      await store.set(deviceKey(deviceId), device, DEVICE_TTL_SEC);
      const ids = (await store.get(indexKey(pending.subject))) ?? [];
      const next = [...new Set([...ids, deviceId])];
      // Au-delà du plafond, les plus anciens sont RÉVOQUÉS (tombstone), pas
      // simplement éjectés de l'index en restant authentifiables (S1 #16).
      for (const evicted of next.slice(0, Math.max(0, next.length - MAX_DEVICES_PER_ACCOUNT))) {
        await tombstone(evicted);
        const old = await store.get(deviceKey(evicted));
        if (old) { old.revoked = true; await store.set(deviceKey(evicted), old, DEVICE_TTL_SEC); }
        await store.delete(queueKey(evicted));
      }
      await store.set(indexKey(pending.subject), next.slice(-MAX_DEVICES_PER_ACCOUNT), DEVICE_TTL_SEC);
      // Session "running" uniquement après confirmation sur l'appareil
      // (le claim) ; si cette écriture échoue, sessionState = stopped.
      await store.set(sessionKey(deviceId), { state: "running", origin: "device", updatedAt: nowIso() }, DEVICE_TTL_SEC);
      if (pending.pairingId) {
        await store.set(pairingStatusKey(pending.pairingId),
          { subject: pending.subject, status: "claimed", expiresAt: pending.expiresAt, deviceId }, 3600);
      }
      return { device_id: deviceId, device_token: deviceToken, protocol: SEARCH_RELAY_PROTOCOL,
        note: "Jeton d'appareil à stocker dans le coffre de l'app (jamais affiché, jamais journalisé). Révocable à tout moment, expire au plus tard dans 90 jours." };
    },

    async authenticateDevice(deviceId, token) {
      if (!deviceId || !token) return null;
      const d = await freshDevice(deviceId);
      if (!d) return null;
      const a = Buffer.from(d.tokenHash, "hex"); const b = Buffer.from(hash(token), "hex");
      if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
      // Écriture lastSeenAt throttlée : seulement si elle date de plus de
      // LAST_SEEN_WRITE_MS. Sans écriture, rien à ressusciter : le
      // tombstone a déjà été lu par freshDevice, et les opérations qui
      // suivent (claim, résultat, heartbeat) le relisent dans leur MGET.
      const seenAge = now() - Date.parse(d.lastSeenAt);
      if (!Number.isFinite(seenAge) || seenAge >= LAST_SEEN_WRITE_MS) {
        d.lastSeenAt = nowIso();
        await store.set(deviceKey(deviceId), d, DEVICE_TTL_SEC);
        // Re-vérification après écriture : une révocation concurrente a
        // posé le tombstone ; cette auth ne doit ni réussir ni
        // ressusciter l'accès.
        if (await isRevoked(deviceId)) return null;
      }
      return d;
    },

    async deviceStatus(subject) {
      const sorted = preferredDevices(await listDevices(subject));
      // Session de CHAQUE appareil (pas seulement l'actif) : avec
      // plusieurs appareils liés, l'arrêt de l'un ne doit pas être
      // invisible ni confondu avec celui de l'actif.
      const devices = await Promise.all(sorted.map(async (d) => ({
        ...d, session: await sessionInfo(d.device_id),
      })));
      const first = devices[0] ?? null;
      const info = first ? first.session : null;
      const onlineCount = devices.filter((d) => d.online).length;
      const nextAction = first ? nextActionFor(info, first) : "pair_device";
      return {
        device_linked: devices.length > 0, devices,
        online_count: onlineCount,
        active_device_id: first ? first.device_id : null,
        session: info,
        next_action: nextAction,
        protocol: SEARCH_RELAY_PROTOCOL,
        note: !devices.length
          ? "Aucun appareil lié : appelle search.pairing_start puis fais scanner/taper le code dans Quantum Search (Réglages > IA / MCP > Lier cet appareil)."
          : info.state !== "running" ? sessionNote(info)
          : onlineCount === 0
            ? "Appareil lié mais hors ligne (dernier contact > 90 s) : ouvre Quantum Search sur l'appareil pour piloter en direct ; sans device_id explicite, le repli cloud public peut s'appliquer selon l'outil."
            : "Appareil lié et en ligne : les outils search.* pilotent Quantum Search avec approbation par action exacte sur l'appareil et vue live.",
      };
    },

    async revokeDevice(subject, deviceId) {
      const d = await store.get(deviceKey(deviceId));
      if (!d || d.subject !== subject) {
        // Typé `device_unknown` (sans oracle : id d'un autre compte =
        // même réponse), rien révoqué.
        const linked = (await listDevices(subject)).length;
        return { revoked: false, ...deviceUnknown(deviceId, linked) };
      }
      await tombstone(deviceId); // atomique, avant toute mutation
      d.revoked = true;
      await store.set(deviceKey(deviceId), d, DEVICE_TTL_SEC);
      await store.set(sessionKey(deviceId), { state: "stopped", origin: "mcp", updatedAt: nowIso() }, DEVICE_TTL_SEC);
      await store.delete(queueKey(deviceId));
      await liveViewTokens.revokeAllForDevice(deviceId);
      // Réveille un long-poll en attente sur cette instance : il relit le
      // tombstone et rend "stopped" tout de suite au lieu d'attendre le
      // contrôle de sécurité.
      notifyWaiters(store, `device:${deviceId}`);
      return { revoked: true, device_id: deviceId };
    },

    async sessionControl(subject, control, deviceId = null, { origin = "mcp" } = {}) {
      if (!["pause", "resume", "stop", "start"].includes(control)) {
        throw new SearchDeviceError("VALIDATION_ERROR", "control: pause|resume|stop|start");
      }
      const { device, devices, unknown } = await resolveDevice(subject, deviceId);
      if (unknown) return deviceUnknown(deviceId, devices.length);
      if (!device) return notLinked();
      const state = control === "pause" ? "paused" : control === "stop" ? "stopped" : "running";
      // Kill-switch collant : pause/stop posés SUR L'APPAREIL ne peuvent pas
      // être levés par l'IA via MCP ; seul l'appareil reprend. Une session
      // absente n'est PAS un kill-switch : `start` MCP la recrée.
      const current = await sessionInfo(device.device_id);
      if (origin === "mcp" && state === "running" && !current.missing
          && current.origin === "device" && ["paused", "stopped"].includes(current.state)) {
        return { device_id: device.device_id, session_state: current.state, status: "blocked",
          session: current, reason: sessionReason(current),
          next_action: "open_app_and_resume",
          note: "Pause/arrêt posé sur l'appareil : seule l'app Quantum Search peut reprendre (kill-switch utilisateur)." };
      }
      const updatedAt = nowIso();
      await store.set(sessionKey(device.device_id), { state, origin, updatedAt }, DEVICE_TTL_SEC);
      notifyWaiters(store, `device:${device.device_id}`);
      if (state === "stopped") { await store.delete(queueKey(device.device_id)); await liveViewTokens.revokeAllForDevice(device.device_id); }
      await this.appendJournal(device.device_id, [{ type: "session", state, narration: `Session ${state} (MCP)` }]);
      const info = { state, origin, updated_at: updatedAt, missing: false };
      return { device_id: device.device_id, session_state: state, session: info,
        next_action: nextActionFor(info, device) };
    },

    /** Fail-closed : absente/expirée/invalide => "stopped", jamais "running". */
    async sessionState(deviceId) {
      return (await sessionInfo(deviceId)).state;
    },

    /** Crée une commande et attend le résultat (borné) ou rend pending. */
    async dispatch(subject, action, args = {}, { deviceId = null, waitMs = 20_000, clientApproval = null } = {}) {
      if (!(action in DEVICE_ACTIONS)) throw new SearchDeviceError("VALIDATION_ERROR", `action inconnue: ${action}`);
      assertCommandArgsSafe(action, args);
      const { device, devices, unknown } = await resolveDevice(subject, deviceId);
      if (unknown) return { ...deviceUnknown(deviceId, devices.length), action };
      if (!device) return notLinked(action);
      const info = await sessionInfo(device.device_id);
      if (info.state !== "running") {
        return { status: info.state, device_id: device.device_id, action,
          session: info, reason: sessionReason(info),
          next_action: nextActionFor(info, device), note: sessionNote(info) };
      }
      // Garde capacité AVANT mise en file : un appareil qui a annoncé un
      // ensemble de capacités ne contenant pas cette action (vieille
      // build) ne doit pas recevoir une commande inconnue redélivrée
      // jusqu'à 40 fois. Capacités vides/absentes = inconnues (anciennes
      // builds qui n'annoncent rien) : dispatch comme avant, l'app
      // refuse proprement si elle ne sait pas faire.
      const announced = Array.isArray(device.capabilities) ? device.capabilities : [];
      if (announced.length > 0
          && !announced.some((c) => normalizeCapability(c) === action)) {
        return { status: "capability_unavailable", device_id: device.device_id, action,
          capabilities: announced, capabilities_count: announced.length,
          app_version: device.app_version ?? null, online: device.online,
          next_action: "update_app",
          note: `L'appareil lié n'annonce pas la capacité ${action} (build trop ancienne ou module absent) : rien mis en file. Mets Quantum Search à jour sur l'appareil, puis réessaie.` };
      }
      const commandId = `cmd_${randomBytes(9).toString("base64url")}`;
      const command = {
        commandId, deviceId: device.device_id, subject, action, args,
        requiresApproval: false, // permission dans l'app IA, jamais carte Quantum
        approvalSource: clientApproval?.source ?? "mcp_client_tool_permission",
        approvalDecision: clientApproval?.decision ?? null,
        approvalHash: hash(JSON.stringify([commandId, device.device_id, action, Object.keys(args).sort().map((k) => [k, args[k] ?? null])])),
        approvalSummary: approvalSummary(action, args),
        status: "pending", createdAt: nowIso(), result: null,
      };
      const [, queue] = await Promise.all([
        store.set(commandKey(commandId), command, COMMAND_TTL_SEC),
        store.get(queueKey(device.device_id)),
      ]);
      await Promise.all([
        store.set(queueKey(device.device_id), [...(queue ?? []), commandId].slice(-50), COMMAND_TTL_SEC),
        this.appendJournal(device.device_id, [{ type: "dispatch", action, narration: `Commande IA: ${action}${command.requiresApproval ? " (approbation appareil requise)" : " (lecture, journalisée)"}` }]),
      ]);
      markActive(device.device_id);
      await recordDispatchHour().catch(() => {});
      // Réveille immédiatement le long-poll de l'appareil (même instance) ;
      // cross-instance, son filet horaire (5 s en abondance, 10 s la nuit,
      // 1,5 s en fenêtre active) ou son poll suivant prend le relais.
      notifyWaiters(store, `device:${device.device_id}`);
      const deadline = now() + Math.max(0, Math.min(waitMs, 25_000));
      while (now() < deadline) {
        const current = await store.get(commandKey(commandId));
        if (current && current.status !== "pending") return commandView(current);
        // Dort jusqu'à l'événement résultat (même instance) ; le timeout
        // n'est qu'un filet cross-instance, et seulement pendant cet
        // appel déjà demandé par l'utilisateur.
        await waitForSignal(store, `command:${commandId}`,
          Math.min(RESULT_SAFETY_CHECK_MS, Math.max(1, deadline - now())));
      }
      const final = await store.get(commandKey(commandId));
      if (final && final.status !== "pending") return commandView(final);
      return { status: "pending", command_id: commandId, device_id: device.device_id, action,
        requires_approval: command.requiresApproval, approval_hash: command.approvalHash,
        note: device.online ? "Commande envoyée à l'appareil (approbation de l'action exacte sur l'appareil si requise) : suis avec search.command_status et search.live_events."
          : "Appareil hors ligne : commande en file, elle partira à la reconnexion. Suis avec search.command_status." };
    },

    async commandStatus(subject, commandId) {
      const command = await store.get(commandKey(commandId));
      if (!command || command.subject !== subject) return { status: "unknown", command_id: commandId };
      return commandView(command);
    },

    /** Réclame au plus une commande (contrat historique, sans attente).
     * `prefetched` = [revoked, fresh, session, queue] déjà lus par
     * pollAuthenticated dans son unique MGET d'arrivée. */
    async claimOnce(device, prefetched = null) {
      const id = device.device_id ?? device.deviceId;
      const [revoked, fresh, session, queueRaw] = prefetched ?? await getMany([
        revokedKey(id), deviceKey(id), sessionKey(id), queueKey(id),
      ]);
      if (revoked || !fresh || fresh.revoked) return { session_state: "stopped", command: null, revoked: true };
      const state = ["running", "paused", "stopped"].includes(session?.state) ? session.state : "stopped";
      if (state !== "running") return { session_state: state, command: null };
      const queue = queueRaw ?? [];
      const kept = [];
      let delivered = null;
      for (const commandId of queue) {
        if (delivered) { kept.push(commandId); continue; }
        const command = await store.get(commandKey(commandId));
        if (!command || command.status !== "pending" || command.deviceId !== id) continue;
        if (command.deliveredAt && now() - Date.parse(command.deliveredAt) < CLAIM_LEASE_MS) {
          kept.push(commandId, ...queue.slice(queue.indexOf(commandId) + 1));
          break;
        }
        if ((command.deliveries ?? 0) >= MAX_DELIVERIES) {
          command.status = "failed";
          command.result = { error: "Appareil sans réponse après redélivrances répétées : commande abandonnée honnêtement." };
          command.finishedAt = nowIso();
          await store.set(commandKey(commandId), command, COMMAND_TTL_SEC);
          notifyWaiters(store, `command:${commandId}`);
          await this.appendJournal(id, [{ type: "blocked", action: command.action, narration: "Commande abandonnée : appareil sans réponse." }]);
          continue;
        }
        try {
          assertCommandArgsSafe(command.action, command.args ?? {});
          const expectedHash = hash(JSON.stringify([command.commandId, id, command.action, Object.keys(command.args ?? {}).sort().map((k) => [k, (command.args ?? {})[k] ?? null])]));
          if (command.approvalHash && command.approvalHash !== expectedHash) {
            throw new SearchDeviceError("POLICY_BLOCKED", "Hash d'approbation incohérent.");
          }
          command.requiresApproval = false;
          command.approvalSummary = approvalSummary(command.action, command.args ?? {});
          if (now() - Date.parse(command.createdAt) > COMMAND_TTL_SEC * 1000) {
            command.status = "failed";
            command.result = { error: "Commande expirée avant exécution (1 h)." };
            command.finishedAt = nowIso();
            await store.set(commandKey(commandId), command, COMMAND_TTL_SEC);
            notifyWaiters(store, `command:${commandId}`);
            continue;
          }
        } catch {
          command.status = "failed";
          command.result = { error: "Commande bloquée par la politique de sécurité à la délivrance." };
          command.finishedAt = nowIso();
          await store.set(commandKey(commandId), command, COMMAND_TTL_SEC);
          notifyWaiters(store, `command:${commandId}`);
          continue;
        }
        command.deliveredAt = nowIso();
        command.deliveries = (command.deliveries ?? 0) + 1;
        kept.push(commandId);
        delivered = command;
        const writes = [
          store.set(commandKey(commandId), command, COMMAND_TTL_SEC),
          this.appendJournal(id, [{ type: "delivered", action: command.action,
            narration: `Commande réclamée par l'appareil (${command.action}, livraison ${command.deliveries})` }]),
        ];
        // File inchangée dans le cas normal : ne pas la réécrire.
        if (kept.length !== queue.length || kept.some((x, i) => x !== queue[i])) {
          writes.push(store.set(queueKey(id), kept.slice(-50), COMMAND_TTL_SEC));
        }
        await Promise.all(writes);
      }
      if (!delivered) {
        if (kept.length !== queue.length || kept.some((x, i) => x !== queue[i])) {
          await store.set(queueKey(id), kept.slice(-50), COMMAND_TTL_SEC);
        }
        return { session_state: state, command: null };
      }
      return { session_state: state, command: {
        command_id: delivered.commandId, action: delivered.action, args: delivered.args,
        requires_approval: false,
        approval_source: delivered.approvalSource ?? "mcp_client_tool_permission",
        approval_hash: delivered.approvalHash,
        approval_summary: delivered.approvalSummary ?? approvalSummary(delivered.action, delivered.args ?? {}),
        deliveries: delivered.deliveries,
        created_at: delivered.createdAt } };
    },

    /**
     * Long-poll événementiel hybride : l'app garde UNE requête ouverte
     * (20 s max). Redis n'est lu qu'à l'arrivée, à un réveil événement
     * (dispatch / session / révocation sur cette instance — simple
     * « ding », état complet relu), et au filet horaire cross-instance
     * (voir pollSafetyPlan : 5 s 13h–23h, 10 s 23h–3h30, aucun filet
     * 3h30–13h avec retry_after_ms 40 s, 1,5 s en fenêtre active).
     * Un seul poll actif par appareil et par instance : un nouveau poll
     * remplace l'ancien, qui rend "superseded" avec un backoff, pour
     * éviter double livraison et boucles de reconnexion.
     */
    async poll(device, { waitMs = 0, capabilities = null, appVersion = null, prefetched = null } = {}) {
      const id = device.device_id ?? device.deviceId;
      let capabilitiesWarning = null;
      if (Array.isArray(capabilities) || appVersion) {
        // `device` est l'enregistrement frais lu à l'authentification
        // (ou dans le MGET unique de pollAuthenticated) : pas de
        // relecture Redis juste pour comparer les capacités.
        const fresh = device;
        let changed = false;
        if (Array.isArray(capabilities)) {
          const next = capabilities.filter((c) => typeof c === "string").slice(0, 64);
          // Un tableau vide n'écrase pas des capacités connues : sinon
          // la garde capacité du dispatch retombe en « inconnues » et
          // une vieille build reçoit des commandes qu'elle ne sait pas
          // exécuter.
          if (next.length === 0 && (fresh.capabilities ?? []).length > 0) {
            capabilitiesWarning = "empty_ignored";
          } else if (JSON.stringify(next) !== JSON.stringify(fresh.capabilities ?? [])) {
            fresh.capabilities = next; changed = true;
          }
        }
        if (appVersion && fresh.appVersion !== bounded(String(appVersion), 40)) {
          fresh.appVersion = bounded(String(appVersion), 40); changed = true;
        }
        if (changed) await store.set(deviceKey(id), fresh, DEVICE_TTL_SEC);
      }
      const meta = capabilitiesWarning
        ? { capabilities_warning: capabilitiesWarning } : {};
      const wait = Math.max(0, Math.min(Number(waitMs) || 0, LONG_POLL_MAX_MS));
      const registry = registryFor(store);
      // Un seul poll actif par appareil (cette instance) : le nouveau
      // remplace l'ancien. Cross-instance, le lease de claimOnce reste
      // la protection anti double livraison.
      const previous = registry.activePolls.get(id);
      let wakeSuperseded;
      const superseded = new Promise((resolve) => { wakeSuperseded = resolve; });
      const pollToken = { wake: () => wakeSuperseded() };
      registry.activePolls.set(id, pollToken);
      if (previous) previous.wake();
      // Attente enregistrée AVANT la première lecture de la file :
      // aucun réveil ne peut tomber entre la lecture et l'enregistrement.
      let signal = createSignal(store, `device:${id}`);
      try {
        const first = await this.claimOnce(device, prefetched);
        if (first.command) markActive(id);
        if (first.command || first.revoked || first.session_state !== "running" || wait === 0) {
          const plan = pollSafetyPlan(now(), activeUntilFor(id));
          return { ...first, ...meta, transport: wait > 0 ? "long-poll" : "poll",
            poll_mode: "event", safety_band: plan.band,
            retry_after_ms: first.command ? 0 : plan.retryAfterMs };
        }
        const deadline = now() + wait;
        let lastCheckAt = now();
        while (now() < deadline) {
          const plan = pollSafetyPlan(now(), activeUntilFor(id));
          const nextSafetyAt = plan.safetyMs
            ? Math.min(deadline, lastCheckAt + plan.safetyMs) : deadline;
          let timer;
          const outcome = await Promise.race([
            signal.promise.then(() => "event"),
            superseded.then(() => "superseded"),
            new Promise((resolve) => {
              timer = setTimeout(() => resolve("timeout"), Math.max(1, nextSafetyAt - now()));
              if (typeof timer.unref === "function") timer.unref();
            }),
          ]);
          clearTimeout(timer);
          signal.cancel();
          if (outcome === "superseded") {
            return { session_state: "running", command: null, ...meta,
              transport: "long-poll", poll_mode: "event", superseded: true,
              safety_band: plan.band, retry_after_ms: SUPERSEDED_RETRY_AFTER_MS };
          }
          if (outcome === "timeout" && now() >= deadline
              && plan.safetyMs && deadline - lastCheckAt <= plan.safetyMs) {
            // Fin de fenêtre juste après un filet : le contrôle complet
            // de fin d'attente est l'arrivée du poll suivant, immédiate
            // hors pause creuse. Pas de relecture redondante.
            break;
          }
          // Réenregistrer AVANT de relire (course du réveil perdu), puis
          // contrôle complet : tombstone, session, file. Vaut aussi
          // contrôle de fin d'attente en pause creuse, avant les 40 s.
          signal = createSignal(store, `device:${id}`);
          const claimed = await this.claimOnce(device);
          lastCheckAt = now();
          if (claimed.command) {
            markActive(id);
            return { ...claimed, ...meta, transport: "long-poll",
              poll_mode: "event", safety_band: "active", retry_after_ms: 0 };
          }
          if (claimed.revoked || claimed.session_state !== "running") {
            return { ...claimed, ...meta, transport: "long-poll",
              poll_mode: "event", safety_band: plan.band, retry_after_ms: 0 };
          }
          // File vide (ou commande en lease déjà délivrée) : on se
          // rendort jusqu'au prochain événement ou filet.
        }
        const plan = pollSafetyPlan(now(), activeUntilFor(id));
        return { session_state: "running", command: null, ...meta,
          transport: "long-poll", poll_mode: "event",
          safety_band: plan.band, retry_after_ms: plan.retryAfterMs };
      } finally {
        signal.cancel();
        if (registry.activePolls.get(id) === pollToken) registry.activePolls.delete(id);
      }
    },

    /**
     * Entrée poll authentifiée en UN seul MGET : tombstone + appareil +
     * session + file. Avant : rate-limit Redis + auth (MGET+SET+GET) +
     * capacités (MGET) + claim (MGET) à chaque cycle de 20 s, même à
     * vide. Rend null si l'authentification échoue (même contrat que
     * authenticateDevice).
     */
    async pollAuthenticated(deviceId, token, options = {}) {
      if (!deviceId || !token) return null;
      const snapshot = await getMany([
        revokedKey(deviceId), deviceKey(deviceId), sessionKey(deviceId), queueKey(deviceId),
      ]);
      const [revoked, d] = snapshot;
      if (revoked || !d || d.revoked) return null;
      const expiresAt = d.expiresAt ?? (Date.parse(d.pairedAt) + DEVICE_TTL_SEC * 1000);
      if (!Number.isFinite(expiresAt) || expiresAt <= now()) return null;
      const a = Buffer.from(d.tokenHash, "hex"); const b = Buffer.from(hash(token), "hex");
      if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
      const seenAge = now() - Date.parse(d.lastSeenAt);
      if (!Number.isFinite(seenAge) || seenAge >= LAST_SEEN_WRITE_MS) {
        d.lastSeenAt = nowIso();
        await store.set(deviceKey(deviceId), d, DEVICE_TTL_SEC);
        if (await isRevoked(deviceId)) return null;
      }
      return this.poll(d, { ...options, prefetched: snapshot });
    },

    /** L'app rend le résultat + événements live du journal. */
    async reportResult(device, commandId, { ok, data, error, events, approval = null } = {}) {
      const id = device.device_id ?? device.deviceId;
      const [revoked, fresh, command, session, queue] = await getMany([
        revokedKey(id), deviceKey(id), commandKey(commandId), sessionKey(id), queueKey(id),
      ]);
      if (revoked || !fresh || fresh.revoked) throw new SearchDeviceError("device-revoked", "Appareil révoqué ou expiré.");
      if (!command || command.deviceId !== id) throw new SearchDeviceError("unknown-command", "Commande inconnue pour cet appareil.");
      if (command.status !== "pending") return { accepted: false, status: command.status };
      const sess = ["running", "paused", "stopped"].includes(session?.state) ? session.state : "stopped";
      if (sess === "stopped") return { accepted: false, status: "stopped" };
      if (sess === "paused" && ok) return { accepted: false, status: "paused" };
      // Reçu d'approbation serveur : une action mutante réussie exige la
      // preuve que l'appareil a fait approuver CETTE action exacte.
      if (ok && DEVICE_ACTIONS[command.action]?.approval) {
        const receiptOk = approval && ["approved_once", "approved_session", "approved_client"].includes(approval.decision)
          && typeof approval.approval_hash === "string"
          && approval.approval_hash === command.approvalHash;
        if (!receiptOk) {
          command.status = "failed";
          command.result = { error: "Résultat refusé : reçu d'approbation absent ou hash différent (approval_denied)." };
          command.finishedAt = nowIso();
          await Promise.all([
            store.set(commandKey(commandId), command, COMMAND_TTL_SEC),
            this.appendJournal(id, [{ type: "blocked", action: command.action, narration: "Résultat mutante refusé : reçu d'approbation absent/invalide." }]),
          ]);
          notifyWaiters(store, `command:${commandId}`);
          return { accepted: false, status: "failed", error: "approval_receipt_missing" };
        }
      }
      command.status = ok ? "done" : "failed";
      try {
        command.result = ok ? (command.action === "page.snapshot" ? sanitizeSnapshot(data, { maxElements: command.args?.maxElements ?? 200 }) : sanitizeResult(data)) : { error: bounded(scrubSecrets(String(error ?? "échec appareil")), 300) };
      } catch { // snapshot d'URL sensible renvoyé par l'appareil : refusé, jamais exposé
        command.status = "failed";
        command.result = { error: "Résultat bloqué par la politique de sécurité (page sensible)." };
      }
      command.finishedAt = nowIso();
      const writes = [
        store.set(commandKey(commandId), command, COMMAND_TTL_SEC),
        store.set(queueKey(id), (queue ?? []).filter((x) => x !== commandId), COMMAND_TTL_SEC),
      ];
      if (Array.isArray(events) && events.length) writes.push(this.appendJournal(id, events));
      await Promise.all(writes);
      markActive(id); // les commandes arrivent souvent en chaîne
      notifyWaiters(store, `command:${commandId}`);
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
          narration: e.narration ? bounded(scrubSecrets(String(e.narration)), 500) : null,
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
      const { device, devices, unknown } = await resolveDevice(subject, deviceId);
      if (unknown) return deviceUnknown(deviceId, devices.length);
      if (!device) return notLinked();
      const journal = (await store.get(journalKey(device.device_id))) ?? [];
      const events = journal.filter((e) => e.seq > (Number(sinceSeq) || 0)).slice(0, Math.min(300, Math.max(1, limit)));
      return { device_id: device.device_id, session_state: await this.sessionState(device.device_id),
        last_seq: journal.length ? journal[journal.length - 1].seq : 0, events };
    },

    /** Jeton vue live lecture seule (approuvé, TTL 30-900 s, jamais contrôle). */
    async liveViewToken(subject, { deviceId = null, ttlSec = 300, approved = false } = {}) {
      if (approved !== true) throw new SearchDeviceError("APPROVAL_REQUIRED", "Montre la demande de vue live à l'utilisateur et n'appelle qu'après approbation explicite (approved=true).");
      const { device, devices, unknown } = await resolveDevice(subject, deviceId);
      if (unknown) return deviceUnknown(deviceId, devices.length);
      if (!device) return notLinked();
      const info = await sessionInfo(device.device_id);
      if (info.state === "stopped") {
        return { status: "stopped", device_id: device.device_id, session: info,
          reason: sessionReason(info), next_action: nextActionFor(info, device),
          note: `Aucun jeton de vue émis (fail-closed). ${sessionNote(info)}` };
      }
      const issued = await liveViewTokens.issue(subject, device.device_id, { ttlSec });
      return { ...issued, device_id: device.device_id, scope: "search:live:view", control: false,
        events_url: baseUrl ? `${baseUrl.replace(/\/$/, "")}/search/live-view/events` : "/search/live-view/events",
        note: "Vue lecture seule du journal live (Bearer view_token). Aucun contrôle possible avec ce jeton ; révoqué à l'arrêt/révocation de l'appareil." };
    },

    /** Lecture journal via jeton de vue (route GET, aucun contrôle). */
    async liveViewEvents(token, { sinceSeq = 0, limit = 100 } = {}) {
      const rec = await liveViewTokens.verify(token);
      if (!rec) return null;
      if (!(await freshDevice(rec.device_id))) return null;
      if ((await this.sessionState(rec.device_id)) === "stopped") return null;
      const journal = (await store.get(journalKey(rec.device_id))) ?? [];
      const events = journal.filter((e) => e.seq > (Number(sinceSeq) || 0)).slice(0, Math.min(300, Math.max(1, limit)));
      return { device_id: rec.device_id, session_state: await this.sessionState(rec.device_id),
        last_seq: journal.length ? journal[journal.length - 1].seq : 0, events, control: false };
    },

    async heartbeat(device, { capabilities, appVersion } = {}) {
      const id = device.device_id ?? device.deviceId;
      const d = await freshDevice(id);
      if (!d) return null;
      d.lastSeenAt = nowIso();
      let capabilitiesWarning = null;
      if (Array.isArray(capabilities)) {
        const next = capabilities.filter((c) => typeof c === "string").slice(0, 64);
        // Même règle qu'au poll : vide n'écrase pas des capacités connues.
        if (next.length === 0 && (d.capabilities ?? []).length > 0)
          capabilitiesWarning = "empty_ignored";
        else d.capabilities = next;
      }
      if (appVersion) d.appVersion = bounded(String(appVersion), 40);
      await store.set(deviceKey(id), d, DEVICE_TTL_SEC);
      if (await isRevoked(id)) return null;
      // Renouvelle pause/arrêt (jamais "running" : une course ne doit pas
      // ressusciter une pause ; running expiré retombe en stopped), en
      // PRÉSERVANT l'origine : réécrire sans origin effaçait le
      // kill-switch appareil et laissait le MCP reprendre. Session
      // absente : ne rien écrire, elle reste « missing » (fail-closed)
      // au lieu de devenir un arrêt explicite inventé.
      const info = await sessionInfo(id);
      if (!info.missing && info.state !== "running") {
        await store.set(sessionKey(id),
          { state: info.state, origin: info.origin, updatedAt: nowIso() }, DEVICE_TTL_SEC);
      }
      return { ok: true, session_state: info.state, session: info,
        ...(capabilitiesWarning ? { capabilities_warning: capabilitiesWarning } : {}),
        protocol: SEARCH_RELAY_PROTOCOL };
    },
  };

  function notLinked(action = null) {
    return { status: "device_not_linked", device_linked: false, ...(action ? { action } : {}),
      note: "Aucun appareil Quantum Search lié à ce compte. Appelle search.pairing_start et fais scanner/taper le code dans l'app (Réglages > IA / MCP > Lier cet appareil). N'invente jamais de contenu d'onglet." };
  }
  function commandView(c) {
    return { status: c.status, command_id: c.commandId, device_id: c.deviceId, action: c.action,
      requires_approval: c.requiresApproval, approval_hash: c.approvalHash ?? null,
      created_at: c.createdAt,
      ...(c.deliveredAt ? { delivered_at: c.deliveredAt, deliveries: c.deliveries ?? 1 } : { deliveries: 0 }),
      ...(c.finishedAt ? { finished_at: c.finishedAt } : {}),
      ...(c.status !== "pending" ? { result: c.result, untrusted_content: true } : {}) };
  }
}

function clamp01(v) { return Math.min(1, Math.max(0, Number(v) || 0)); }
/** Masque les motifs secrets dans un texte libre (journal, erreurs, résultats). */
function scrubSecrets(s) {
  return String(s)
    .replace(new RegExp(JWT_RE.source, "g"), "[masqué]")
    .replace(new RegExp(SECRET_TEXT_RE.source, "gi"), "[masqué]")
    .replace(/https?:\/\/[^\s]+/gi, (m) => redactUrlLight(m));
}
/**
 * Expurgation d'URL par défaut : identifiants et fragment retirés, TOUTES
 * les valeurs de query masquées sauf paramètres bénins courts.
 */
function redactUrlLight(raw) {
  try {
    const u = new URL(raw);
    u.username = ""; u.password = ""; u.hash = "";
    for (const k of [...u.searchParams.keys()]) {
      const v = u.searchParams.get(k) ?? "";
      if (!BENIGN_PARAM.test(k) || v.length > 64) u.searchParams.set(k, "[redacted]");
    }
    return u.toString().slice(0, 500);
  } catch { return "[url masquée]"; }
}
const PRIVATE_FLAG_KEYS = ["private", "isPrivate", "incognito", "isIncognito", "incognitoMode", "isPrivateMode", "privateBrowsing", "anonymous", "isAnonymous"];
/** Entrée de résultat (onglet/favori/historique) à ne jamais exposer. */
function resultEntryForbidden(entry) {
  if (!entry || typeof entry !== "object") return false;
  if (PRIVATE_FLAG_KEYS.some((k) => entry[k])) return true;
  if (typeof entry.url === "string" && entry.url) {
    try { assertUrlSafe(entry.url); } catch { return true; }
  }
  return false;
}
/** Résultat appareil : borné, URL expurgées, entrées sensibles/privées retirées. */
function sanitizeResult(data, depth = 0) {
  if (typeof data === "string") {
    const s = scrubSecrets(data.slice(0, 50_000));
    return /^https?:\/\//i.test(s.trim()) ? redactUrlLight(s.trim()) : s;
  }
  if (depth > 6) return "[tronqué]";
  if (!data || typeof data !== "object") return data ?? null;
  if (resultEntryForbidden(data)) return { blocked: true, note: "Entrée sensible/privée retirée." };
  if (Array.isArray(data)) {
    return data.filter((v) => !resultEntryForbidden(v)).slice(0, 200)
      .map((v) => sanitizeResult(v, depth + 1));
  }
  const out = {};
  for (const [k, v] of Object.entries(data).slice(0, 100)) {
    if (/password|token|secret|cookie|privatetabshidden|privatecount/i.test(k)) { out[k] = "[masqué]"; continue; }
    out[k] = sanitizeResult(v, depth + 1);
  }
  return out;
}
