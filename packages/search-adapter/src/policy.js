/**
 * Politique de sécurité de l'adaptateur (fonctions pures, testables seules).
 *
 * Blocages durs — aucune approbation ne peut les lever :
 *  - onglets privés / incognito (jamais listés, jamais lus ni pilotés) ;
 *  - champs mot de passe (et codes à usage unique) pour `type`,
 *    soumission d'identifiants pour `click` ;
 *  - contexte paiement : champs carte/IBAN/CVV, boutons « payer »,
 *    pages de checkout (navigation, clic, saisie, capture), numéros de
 *    carte/IBAN dans le texte tapé ;
 *  - URL non http(s), URL avec identifiants embarqués.
 *
 * La détection des champs est insensible aux accents, à la casse et aux
 * séparateurs (« mot de passe », « mot-de-passe », « motDePasse »,
 * « pass-word » sont équivalents) pour survivre aux renommages d'un host
 * ou d'une page future.
 */
import { PolicyBlockedError, ValidationError } from './errors.js';

// Formes compactes (sans séparateur) : la comparaison se fait sur une
// version normalisée des indices, voir hintsOf/containsAny.
const PASSWORD_HINTS = [
  'password', 'passwd', 'pwd', 'motdepasse', 'mdp', 'currentpassword',
  'newpassword', 'onetimecode', 'otp', 'pincode', 'codepin', 'passcode',
  'verificationcode', 'authcode', 'securitycode', 'totp', '2fa',
  'secretanswer', 'seedphrase', 'recoveryphrase',
];

const PAYMENT_HINTS = [
  'ccnumber', 'cccsc', 'ccexp', 'cardnumber', 'creditcard', 'debitcard',
  'cvv', 'cvc', 'iban', 'bic', 'swift', 'numerodecarte', 'numcarte',
  'cryptogramme', 'cardexpiry', 'cardexpiration', 'expirydate', 'expdate',
  'cardholder', 'titulairecarte', 'ccnum', 'paymentcard',
];

const PAYMENT_ACTION_WORDS = [
  'payer', 'payez', 'paiement', 'paynow', 'checkout', 'commander',
  'passerlacommande', 'validerlacommande', 'validermacommande',
  'confirmerlacommande', 'placeorder', 'submitorder', 'buynow', 'acheter',
  'validerlepaiement', 'confirmpayment', 'completepurchase',
  'procederaupaiement', 'finaliserlachat', 'confirmerlachat',
  'reglerlacommande', 'reglerlepaiement', 'reglezmaintenant',
];

// Connexion / soumission d'identifiants : jamais cliquée par l'agent.
const CREDENTIAL_ACTION_WORDS = [
  'seconnecter', 'signin', 'login',
];

