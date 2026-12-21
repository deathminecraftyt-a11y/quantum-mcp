# 08 — Pont d'écriture Quantum AI (MCP → Quantum Chat)

Lot 2026-12-20 : écriture réelle Quantum AI via MCP. Côté MCP : **fait et
testé** (`server/src/chat-write.js`, `server/test/chat-write.test.js`).
Côté Quantum Chat : **à déployer** (endpoint ci-dessous) — tant qu'il ne
répond pas, les outils renvoient l'erreur typée `CHAT_BRIDGE_NOT_DEPLOYED`
et rien n'est envoyé ni modifié. Ne jamais prétendre le contraire.

## Outils MCP (scopes)

| Outil | Scope | Action pont |
|---|---|---|
| `chat.conversations_list` | `quantum:chat:read` | `conversations.list` |
| `chat.conversations_search` | `quantum:chat:read` | `conversations.search` |
| `chat.conversation_read` | `quantum:chat:read` | `conversations.read` |
| `chat.conversation_create` | `quantum:chat:write` | `conversations.create` |
| `chat.conversation_rename` | `quantum:chat:write` | `conversations.rename` |
| `chat.conversation_archive` | `quantum:chat:write` | `conversations.archive` |
| `chat.message_draft` | `quantum:chat:write` | — (local, aucun envoi) |
| `chat.message_send` | `quantum:chat:write` | `message.send` |
| `chat.image_generate` | `quantum:chat:write` | `image.generate` |
| `chat.video_generate` | `quantum:chat:write` | `video.generate` |
| `chat.image_status` | `quantum:chat:read` | `image.status` |
| `chat.video_status` | `quantum:chat:read` | `video.status` |
| `ecosystem.whoami` | `quantum:ecosystem:read` (+ `quantum:chat:read` pour l'identité) | `account.whoami` |
| `chat.models_list` | `quantum:chat:read` | `models.list` |

`quantum:full` couvre tout ; `quantum:chat:write` inclut la lecture chat.
Envoi : `chat.message_draft` produit `approval_hash` (SHA-256 du payload
exact texte+modèle+effort+conversation) ; l'IA montre le brouillon, attend
l'approbation explicite, puis `chat.message_send` avec `approved=true`, le
même hash (texte modifié = refus avant amont) et une `idempotency_key`
unique (même clé au retry = pas de doublon). Secrets détectés dans
texte/titre/prompt = refus `SECRET_DETECTED` avant amont.

## Contrat serveur Quantum Chat à implémenter

`POST /api/mcp-bridge/action`, en-tête `x-quantum-mcp-bridge: 1`,
corps JSON `{ assertion, action, args, idempotency_key }`.

Assertion : `base64url(JSON).base64url(HMAC-SHA256)` avec
`QUANTUM_MCP_BRIDGE_SECRET` (déjà partagé, même format que
`api/server/routes/mcpBridge.js`). Claims : `typ=mcp_chat_action`,
`iss=quantum-mcp`, `aud=quantum-chat`, `sub` = id du compte Quantum lié au
consentement, `scopes`, `action`, `args_hash` = SHA-256 hex de
`JSON.stringify(args)`, `idempotency_key`, `jti`, `iat`, `exp` (60 s).

Vérifications obligatoires côté Chat, dans l'ordre, fail-closed :
1. Secret configuré (≥ 32) sinon 503 ; signature + `typ/iss/aud/exp` (skew 60 s).
2. `jti` usage unique (store partagé Mongo/Redis, TTL ≥ 2 min) sinon 401.
3. `args_hash` recalculé sur les args reçus, égalité temps constant.
4. Scope requis présent dans `scopes` (`quantum:chat:read` pour
   list/search/read, `image.status`/`video.status`, `account.whoami` et
   `models.list`,
   `quantum:chat:write` ou `quantum:full` pour le reste ; write/full
   incluent read)
   sinon 403. Le MCP a déjà filtré, Chat revérifie (défense en profondeur).
5. `sub` = utilisateur existant et actif ; toutes les requêtes DB scopées
   à cet utilisateur (jamais d'id d'un autre compte : introuvable = erreur
   typée `NOT_FOUND`, pas de fuite d'existence).
6. Idempotence écriture : `(sub, action, idempotency_key)` déjà vu →
   renvoyer le résultat stocké sans ré-exécuter (TTL ≥ 24 h).
7. Journal d'audit : action, sub hashé, résultat, durée — jamais le texte
   des messages, jamais de secret.

Mapping actions → API interne Quantum Chat (LibreChat) :
- `conversations.list {limit, archived}` → liste conversations de `sub`.
- `conversations.search {query, limit}` → recherche titres/contenu de `sub`.
- `conversations.read {conversation_id}` → conversation + derniers messages.
- `conversations.create {title, model}` → créer (modèles maison Nano,
  Zénith 4.2, K3 Pro, Ultra, Astra ; effort Normal/Ultra/Max à l'envoi).
- `conversations.rename {conversation_id, title}` → `POST /api/convos/update`.
- `conversations.archive {conversation_id, archived}` → `POST /api/convos/archive`.
- `message.send {conversation_id|null, model, effort, text}` → génération
  chat au nom de `sub` (même pipeline que l'UI, quotas du compte), réponse
  `{conversationId, messageId, reply}`.
- `image.generate {prompt, conversation_id}` → photo Cloudflare/Pollinations,
  réponse `{url https, status}` ou `{job_id, status:pending}`.
- `video.generate {prompt, conversation_id}` → vidéo Agnes 720p, idem.
- `image.status {job_id}` / `video.status {job_id}` → statut du job média
  **du compte `sub` uniquement** (job d'un autre compte ou inconnu =
  erreur typée `NOT_FOUND`, sans fuite d'existence), réponse
  `{job_id, status, url https|null, progress 0-100|null, error|null,
  conversationId?, messageId?}` avec `status` ∈
  `pending|running|ready|failed|error|cancelled` (le MCP minuscule et
  whitelist ; `url` non-https = réponse invalide refusée). Lecture seule :
  aucune idempotency_key, ne régénère rien. Tant que Chat n'implémente pas
  ces actions, le MCP rend l'erreur typée du pont — jamais un faux statut,
  et l'IA rapporte `pending + job_id` sans relancer la génération.

- `account.whoami {}` → identité du compte `sub` uniquement, réponse
  `{account:{id, name, username, email, role, roles, created_at}}`
  (champs absents = null ; jamais mot de passe, session, clé ni jeton).
  Lecture seule. Côté MCP, `ecosystem.whoami` n'appelle cette action que
  si `quantum:chat:read` est accordé ; sinon/pont absent, repli honnête
  `account=null, identity_source=mcp_token_only` (sujet/scopes/client).
- `models.list {}` → modèles réellement disponibles pour `sub`, réponse
  `{models:[{id, name?, default?, endpoint?}]}` ou map endpoint→liste.
  Lecture seule. Côté MCP, `chat.models_list` l'essaie d'abord
  (`source=quantum_chat_bridge, upstream_available=true`) ; échec/vide =
  repli catalogue statique signalé + `bridge_error`, jamais fausse liste live.

Réponses : JSON borné, champs whitelistés côté MCP (le MCP assainit et
tronque ; contenu marqué non fiable). Erreur métier : HTTP 200 ou 4xx avec
`{error:{code:"MAJUSCULES", message:"actionnable"}}` ; 401/403 = refus
pont, 429 = rate-limit, 404/405/501 réservés à « pont non déployé ».

Interdits inchangés : mot de passe, 2FA, clés API, paiement, suppression de
compte — jamais via MCP, même avec `quantum:full`.
