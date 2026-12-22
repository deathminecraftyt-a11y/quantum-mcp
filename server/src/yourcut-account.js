// Compte Quantum — activation YourCut (phase A serveur).
//
// Feu vert Nlox du 2026-12-22 19:54 : activer la connexion YourCut.
// Ce module porte le côté serveur compte — scopes
// `quantum:yourcut:read|write`, clients officiels pré-enregistrés
// `yourcut-natif` + `yourcut-web`, contrat `GET /whoami`. Actif par
// défaut dès le déploiement de ce lot ; kill-switch rollback :
// `QUANTUM_YOURCUT_ACCOUNT=0` côté hébergeur (ou option
// `yourcutAccount:false` de createApp) = aucun scope yourcut en
// découverte/consentement, /whoami en 404, clients officiels inconnus,
// sans toucher au reste du MCP. Aucun outil `yourcut.*` ici : phase B.
//
// Contrat source : YourCut-ai `docs/connexion/spec-serveur-scopes-yourcut.md`
// + `docs/connexion/plan-activation-serveur-final.md` (vecteurs 1-4, 8-10,
// 13-14 pour cette phase ; les outils `yourcut.*` eux-mêmes = phase B,
// absents ici, aucun placeholder qui simule un succès).
//
// Règles figées par le manifeste client
// (YourCut-ai `yourcut/connexion/clients_officiels.py`) :
// - client public, aucun secret, PKCE S256 obligatoire ;
// - natif `yourcut-natif` : redirect loopback 127.0.0.1 port éphémère,
//   chemin exact `/oauth/callback` (RFC 8252 §7.3, seul le port varie),
//   scopes `quantum:yourcut:read|write` uniquement, jamais
//   `quantum:full` ni un autre service ;
// - web `yourcut-web` : redirects HTTPS exactes des deux origines PWA
//   décidées (chemin `/` : le client envoie origin + pathname, PWA à la
//   racine — vérifié dans YourCut-ai `yourcut/web/app.js`
//   `redirectUri()`), aucun wildcard ; périmètre décision (b) :
//   écosystème chat/wiki/search/hub/releases + yourcut, lecture par
//   défaut (yourcut:read inclus), write en opt-in, jamais full ;
// - noms réservés « YourCut AI » etc. : un client DCR/CIMD qui les
//   porte est libellé « application non vérifiée » (anti-usurpation).

export const YOURCUT_SCOPES = [
  "quantum:yourcut:read",
  "quantum:yourcut:write",
];

export const YOURCUT_SCOPE_LABELS = {
  "quantum:yourcut:read": "YourCut AI — lire vos projets de montage",
  "quantum:yourcut:write":
    "YourCut AI — modifier et rendre vos projets de montage (inclut la lecture)",
};

export const RESERVED_CLIENT_NAMES = [
  "YourCut AI",
  "YourCut AI by Quantum",
  "YourCut",
];

export const UNVERIFIED_SUFFIX = " — application non vérifiée";

/** Redirects HTTPS exactes de la PWA YourCut (décision 2026-12-22). */
export const YOURCUT_WEB_REDIRECT_URIS = [
  "https://yourcut-web.vercel.app/",
  "https://yourcut-web-nlox.vercel.app/",
];

/** Origines navigateur exactes de la PWA (CORS /token, /whoami, /revoke). */
export const YOURCUT_WEB_ORIGINS = YOURCUT_WEB_REDIRECT_URIS.map(
  (uri) => new URL(uri).origin);

/** Manifeste des clients officiels (miroir du manifeste YourCut-ai). */
export const OFFICIAL_CLIENTS = [
  {
    client_id: "yourcut-natif",
    client_name: "YourCut AI",
    type: "natif_bureau",
    public: true,
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    pkce: { required: true, methods: ["S256"] },
    redirect: { type: "loopback", host: "127.0.0.1", port: "ephemere", path: "/oauth/callback" },
    scopes_autorises: [...YOURCUT_SCOPES],
    scopes_defaut: ["quantum:yourcut:read"],
  },
  {
    client_id: "yourcut-web",
    client_name: "YourCut AI",
    type: "web_pwa",
    public: true,
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    pkce: { required: true, methods: ["S256"] },
    redirect: { type: "https_exact", uris: [...YOURCUT_WEB_REDIRECT_URIS] },
    // Décision périmètre (b) : écosystème + yourcut, jamais full ni
    // ecosystem (service MCP interne, pas un service PWA).
    scopes_autorises: [
      "quantum:chat:read", "quantum:chat:write",
      "quantum:wiki:read", "quantum:wiki:write",
      "quantum:search:read", "quantum:search:write",
      "quantum:hub:read", "quantum:hub:write",
      "quantum:releases:read", "quantum:releases:write",
      "quantum:yourcut:read", "quantum:yourcut:write",
    ],
    // Lecture par défaut, yourcut:read inclus ; write = opt-in explicite.
    scopes_defaut: [
      "quantum:chat:read", "quantum:wiki:read", "quantum:search:read",
      "quantum:hub:read", "quantum:releases:read", "quantum:yourcut:read",
    ],
  },
];