// Chemins / hôtes typiques de paiement. Volontairement prudents :
// on bloque la navigation directe vers un tunnel de paiement et toute
// action (clic, saisie, capture) sur une telle page.
const PAYMENT_URL_PATTERNS = [
  /\/(checkout|paiement|payments?|pay|payer|billing|commande|order[-_/]?(confirm|payment|checkout))(\/|$|\?|#)/i,
  /(^|\.)(checkout|pay|payments|billing)\./i,
  /(stripe\.com|paypal\.com|adyen\.com|checkout\.com)/i,
];

const SENSITIVE_PARAM = /(token|secret|passwd|password|api[-_]?key|auth|session|signature|credential|private[-_]?key|jwt)/i;
const SENSITIVE_PARAM_EXACT = /^(code|pwd|key|sig)$/i;

function normalizeText(value) {
  return String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function hintsOf(target) {
  if (target == null) return '';
  const parts = typeof target === 'string'
    ? [target]
    : [
        target.selector, target.label, target.text, target.name, target.id,
        target.fieldType, target.inputType, target.type, target.autocomplete,
        target.placeholder, target.ariaLabel, target.role, target.title,
      ];
  const spaced = normalizeText(parts.filter((p) => typeof p === 'string').join(' '));
  // Version compacte : « mot de passe » contient alors « motdepasse ».
  return { spaced, compact: spaced.replace(/[^a-z0-9]/g, '') };
}

function containsAny(hints, needles) {
  return needles.find((n) => {
    if (n.length <= 3) {
      // Sigles courts (otp, pwd, cvv…) : mot entier seulement,
      // sinon « footprint » ou « hotpot » seraient bloqués.
      return new RegExp(`(^|[^a-z0-9])${n}([^a-z0-9]|$)`).test(hints.spaced);
    }
    return hints.compact.includes(n);
  }) ?? null;
}

function truthyFlag(value) {
  if (value === true) return true;
  if (typeof value === 'string') return /^(true|yes|oui|1|private|incognito)$/i.test(value.trim());
  return Boolean(value) && value !== false && typeof value === 'number' && value !== 0;
}

/**
 * Un onglet est privé si le host le signale sous l'une de ses formes connues.
 * Tous les drapeaux sont combinés en OU : un host futur qui ajoute
 * `incognito: true` à côté d'un ancien `private: false` reste bloqué.
 */
export function isPrivateTab(tab) {
  if (!tab || typeof tab !== 'object') return false;
  const flags = [
    tab.private, tab.incognito, tab.isPrivate, tab.isIncognito,
    tab.privateMode, tab.inPrivateMode, tab.inIncognitoMode,
  ];
  if (flags.some(truthyFlag)) return true;
  for (const field of [tab.mode, tab.browsingMode, tab.windowType, tab.type, tab.visibility]) {
    if (typeof field === 'string' && /priv|incognito/i.test(field)) return true;
  }
  return false;
}

function redactParams(params) {
  for (const key of [...params.keys()]) {
    if (SENSITIVE_PARAM.test(key) || SENSITIVE_PARAM_EXACT.test(key)) {
      params.set(key, '[redacted]');
    }
  }
}

/** Nettoie une URL avant exposition (identifiants, paramètres sensibles, fragment). */
export function redactUrl(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return raw ?? null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    try {
      if (raw.startsWith('//')) url = new URL(`https:${raw}`);
      else if (raw.startsWith('/')) url = new URL(raw, 'https://placeholder.invalid');
      else return '[url masquée]';
    } catch {
      // Jamais de retour brut : une URL illisible peut contenir un jeton.
      return '[url masquée]';
    }
  }
  url.username = '';
  url.password = '';
  redactParams(url.searchParams);
  if (url.hash.length > 1) {
    const fragment = new URLSearchParams(url.hash.slice(1));
    if ([...fragment.keys()].length > 0) {
      redactParams(fragment);
      url.hash = fragment.toString();
    }
  }
  return url.hostname === 'placeholder.invalid'
    ? url.pathname + url.search + url.hash
    : url.toString();
}

/** Vue publique d'un onglet : jamais d'onglet privé, jamais d'URL sensible. */
export function publicTab(tab) {
  if (!tab || typeof tab !== 'object') return null;
  return {
    id: tab.id ?? tab.tabId ?? null,
    url: redactUrl(tab.url ?? null),
    title: typeof tab.title === 'string' ? scrubText(tab.title) : null,
    active: Boolean(tab.active ?? tab.focused ?? false),
  };
}

/** Cette URL est-elle une page/hôte de paiement ? */
export function isPaymentUrl(raw) {
  if (typeof raw !== 'string' || raw === '') return false;
  let target = raw;
  try {
    const url = new URL(raw);
    target = url.hostname + url.pathname;
  } catch {
    // Forme relative ou illisible : on teste le texte tel quel.
  }
  return PAYMENT_URL_PATTERNS.some((re) => re.test(target));
}

/**
 * Hôte non public (SSRF navigateur) : loopback, LAN, link-local (dont
 * métadonnées cloud 169.254.169.254), CGNAT, multicast, réservé,
 * localhost/*.local/*.internal, IPv6 ULA/link-local/loopback/mapped.
 * NB : un nom public qui résout vers une IP privée (DNS rebinding) ne
 * peut pas être détecté ici (fonction synchrone) : le host DOIT
 * revalider l'IP résolue avant connexion.
 */
export function isPrivateHost(hostname) {
  if (typeof hostname !== 'string' || hostname === '') return true;
  let host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost') ||
      host.endsWith('.local') || host.endsWith('.internal') ||
      host.endsWith('.home.arpa') || !host.includes('.') && !host.includes(':')) {
    // Nom court sans domaine (intranet) : jamais une cible publique sûre.
    if (!/^\d+$/.test(host)) return true;
  }
  // IPv4 (URL normalise déjà décimal/octal/hex en dotted-quad).
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if ([a, b, Number(v4[3]), Number(v4[4])].some((n) => n > 255)) return true;
    return a === 0 || a === 10 || a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 0) || (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224;
  }
  if (/^\d+$/.test(host)) return true; // entier IP obfusqué résiduel
  if (host.includes(':')) {
    // IPv6 : loopback, unspecified, ULA fc00::/7, link-local fe80::/10,
    // multicast ff00::/8, IPv4-mapped ::ffff:a.b.c.d ou ::ffff:xxxx:xxxx.
    if (host === '::1' || host === '::') return true;
    const mapped = /::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(host);
    if (mapped) return isPrivateHost(mapped[1]);
    const first = host.split(':')[0];
    const head = first === '' ? 0 : Number.parseInt(first, 16);
    if (Number.isNaN(head)) return true;
    return (head & 0xfe00) === 0xfc00 || (head & 0xffc0) === 0xfe80 ||
      (head & 0xff00) === 0xff00;
  }
  return false;
}

