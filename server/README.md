# Quantum MCP — serveur déployable Vercel

Service MCP (Model Context Protocol) de Quantum : une IA externe ajoute l'URL
`https://<domaine>/mcp`, l'utilisateur approuve sur l'écran de consentement
**de Quantum Chat** (« Tout accepter » / « Tout refuser » / « Choisir ») avec
sa session déjà connectée — **aucun mot de passe n'est jamais demandé sur le
domaine MCP** — puis l'IA appelle des outils selon les
scopes accordés (lecture, écriture, accès complet). Aucun client ID ni clé à copier à la main.

**Zéro dépendance** (Node ≥ 18, ESM natif). Clients, codes et tokens sont
signés HMAC-SHA256 (`QUANTUM_MCP_SECRET` pour l'OAuth MCP,
`QUANTUM_MCP_BRIDGE_SECRET` partagé avec Quantum Chat pour le pont), et leur
cycle de vie (usage unique, rotation, révocation) est appliqué par un
**store persistant** : fichier JSON par défaut, Upstash Redis REST en option
(voir « Store OAuth »).

## Déploiement Vercel

1. Importer ce dossier `server/` comme projet Vercel (Root Directory = `server`).
2. Variables d'environnement obligatoires (voir `.env.example`) :
   - `QUANTUM_MCP_SECRET` : secret aléatoire d'au moins 32 caractères
     (ex. `openssl rand -hex 32`). **Le changer révoque tout** (clients,
     codes, tokens). Ne jamais le committer.
   - `QUANTUM_MCP_BRIDGE_SECRET` : secret HMAC partagé avec Quantum Chat,
     au moins 32 caractères, **valeur identique des deux côtés**. Sans lui,
     `/authorize` répond 500 (fail-closed, pas de repli mot de passe).
   - `QUANTUM_YOURCUT_PEPPER` : pepper dédié YourCut, au moins
     32 caractères aléatoires, **différent** des deux secrets ci-dessus.
     Absent, trop court ou égal à l'un d'eux = YourCut fermé
     (`subject_hash_unavailable`), aucun repli. Le poser **avant** le
     déploiement qui l'exige, file YourCut drainée (gel + 600 s).
   - `QUANTUM_YOURCUT_DISPATCH_PAUSED` (optionnelle, drainage voie B) :
     seule la valeur exacte `1` refuse les nouveaux dispatch YourCut
     (`dispatch_paused`, réessayable, rien en file) pendant que poll,
     résultat et `subject-hash` continuent. Lue au démarrage :
     poser/lever la variable exige un redéploiement. Séquence pepper :
     déployer le code du drapeau **avant** la bascule, poser `1`,
     redéployer, prouver le refus (T0), attendre 600 s + marge, basculer
     le pepper pause encore active, prouver l'empreinte changée, puis
     lever la pause par redéploiement. Ne jamais drainer au kill-switch
     `QUANTUM_YOURCUT_ACCOUNT=0` (il coupe aussi poll et résultat).
   - Côté Quantum Chat, les mêmes `QUANTUM_MCP_BRIDGE_SECRET` plus
     `QUANTUM_MCP_ALLOWED_CALLBACKS` = liste exacte des callbacks MCP
     autorisés (ex. `https://<domaine>/bridge/callback`). Sans eux, la page
     de consentement Chat répond 503.
   - Recommandé : `QUANTUM_MCP_BASE_URL` (URL publique fixée ; le callback
     du pont en dérive et doit matcher l'allowlist Chat au caractère près).
     Optionnel : `QUANTUM_CHAT_URL` (défaut
     `https://quantum-chat-8wlu.onrender.com`).
   - **Sur Vercel production : Upstash obligatoire** (`UPSTASH_REDIS_REST_URL`
     + `UPSTASH_REDIS_REST_TOKEN`, ou alias `KV_REST_API_URL`/`KV_REST_API_TOKEN`,
     posés ensemble dans l'environnement Production) — sans lui le serveur
     refuse de servir (fail-closed) au lieu de retomber sur `/tmp` éphémère.
   - Liaison Wiki-AI (optionnelle, fail-closed) : `QUANTUM_WIKI_SUPABASE_URL`,
     `QUANTUM_WIKI_SUPABASE_PUBLISHABLE_KEY` (publishable seulement, jamais
     secret/service-role), `QUANTUM_WIKI_LINK_ENCRYPTION_KEY` (32 octets,
     dédiée et distincte des secrets MCP/bridge), `QUANTUM_WIKI_LINK_KEY_ID`,
     `QUANTUM_WIKI_DEDICATED_EMAIL` (ou `QUANTUM_WIKI_DEDICATED_ACCOUNT_ID`).
     `QUANTUM_WIKI_LINK_ALLOWED_ROLES` vaut `user` par défaut ; n'y ajouter
     `moderator,admin` que sur choix explicite du propriétaire du compte
     configuré (`service_role`/superadmin toujours refusés, aucun outil
     admin/modération exposé au MCP).
     **Requis pour gérer la liaison** : `QUANTUM_WIKI_LINK_OPERATOR_SUBJECTS`
     (sujets Quantum opérateurs, virgules). Vide/absent = fail-closed
     (`wiki_link_operator_not_configured`) : personne ne peut lier/délier,
     la liaison existante et la publication continuent. Échappatoire
     explicite mono-compte assumée : `QUANTUM_WIKI_LINK_ALLOW_ANY_OPERATOR=1`
     (déconseillé dès qu'un second compte existe).
     `QUANTUM_WIKI_LINK_DISABLED=1` (kill-switch).
     Sessions Wiki par utilisateur (guide v1.21.0, défaut) :
     `QUANTUM_WIKI_SESSION_MODE=per_user` (défaut ; `operator` = rollback
     compte dédié, `off` = arrêt outils authentifiés),
     `QUANTUM_WIKI_URL` (défaut https://wiki-ai.lovable.app, allowlist
     lovable.app). Break-glass opérateur seulement si
     `QUANTUM_WIKI_OPERATOR_FALLBACK_ENABLED=1` ET
     `QUANTUM_WIKI_OPERATOR_FALLBACK_SUBJECTS` liste un sujet opérateur
     autorisé — jamais par défaut.
     Sans configuration complète + Upstash, `wiki.link_start` répond
     `wiki_link_not_configured` et aucune écriture Wiki n'a lieu. Le mot de
     passe du compte Wiki-AI autorisé n'est jamais une variable : l'opérateur le saisit
     une fois sur `/wiki/link` via le lien à usage unique de `wiki.link_start`.
   - Optionnel : `QUANTUM_MCP_CORS_ORIGINS` (origines navigateur autorisées,
     séparées par des virgules ; loopback toujours autorisé pour
     l'Inspector), `QUANTUM_MCP_TRUST_PROXY=1` (ne l'activer que derrière un
     proxy de confiance qui écrase `x-forwarded-for`/`-host`/`-proto`).
3. `vercel.json` réécrit toutes les routes vers `api/index.js` et embarque
   `data/**` (index des skills) dans la fonction.

Local : `QUANTUM_MCP_SECRET=... QUANTUM_MCP_BRIDGE_SECRET=... npm start` →
`http://localhost:8787/mcp`. Tests : `npm test` (`node --test`, consentement
Chat simulé par assertion signée, fetch GitHub/health mockés).

## OAuth 2.1 (signé + store persistant)

| Route | Rôle |
|---|---|
| `GET /.well-known/oauth-protected-resource` | Métadonnées ressource protégée (RFC 9728) : `resource`, `authorization_servers`, scopes |
| `GET /.well-known/oauth-authorization-server` | Métadonnées serveur d'autorisation (RFC 8414) |
| `POST /register` | Dynamic Client Registration (RFC 7591) **bornée** : 1 à 10 `redirect_uris` https uniques (http loopback accepté, sans fragment ni credentials), métadonnées typées strictement, `client_id` signé **expirant à 90 jours** (`client_id_expires_at`) — le client se réenregistre ensuite |
| `GET /authorize` | Valide client, `redirect_uri` exacte, PKCE S256 obligatoire, puis **302 vers la page de consentement Quantum Chat** (`/api/mcp-bridge/consent?req=…`) avec une requête de pont signée HMAC (**5 min** : client, redirect, défi PKCE, scopes demandés, state, callback) |
| `POST /authorize` | **405** : aucun mot de passe n'est accepté sur ce domaine (ancien formulaire supprimé) |
| `POST /bridge/callback` | Retour de Quantum Chat : assertion signée HMAC (**2 min**, champ de formulaire, jamais en URL) portant la décision et les scopes accordés. Re-vérifie signature, audience, callback de ce déploiement, client + `redirect_uri` enregistrée, scopes connus, usage unique ; émet le code signé **60 s** ou redirige `error=access_denied`. `GET` → 405 |
| `POST /token` | `authorization_code` (**usage unique**, `client_id` + `redirect_uri` + `code_verifier` PKCE S256 requis) → access token **15 min** + refresh token **30 jours**. `refresh_token` → **rotation** avec détection de réutilisation (rejouer un ancien refresh révoque toute la session), scope réductible jamais élargissable, **session absolue plafonnée à 90 jours** |
| `POST /revoke` | RFC 7009, répond 200 même pour un jeton inconnu ; révoquer un refresh tue la session entière (access inclus), révoquer un access le met en denylist jusqu'à son expiration |

Scopes : lecture `quantum:hub:read`, `quantum:releases:read`,
`quantum:chat:read`, `quantum:wiki:read` ; écriture
`quantum:hub:write`, `quantum:releases:write`, `quantum:chat:write`,
`quantum:wiki:write` ; accès complet `quantum:full`. Libellés français
(`SCOPE_LABELS`) exposés dans les métadonnées well-known (`scope_labels`)
et dans la requête de pont de consentement. **Consentement étendu** :
`/authorize` propose toujours **tout le catalogue** à l'utilisateur sur la
page Quantum Chat (champ `scope` de la requête de pont = catalogue complet,
`requested_scope` = ce que le client a demandé, à pré-cocher), même si le
client ne demande qu'un sous-ensemble ou aucun `scope` — rien n'est accordé
par défaut, l'utilisateur voit et choisit (« Tout accepter » / « Choisir »).
Tout scope inconnu demandé par le client reste rejeté (`invalid_scope`,
pas de suppression silencieuse) ; l'assertion Chat peut accorder tout
sous-ensemble du catalogue proposé (y compris write/full non demandés par
le client : c'est le choix de l'utilisateur), jamais un scope inconnu.
**Implications** : `quantum:<service>:write` implique la lecture du même
service, `quantum:full` implique tous les scopes `quantum:*` — un jeton
write/full voit donc les outils lecture correspondants dans `tools/list`
et peut les appeler. Les outils d'écriture exigent en plus l'approbation explicite de
l'utilisateur sur l'action et le contenu exacts, même scope accordé. Au
refresh, le scope ne peut que se réduire (y compris vers un scope
impliqué, ex. `quantum:full` → `quantum:hub:read`), jamais s'élargir. `resource` (RFC 8707), quand présent, doit valoir exactement
`<base>/mcp` ; les tokens portent `iss` + `aud=<base>/mcp`, revérifiés à
chaque appel, et la redirection de code porte `iss` (RFC 9207).

## Store OAuth (révocation persistante)

`src/store.js`, sélection par l'environnement :

| Configuration | Backend |
|---|---|
| `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` (ou `KV_REST_API_*`) | Upstash Redis REST — recommandé serverless/multi-instance ; rotation et compteurs en scripts Lua atomiques |
| `QUANTUM_MCP_STORE_FILE=/chemin/store.json` | Fichier JSON à ce chemin (mono-hôte, écriture atomique, mode 0600, lockfile) |
| (rien) | Fichier `server/data/oauth-store.json` (`/tmp/…` sur Vercel preview : éphémère) |
| `QUANTUM_MCP_STORE=memory` | Mémoire seule — tests/dev uniquement, la révocation meurt avec le processus |

**Garde-fous fail-closed** (la révocation doit survivre aux redéploiements
et valoir sur toutes les instances) : Upstash à moitié configuré (URL sans
token ou l'inverse, alias KV compris) = erreur de démarrage du store,
jamais de repli silencieux sur `/tmp` ; sur **Vercel production**, Upstash
est obligatoire ; sur **Render** sans `QUANTUM_MCP_STORE_FILE` explicite
(disque persistant monté), Upstash est obligatoire ; `memory` et un fichier
dans `/tmp` sont refusés quand `NODE_ENV=production`. Échappatoire
explicite pour déploiement jetable : `QUANTUM_MCP_ALLOW_EPHEMERAL_STORE=1`
(révocation alors par instance seulement, assumé). `GET /healthz` fait un
round-trip profond du store (cache 5 s), expose seulement backend,
durabilité, latence et `wiki_link_configured` (booléen), et répond **503**
si le secret manque, si le store est refusé ou si le round-trip échoue —
vérifiable sans aucun secret.

Le store ne contient que des **hashes** d'identifiants (codes, familles de
refresh, assertions, denylist d'access) : ni jeton brut, ni mot de passe, ni
`sub` en clair. Une panne du store = **503 fail-closed** sur les routes
OAuth/MCP, jamais de repli stateless. Rejouer un code déjà échangé révoque
la famille de tokens qu'il avait émise.

Rate limits (fenêtres fixes, clés hashées ; compteurs via Upstash quand il
est configuré, sinon par instance) : `/register` 20/h/IP, `/authorize`
120/10 min/IP, `/bridge/callback` 60/10 min/IP, `/token` 120/10 min/IP
(+ verrou après 30 échecs/10 min), `/revoke` 60/10 min/IP, `/mcp`
300/min par IP+compte+client **comptés par message de batch** (batch borné
à 20, exécution séquentielle), `tools/call` 120/min, notifications 60/min, page liaison Wiki
30 GET/10 min/IP et 10 POST/10 min/IP.
Réponse 429 + `Retry-After`. Les notifications JSON-RPC n'exécutent jamais
de méthode (un `tools/call` sans `id` est ignoré, 202).

En-têtes sur toutes les réponses : `frame-ancestors 'none'` +
`X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: no-referrer`, HSTS en
https, `Cache-Control: no-store`. CORS : jamais `*` sur les routes
authentifiées — seules les origines `QUANTUM_MCP_CORS_ORIGINS` et loopback
sont reflétées ; une `Origin` étrangère sur `/mcp`, `/token`, `/register`,
`/revoke` → 403 (anti DNS-rebinding), sur `/bridge/callback` seule l'origine
Quantum Chat est acceptée. `Content-Type` strict par route (415 sinon),
corps borné à 256 Ko dès la lecture.

Login délégué : la page de consentement vit sur Quantum Chat
(`api/server/routes/mcpBridge.js` du dépôt chat). Elle réutilise la session
déjà connectée (cookie refresh → access token en mémoire) ; sans session,
redirection vers `/login?redirect_to=…` **sur le domaine Chat uniquement**
(2FA éventuelle gérée par le login Chat habituel). La décision est un POST
authentifié Bearer + en-tête custom + contrôle d'Origin (anti-CSRF), la
requête de consentement est à usage unique côté Chat, et Chat ne signe une
assertion que pour un callback présent dans son allowlist exacte
`QUANTUM_MCP_ALLOWED_CALLBACKS`.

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
| `wiki.article_read` / `wiki.categories_list` / `wiki.comments_list` / `wiki.article_history` / `wiki.media_list` / `wiki.profile_read` / `wiki.quiz_get` | `quantum:wiki:read` | Lecture structurée Wiki-AI via le compte lié (RLS) : article publié, catégories, commentaires non masqués, historique métadonnées (jamais `reviewed_at`), médias publics (jamais owner/storage_path), profil public (jamais e-mail/banned), quiz sans bonnes réponses. Sans liaison : `wiki_not_linked` |
| `wiki.favorites_list` / `wiki.quiz_submit` `{approved:true}` | `quantum:wiki:write` | Favoris publiés du compte lié (lecture seule) ; soumission quiz approuvée (points première tentative) |
| `wiki.link_start` `{approved:true}` | `quantum:wiki:write` | Lien opérateur à usage unique (10 min) vers `/wiki/link` pour lier/délier le compte Wiki-AI autorisé ; mot de passe saisi par l'opérateur sur la page, jamais en argument/chat. Catalogue complet : `tools/list` + `ecosystem.guide` (70 outils, guide v1.7.1) |

Résultats : `content` texte JSON + `structuredContent` ; échec amont →
`isError: true` avec message générique (aucun détail interne fuité). Scope
manquant → erreur JSON-RPC `-32003`. Arguments validés strictement contre
l'`inputSchema` de chaque outil (types exacts sans coercition, bornes,
`additionalProperties: false`) → `-32602` sinon.

## Limites honnêtes

- Le store fichier est **mono-hôte** : sur serverless/multi-instance sans
  Upstash, usage unique et révocation ne valent que par instance. C'est
  pourquoi la production Vercel/Render sans Upstash (ou disque persistant
  explicite) est désormais **refusée au démarrage** plutôt que dégradée en
  silence ; il ne reste d'éphémère que le preview et l'échappatoire
  `QUANTUM_MCP_ALLOW_EPHEMERAL_STORE=1`.
- Les rate limits sans Upstash sont par instance ; derrière un proxy,
  `QUANTUM_MCP_TRUST_PROXY=1` est requis pour limiter par vraie IP cliente
  (sinon tout le monde partage le seau de l'IP du proxy).
- Rotation refresh **stricte, sans délai de grâce** : un client qui rejoue
  son ancien refresh (retry réseau après réponse perdue, refresh parallèles)
  déclenche la détection de réutilisation et doit se reconnecter.
- **Changement cassant** vs l'ancien stateless : les anciens `client_id`
  (sans expiration), codes et tokens (sans famille dans le store) sont
  rejetés ; les clients se réenregistrent et les utilisateurs réautorisent.
  `scope` absent à `/authorize` n'accorde plus tout : `invalid_scope`.
- Le secret de pont est symétrique : quiconque le détient (donc chaque
  service) peut forger requêtes et assertions. Il doit être distinct de
  `QUANTUM_MCP_SECRET` (refusé si identique), rotaté en cas de doute, et ne
  jamais transiter par le navigateur (seules les assertions courtes y
  passent, en POST).
- Le consentement dépend de Quantum Chat (Render gratuit : réveil ~50 s
  possible avant l'affichage de la page). « Tout refuser » exige aussi une
  session Chat connectée (décision authentifiée).
- `chat.models` est une liste statique connue, pas un appel live au catalogue.

## Structure

```
server/
├── api/index.js     handler Vercel (toutes les routes réécrites ici)
├── local.js         serveur local (npm start)
├── src/app.js       OAuth 2.1 + pont Chat + MCP
├── src/store.js     store persistant (fichier / Upstash REST / mémoire)
├── src/rate-limit.js rate limits par fenêtre fixe
├── src/tokens.js    signature HMAC, PKCE S256
├── src/tools.js     outils lecture seule + scopes + validation d'arguments
├── data/            skills-index.json ; oauth-store.json (gitignoré)
├── test/            node --test (assertion Chat simulée, mock GitHub/health, suite sécurité)
├── vercel.json      rewrites + includeFiles data/**
└── package.json     zéro dépendance
```