// Comparaison anti-usurpation : casse, espaces et ponctuation ignorés
// (« YourCut AI! », « yourcut-ai », « YourCutAI » = nom réservé), mais un
// nom distinct comme « YourCut Studio » reste libre (libellé tel quel).
const normalizeName = (name) =>
  typeof name === "string"
    ? name.normalize("NFKC").toLowerCase().replace(/[^a-z0-9]/g, "")
    : "";

/** True si le nom usurpe un nom réservé YourCut (casse/espaces ignorés). */
export function isReservedClientName(name) {
  const normalized = normalizeName(name);
  return RESERVED_CLIENT_NAMES.some(
    (reserved) => normalizeName(reserved) === normalized);
}

/** Nom affiché au consentement pour un client non officiel. */
export function displayClientName(name) {
  if (typeof name !== "string" || !name) return name ?? null;
  return isReservedClientName(name) ? `${name.trim()}${UNVERIFIED_SUFFIX}` : name;
}

/**
 * Redirect natif officiel : http://127.0.0.1:<port éphémère>/oauth/callback
 * exactement. Pas de localhost, pas de ::1, pas de query/fragment/
 * credentials, port explicite obligatoire (le client écoute en éphémère).
 */
export function nativeRedirectOk(uri) {
  if (typeof uri !== "string" || uri.length > 2048) return false;
  let u;
  try { u = new URL(uri); } catch { return false; }
  return u.protocol === "http:" &&
    u.hostname === "127.0.0.1" &&
    u.pathname === "/oauth/callback" &&
    u.port !== "" &&
    !u.search && !u.hash && !u.username && !u.password;
}

/**
 * Client officiel résolu pour le flux OAuth, ou null. Les deux clients
 * sont publics (aucun secret), PKCE S256 imposé par validateAuthorize,
 * code TTL 60 s, scopes bornés à `allowedScopes` même au consentement.
 */
export function resolveOfficialClient(clientId) {
  const entry = OFFICIAL_CLIENTS.find((c) => c.client_id === clientId);
  if (!entry) return null;
  if (entry.redirect.type === "loopback") {
    return {
      client_name: entry.client_name,
      redirect_uris: [],
      redirectUriOk: nativeRedirectOk,
      officialYourcut: true,
      allowedScopes: [...entry.scopes_autorises],
      defaultScopes: [...entry.scopes_defaut],
      // Spec §3 : code TTL ≤ 60 s pour le client officiel.
      codeTtlSec: 60,
    };
  }
  if (!entry.redirect.uris.length) return null;
  return {
    client_name: entry.client_name,
    redirect_uris: [...entry.redirect.uris],
    officialYourcut: true,
    allowedScopes: [...entry.scopes_autorises],
    defaultScopes: [...entry.scopes_defaut],
    codeTtlSec: 60,
  };
}

/**
 * Write inclut read (spec §1) pour les clients officiels : un
 * consentement « write seul » émet read+write, dans l'ordre du
 * catalogue fourni. Les clients tiers (DCR/CIMD) gardent le scope
 * exact accordé (comportement historique du MCP).
 */
export function normalizeOfficialScopes(granted, catalogue) {
  const set = new Set(granted);
  for (const scope of [...set]) {
    const write = /^quantum:([a-z]+):write$/.exec(scope);
    if (write) set.add(`quantum:${write[1]}:read`);
  }
  return catalogue.filter((scope) => set.has(scope));
}

/**
 * Identité optionnelle portée par l'assertion de consentement Chat
 * (email/role). Validée strictement ; absente ou mal formée = omise,
 * jamais inventée. `admin` ne vient que d'ici (serveur), jamais d'un
 * e-mail. Le pont Chat doit émettre ces champs pour qu'ils existent :
 * sans eux, /whoami rend role "user" (moindre privilège) et pas d'email.
 */
export function assertionIdentity(assertion) {
  const identity = {};
  const email = assertion?.email;
  if (typeof email === "string" && email.length <= 254 &&
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    identity.email = email.trim().toLowerCase();
  }
  const role = assertion?.role;
  if (typeof role === "string" && /^[a-z][a-z0-9_-]{0,31}$/.test(role)) {
    identity.role = role;
  }
  return identity;
}