/** Valide une URL de navigation. Lève PolicyBlockedError / ValidationError. */
export function assertNavigableUrl(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new ValidationError('URL de navigation manquante ou non textuelle.');
  }
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new ValidationError('URL invalide (format non reconnu).');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new PolicyBlockedError(
      'url-scheme',
      `Schéma d'URL interdit : ${url.protocol} (http/https uniquement).`,
      { scheme: url.protocol },
    );
  }
  if (url.username || url.password) {
    throw new PolicyBlockedError(
      'url-credentials',
      'URL avec identifiants embarqués interdite.',
      { origin: url.origin },
    );
  }
  if (isPrivateHost(url.hostname)) {
    throw new PolicyBlockedError(
      'private-host',
      'Navigation vers un hôte privé/local (loopback, LAN, métadonnées cloud) bloquée : SSRF navigateur interdite.',
      { origin: url.origin },
    );
  }
  if (isPaymentUrl(url.toString())) {
    throw new PolicyBlockedError(
      'payment-page',
      'Navigation vers une page de paiement bloquée : le paiement se fait par l’utilisateur, jamais par l’agent.',
      { origin: url.origin },
    );
  }
  return url;
}

/** Vérifie qu'une cible de saisie n'est ni un champ mot de passe ni un champ paiement. */
export function assertTypeTargetAllowed(target) {
  const hints = hintsOf(target);
  const type = typeof target === 'object' && target !== null
    ? String(target.fieldType ?? target.inputType ?? target.type ?? '').toLowerCase()
    : '';
  if (type === 'password' || containsAny(hints, PASSWORD_HINTS)) {
    throw new PolicyBlockedError(
      'password-field',
      'Saisie dans un champ mot de passe (ou code à usage unique) bloquée : les identifiants ne transitent jamais par l’agent.',
    );
  }
  if (containsAny(hints, PAYMENT_HINTS)) {
    throw new PolicyBlockedError(
      'payment-field',
      'Saisie dans un champ de paiement (carte, CVV, IBAN…) bloquée.',
    );
  }
  // Fail-closed : sans type réel vérifié par le host (inspection DOM),
  // un sélecteur seul peut désigner un champ mot de passe/paiement.
  // Le host doit fournir fieldType/inputType issu du vrai élément.
  const SAFE_TYPES = ['text', 'search', 'email', 'url', 'tel', 'number',
    'date', 'time', 'datetime-local', 'month', 'week', 'textarea',
    'contenteditable'];
  const verified = typeof target === 'object' && target !== null &&
    (target.verifiedFieldType ?? target.fieldType ?? target.inputType);
  const verifiedType = typeof verified === 'string' ? verified.toLowerCase() : '';
  if (!SAFE_TYPES.includes(verifiedType)) {
    throw new PolicyBlockedError(
      'unknown-field-type',
      'Saisie refusée : type réel du champ non vérifié par le host (fail-closed). Fournir fieldType issu de l’inspection DOM (text/search/email/textarea…).',
    );
  }
}

