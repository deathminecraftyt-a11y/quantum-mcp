# Quantum MCP — serveur déployable Vercel

Service MCP (Model Context Protocol) de Quantum : une IA externe ajoute l'URL
`https://<domaine>/mcp`, se connecte avec le **compte Quantum réel** de
l'utilisateur, approuve sur l'écran de consentement (« Tout accepter » /
« Tout refuser » / « Choisir »), puis appelle des outils **en lecture seule**
selon les scopes accordés. Aucun client ID ni clé à copier à la main.

**Zéro dépendance** (Node ≥ 18, ESM natif), **stateless** : pas de base de
données, tout est signé HMAC-SHA256 avec `QUANTUM_MCP_SECRET`.

## Déploiement Vercel

1. Importer ce dossier `server/` comme projet Vercel (Root Directory = `server`).
2. Variable d'environnement obligatoire :
   - `QUANTUM_MCP_SECRET` : secret aléatoire d'au moins 32 caractères
     (ex. `openssl rand -hex 32`). **Le changer révoque tout** (clients,
     codes, tokens). Ne jamais le committer.
   - Optionnel : `QUANTUM_MCP_BASE_URL` (URL publique si le Host ne suffit
     pas), `QUANTUM_CHAT_URL` (défaut `https://quantum-chat-8wlu.onrender.com`).
3. `vercel.json` réécrit toutes les routes vers `api/index.js` et embarque
   `data/**` (index des skills) dans la fonction.

Local : `QUANTUM_MCP_SECRET=... npm start` → `http://localhost:8787/mcp`.
Tests : `npm test` (`node --test`, fetch login/GitHub mockés).

## OAuth 2.1 (stateless signé)

| Route | Rôle |
|---|---|
| `GET /.well-known/oauth-protected-resource` | Métadonnées ressource protégée (RFC 9728) : `resource`, `authorization_servers`, scopes |
| `GET /.well-known/oauth-authorization-server` | Métadonnées serveur d'autorisation (RFC 8414) |
| `POST /register` | Dynamic Client Registration (RFC 7591) : le `client_id` retourné est un payload signé encodant `redirect_uris` (+ nom) — rien à stocker. Redirects https, ou http loopback uniquement |
| `GET /authorize` | Page login + consentement (français). Valide client, `redirect_uri` exacte, PKCE S256 obligatoire |
| `POST /authorize` | « Tout refuser » → redirection `error=access_denied` sans login. Sinon login vérifié par `POST https://quantum-chat-8wlu.onrender.com/api/auth/login` (email/mot de passe/2FA forwardés une fois, **jamais stockés ni journalisés**, token amont jeté aussitôt), puis code signé **60 s** |
| `POST /token` | `authorization_code` + `code_verifier` PKCE S256 → access token **15 min** + refresh token **30 jours**, tous deux signés. `refresh_token` → rotation, scope réductible jamais élargissable |
| `POST /revoke` | RFC 7009, répond toujours 200 (voir limites) |

Scopes (lecture seule) : `quantum:hub:read`, `quantum:releases:read`,
`quantum:chat:read`. « Choisir » n'accorde que les cases cochées ; le scope
est porté par les tokens et revérifié à chaque appel d'outil.

2FA : si Quantum Chat répond qu'un second facteur est requis, la page
redemande le code ; le code est forwardé au login (`token`/`totp`) et, si
l'amont renvoie un `tempToken`, échangé via `POST /api/auth/2fa/verify`.

## MCP — `POST /mcp` (JSON-RPC 2.0)

Sans token valide : `401` + `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource"`.
Méthodes : `initialize`, `ping`, `tools/list` (filtré par scopes accordés),
`tools/call`, notifications → `202`. `GET /mcp` → `405` (pas de flux SSE).

| Outil | Scope | Source |
|---|---|---|
| `hub.skills_search` `{query?, limit?}` | `quantum:hub:read` | `data/skills-index.json` si présent (tableau ou `{skills:[…]}`, champs `name/title/description/path/tags`), sinon index vide |
| `releases.latest` `{limit?}` | `quantum:releases:read` | API GitHub publique `deathminecraftyt-a11y/Quantum-Releases` |
| `chat.status` | `quantum:chat:read` | `GET <quantum-chat>/health` (ok, statut HTTP, latence) |
| `chat.models` | `quantum:chat:read` | Catalogue connu statique : Nano, Zénith 4.2 (défaut), K3 Pro, Ultra, Astra ; efforts Normal/Ultra/Max |

Résultats : `content` texte JSON + `structuredContent` ; échec amont →
`isError: true` (pas de crash). Scope manquant → erreur JSON-RPC `-32003`.

## Limites honnêtes du stateless

- **Codes d'autorisation non « single-use »** : sans store, un code intercepté
  peut être rejoué pendant ses 60 s (PKCE limite l'usage au client légitime).
- **`/revoke` n'invalide pas** les tokens déjà émis : l'access token meurt en
  15 min ; pour révoquer immédiatement, rotater `QUANTUM_MCP_SECRET` (révoque
  tout le monde). Une révocation par client demandera un store (KV/DB).
- Le login dépend de Quantum Chat (Render gratuit : réveil ~50 s possible,
  message d'erreur explicite sur la page si injoignable).
- `chat.models` est une liste statique connue, pas un appel live au catalogue.

## Structure

```
server/
├── api/index.js     handler Vercel (toutes les routes réécrites ici)
├── local.js         serveur local (npm start)
├── src/app.js       OAuth 2.1 + MCP + page de consentement
├── src/tokens.js    signature HMAC, PKCE S256
├── src/tools.js     outils lecture seule + scopes
├── data/            skills-index.json optionnel (absent = index vide)
├── test/            node --test (mock fetch login/GitHub/health)
├── vercel.json      rewrites + includeFiles data/**
└── package.json     zéro dépendance
```
