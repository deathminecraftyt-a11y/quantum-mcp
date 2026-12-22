// Compte Quantum — préparation YourCut (phase A, NON déployée par défaut).
//
// Décision Nlox : `yourcut.*` entre dans le MCP Quantum unique en toute
// dernière étape, quand YourCut est fini et prouvé (CI verte, appareil
// réel). Ce module prépare le côté serveur compte — scopes
// `quantum:yourcut:read|write`, client officiel pré-enregistré, contrat
// `GET /whoami` — sans rien activer : tout est derrière le drapeau
// `QUANTUM_YOURCUT_ACCOUNT=1` (ou l'option `yourcutAccount` de
// createApp), désactivé par défaut. Drapeau éteint = comportement
// actuel inchangé (aucun scope yourcut en découverte/consentement,
// /whoami en 404, client officiel inconnu).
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
// - web `yourcut-web` : redirect HTTPS exactes non décidées (origine
//   PWA) → NON résolu côté serveur tant que la liste est vide,
//   honnêtement, aucun wildcard deviné ;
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
    // Vide à dessein : origine de déploiement PWA non décidée.
    // resolveOfficialClient refuse ce client tant que c'est vide.
    redirect: { type: "https_exact", uris: [] },
    scopes_autorises: [
      "quantum:chat:read", "quantum:chat:write",
      "quantum:wiki:read", "quantum:wiki:write",
      "quantum:search:read", "quantum:search:write",
      "quantum:hub:read", "quantum:hub:write",
      "quantum:releases:read", "quantum:releases:write",
    ],
    scopes_defaut: [
      "quantum:chat:read", "quantum:wiki:read", "quantum:search:read",
      "quantum:hub:read", "quantum:releases:read",
    ],
  },
];

const normalizeName = (name) =>
  typeof name === "string"
    ? name.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase()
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
 * Client officiel résolu pour le flux OAuth, ou null.
 * `yourcut-web` reste null tant que ses redirects HTTPS exactes ne sont
 * pas décidées : pas d'activation par omission.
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