/** Vérifie qu'un clic ne déclenche ni paiement/commande ni connexion. */
export function assertClickTargetAllowed(target) {
  const hints = hintsOf(target);
  if (containsAny(hints, PASSWORD_HINTS) || containsAny(hints, CREDENTIAL_ACTION_WORDS)) {
    throw new PolicyBlockedError(
      'credential-action',
      'Clic sur un champ/bouton d’identifiants bloqué : la connexion se fait par l’utilisateur, jamais par l’agent.',
    );
  }
  if (containsAny(hints, PAYMENT_HINTS) || containsAny(hints, PAYMENT_ACTION_WORDS)) {
    throw new PolicyBlockedError(
      'payment-action',
      'Clic de paiement / commande bloqué : seul l’utilisateur valide un achat.',
    );
  }
}

function luhnValid(digits) {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return digits.length >= 13 && sum % 10 === 0;
}

const CARD_CANDIDATE = /\d[\d .-]{11,28}\d/g;
const IBAN_CANDIDATE = /\b[A-Z]{2}\d{2}(?:[ -]?[A-Z0-9]{4}){2,7}(?:[ -]?[A-Z0-9]{1,3})?\b/gi;

/** Détecte un numéro de carte (Luhn) ou un IBAN (forme, prudence) dans un texte. */
export function findPaymentSecret(text) {
  if (typeof text !== 'string') return null;
  for (const match of text.matchAll(IBAN_CANDIDATE)) {
    const compact = match[0].replace(/[ -]/g, '').toUpperCase();
    if (compact.length >= 15) return 'iban';
  }
  for (const match of text.matchAll(CARD_CANDIDATE)) {
    const digits = match[0].replace(/\D/g, '');
    if (digits.length >= 13 && digits.length <= 19 && luhnValid(digits)) return 'card-number';
  }
  return null;
}

/** Le texte tapé ne doit contenir ni carte ni IBAN, quel que soit le champ. */
export function assertTypedTextAllowed(text) {
  const secret = findPaymentSecret(text);
  if (secret) {
    throw new PolicyBlockedError(
      'payment-secret',
      `Texte contenant un secret de paiement (${secret}) bloqué.`,
      { secret },
    );
  }
}

/** Masque cartes et IBAN éventuellement présents dans un contenu lu. */
export function scrubText(text) {
  if (typeof text !== 'string') return text;
  return text
    .replace(IBAN_CANDIDATE, (m) => {
      const compact = m.replace(/[ -]/g, '').toUpperCase();
      return compact.length >= 15 ? '[iban masqué]' : m;
    })
    .replace(CARD_CANDIDATE, (m) => {
      const digits = m.replace(/\D/g, '');
      return digits.length >= 13 && digits.length <= 19 && luhnValid(digits)
        ? '[carte masquée]'
        : m;
    });
}

/**
 * Expurge récursivement une réponse host (un host futur peut renvoyer
 * { content, nested: { html }, url } au lieu de { text }) : cartes/IBAN
 * masqués, URL nettoyées. Profondeur bornée, cycles tolérés, l'objet
 * d'origine n'est jamais muté.
 */
export function scrubValue(value, depth = 0, seen = new WeakSet()) {
  if (typeof value === 'string') {
    const scrubbed = scrubText(value);
    return /^https?:\/\//i.test(scrubbed.trim()) ? redactUrl(scrubbed.trim()) : scrubbed;
  }
  if (!value || typeof value !== 'object' || depth > 6) return value;
  if (seen.has(value)) return '[circulaire]';
  seen.add(value);
  if (Array.isArray(value)) return value.map((v) => scrubValue(v, depth + 1, seen));
  const out = {};
  for (const [key, v] of Object.entries(value)) out[key] = scrubValue(v, depth + 1, seen);
  return out;
}

// ---------------------------------------------------------------------------
// Domaines sensibles + cookies/captcha (lot appairage/navigation directe).
// Banque, mail, santé, administration, compte/auth : l'IA ne lit pas, ne
// clique pas, ne tape pas, ne capture pas. L'utilisateur reprend la main
// (vue live : narration « je te laisse faire »), l'IA peut seulement
// naviguer AILLEURS. Aucune approbation ne lève ces blocages.
// ---------------------------------------------------------------------------

const SENSITIVE_HOST_LABELS = [
  // banque / finance
  'banque', 'bank', 'banking', 'comptebancaire', 'bourse', 'broker',
  // mail / messagerie privée
  'mail', 'webmail', 'messagerie', 'inbox',
  // santé
  'sante', 'health', 'medical', 'mutuelle', 'ameli', 'doctolib', 'hopital',
  // compte / auth / admin
  'account', 'accounts', 'compte', 'login', 'signin', 'auth', 'sso',
  'admin', 'administration', 'console', 'dashboard-admin',
  // État / impôts / social
  'gouv', 'gov', 'impots', 'tax', 'caf', 'urssaf', 'pole-emploi', 'francetravail',
];

const SENSITIVE_KNOWN_HOSTS = {
  'gmail.com': 'mail', 'outlook.com': 'mail', 'outlook.live.com': 'mail',
  'mail.google.com': 'mail', 'mail.yahoo.com': 'mail', 'proton.me': 'mail',
  'protonmail.com': 'mail', 'accounts.google.com': 'compte',
  'login.microsoftonline.com': 'compte', 'appleid.apple.com': 'compte',
  'myaccount.google.com': 'compte', 'paypal.com': 'banque',
};
const SENSITIVE_HOST_SUFFIXES = ['.gouv.fr', '.gov', '.gov.uk', '.belgium.be', '.fgov.be'];

/** Catégorie sensible d'une URL ('banque'|'mail'|'sante'|'compte'|'etat') ou null. */
export function sensitiveCategory(raw) {
  if (typeof raw !== 'string' || raw === '') return null;
  let host;
  try { host = new URL(raw).hostname.toLowerCase(); } catch { return null; }
  for (const [known, cat] of Object.entries(SENSITIVE_KNOWN_HOSTS)) {
    if (host === known || host.endsWith('.' + known)) return cat;
  }
  if (SENSITIVE_HOST_SUFFIXES.some((s) => host.endsWith(s))) return 'etat';
  // Segments d'hôte (points + tirets) : « banque-exemple » matche, mais
  // « author » ne matche pas auth et « cafe » ne matche pas caf.
  const segments = host.split(/[.-]/).filter(Boolean);
  const hit = SENSITIVE_HOST_LABELS.find((w) => segments.includes(w.replace(/-/g, '')) || segments.join('').includes(w.replace(/-/g, '')) && w.length >= 6);
  if (!hit) return null;
  if (['banque', 'bank', 'banking', 'comptebancaire', 'bourse', 'broker'].includes(hit)) return 'banque';
  if (['mail', 'webmail', 'messagerie', 'inbox'].includes(hit)) return 'mail';
  if (['sante', 'health', 'medical', 'mutuelle', 'ameli', 'doctolib', 'hopital'].includes(hit)) return 'sante';
  if (['gouv', 'gov', 'impots', 'tax', 'caf', 'urssaf', 'pole-emploi', 'francetravail'].includes(hit)) return 'etat';
  return 'compte';
}

export function isSensitiveUrl(raw) { return sensitiveCategory(raw) !== null; }

/** Lève si l'URL cible est un domaine sensible (navigation IA interdite). */
export function assertNotSensitiveUrl(raw) {
  const category = sensitiveCategory(raw);
  if (category) {
    let origin = null;
    try { origin = new URL(raw).origin; } catch { /* ignore */ }
    throw new PolicyBlockedError(
      'sensitive-domain',
      `Domaine sensible (${category}) : l’IA ne navigue pas ici, l’utilisateur prend la main.`,
      { category, origin },
    );
  }
}

// Cookies / captcha : toujours l'utilisateur, jamais l'IA (consentement et
// preuve d'humanité ne se délèguent pas).
const COOKIE_CAPTCHA_WORDS = [
  'captcha', 'recaptcha', 'hcaptcha', 'turnstile', 'je nesuis pas un robot',
  'acceptcookies', 'acceptallcookies', 'accepterlescookies', 'toutaccepter',
  'cookieconsent', 'consentementcookies', 'gererlescookies',
];

export function assertNotCookieCaptcha(target) {
  const hints = hintsOf(target);
  if (containsAny(hints, COOKIE_CAPTCHA_WORDS.map((w) => w.replace(/[^a-z0-9]/g, '')))) {
    throw new PolicyBlockedError(
      'cookie-captcha',
      'Cookies/captcha : seul l’utilisateur clique et tape, jamais l’IA.',
    );
  }
}
