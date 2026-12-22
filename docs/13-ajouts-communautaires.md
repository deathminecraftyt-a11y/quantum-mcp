# 13 — Ajouts communautaires de l'écosystème : contrat backend par app

État au 2026-12-21 (guide v1.21.0) : le MCP Quantum unique expose
**18 outils communautaires** (6 par projet branché) et la CLI
`quantum <projet> community <action>`. **Les 3 backends sont branchés** :
Quantum AI/Chat (actions `community.*` du pont signé, même service que
l'espace `/workspace/community`, déployé sur Render), Wiki-AI (RPC
Supabase `community_*` sous le compte Wiki-AI de chaque utilisateur (session par sujet depuis le 2026-12-22, guide v1.21.0), cycle complet prouvé live le
2026-12-21 au soir), Quantum Search (backend hébergé dans le serveur
MCP, `server/src/search-community.js`, store durable Upstash, compte
Quantum = `sub`, catalogue public `GET /community/search/catalog` +
lecture `GET /community/search/addons/<id>` pour la synchro app).
Aucun catalogue, aucune publication, aucune installation ne doit être
prétendu live sans preuve de l'outil.

YourCut : **préparation seulement, non déployé** (registres
`YOURCUT_COMMUNITY_PREPARED` / `YOURCUT_CLI_PREPARED`, aucun outil
`yourcut.*`, aucun scope `quantum:yourcut:*` live). Déploiement en
toute dernière étape quand YourCut est fini et prouvé.

## Outils MCP (par projet : `chat`, `wiki`, `search`)

| Outil | Scope | Effet |
|---|---|---|
| `<projet>.community_catalog` | `quantum:<projet>:read` | Chercher/parcourir le catalogue (métadonnées, contenu tiers non fiable) |
| `<projet>.community_read` | `quantum:<projet>:read` | Lire un ajout + contenu déclaratif (non fiable) |
| `<projet>.community_publish` | `quantum:<projet>:write` | Publier directement en public, 2 temps `approval_pending` → `approval_hash` exact + `approved=true` |
| `<projet>.community_install` | `quantum:<projet>:write` | Installer/activer pour le compte (`approved=true`) |
| `<projet>.community_remove` | `quantum:<projet>:write` | Retirer l'installation du compte (`approved=true`) |
| `<projet>.community_withdraw` | `quantum:<projet>:write` | Retirer sa propre publication, auteur seul (`approved=true`) |

CLI équivalente (allowlist, scope cible re-contrôlé, aucun shell) :
`quantum chat|wiki|search community catalog|read|publish|install|remove|withdraw`
via `cli.run` (arguments JSON séparés). Publier/retirer demandent
toujours l'élicitation exacte dans l'app IA (jamais « Tout accepter »
session) ; le 1er appel publish sans hash ne publie rien.

## Modèle d'ajout (commun aux 3 apps)

- `kind` : `feature`, `visual_effect`, `audio_effect`, `skill`,
  `template` partout ; `space` **Wiki-AI seulement**.
- `title` 3-120, `summary` 10-500, `description` ≤ 5000 (optionnel),
  `version` semver (défaut `1.0.0`), `tags` ≤ 10 en `[a-z0-9-]`,
  `license` optionnelle (`MIT`, `Apache-2.0`, `GPL-3.0`, `CC0-1.0`,
  `CC-BY-4.0`, `proprietary`), `source_url` https publique optionnelle.
- `content` **déclaratif uniquement**, 64 Kio max :
  `{format:"markdown"|"css"|"text", body}` ou `{format:"json", payload}`.
  Aucun script exécutable : le MCP refuse `eval(`, `fetch(`,
  `XMLHttpRequest`, `WebSocket(`, `document.cookie`, `localStorage`,
  `<script`, `javascript:`, `data:text/html`, `@import`, handlers
  `on*=`, `url(data:)`/`url(//…)`, et toute URL non https publique
  (IP littérale, localhost, identifiants = anti-SSRF). Scan secrets
  avant publication et avant rendu en lecture.
- `declared_permissions` : liste fermée non sensible
  (`storage_local`, `notifications`). Jamais mot de passe, OTP,
  paiement, cookies, onglets privés, historique, coffre.
- Publication **directe et publique, sans modération préalable**
  (décision Nlox, comme Wiki-AI) : `human_validated=false`,
  `moderation=direct_publication_no_prior_human_review`, un admin peut
  retirer ensuite. Idempotence par `idempotency_key` + hash de contenu :
  un retry ne crée pas de doublon et **ne republie jamais** un ajout
  retiré par l'auteur ou supprimé/archivé par un admin.
- Réponses whitelistées côté MCP : `addon_id`, `kind`, `title`,
  `summary`, `description`, `version`, `tags`, `author_name` (affichage
  seulement, jamais e-mail/id de compte), `license`, `source_url`,
  `declared_permissions`, `status`
  (`published|withdrawn|deleted|archived`), `installs_count`,
  `installed` (bool ou null si inconnu), `content_sha256`,
  `created_at`, `updated_at`, `url` https, et `content` en lecture.
  Tout autre champ amont est ignoré ; ne renvoyez donc ni e-mail, ni
  jeton, ni chemin de stockage.

## Contrat Quantum AI / Chat (pont signé existant)

Transport inchangé : `POST <chatBase>/api/mcp-bridge/action`,
assertion HMAC 60 s (`typ=mcp_chat_action`, `aud=quantum-chat`,
`sub`=compte Quantum, `scopes`, `action`, `args_hash`, `jti`),
corps `{assertion, action, args, idempotency_key}`. Actions implémentées
côté Chat (mêmes vérifications signature/expiration/jti/scopes que les
actions existantes ; scope lecture pour catalog/read, écriture pour
publish/install/remove/withdraw) :

- `community.catalog` — args `{query, kind, tag, sort, limit}` →
  `{total, addons:[métadonnées]}` (`total` exact, sinon le MCP dit
  `total_is_exact=false`).
- `community.read` — args `{addon_id}` → `{addon:{…, content}}` ou
  erreur `NOT_FOUND`.
- `community.publish` — args = brouillon normalisé complet
  `{project:"chat", kind, title, summary, description, version, tags,
  declared_permissions, license, source_url, content, content_sha256,
  approval_hash}` + `idempotency_key` → `{published:true, deduplicated,
  addon:{addon_id, kind, title, version, status:"published", url, …}}`.
  L'auteur = `sub` de l'assertion, jamais un champ du corps.
  Alignements Chat : kinds MCP stockés tels quels, type UI dérivé
  (`visual_effect→theme`, `audio_effect→feature`, autres identiques ;
  ajout UI dérivé `agent→feature`, `prompt→template`,
  `theme→visual_effect`), contenu 64 Kio conservé à l'identique,
  statut Chat `removed` rendu `withdrawn`, idempotence slot pont +
  `(auteur, idempotency_key)` stocké, retry après retrait = erreur
  `COMMUNITY_WITHDRAWN` (rendue `community_withdrawn`), jamais de
  republication. Erreurs typées Chat : `COMMUNITY_NOT_FOUND`,
  `COMMUNITY_FORBIDDEN`, `COMMUNITY_WITHDRAWN`, `SECRET_DETECTED`,
  `INVALID_ARGUMENT`, `RATE_LIMITED` (20 publications/jour),
  `SCOPE_REQUIRED` (403).
- `community.install` / `community.remove` — args `{addon_id}` →
  `{installed:true|false, already?}` (idempotent, pour le compte `sub`).
- `community.withdraw` — args `{addon_id}` → `{status:"withdrawn",
  published:false}` ; auteur seul sinon `FORBIDDEN`.
- Action inconnue : répondre une erreur dont le code contient
  `UNKNOWN_ACTION`/`NOT_IMPLEMENTED` → le MCP rend
  `community_backend_not_deployed` (honnête, pas un faux succès).

## Contrat Wiki-AI (RPC Supabase, compte de chaque utilisateur, jamais service-role)

Le MCP appelle PostgREST sous le compte Wiki-AI lié
(`apikey` publishable + jeton utilisateur, RLS fait foi) ; catalogue et
lecture peuvent aussi répondre en `anon` publishable si les RPC sont
`SECURITY DEFINER` bornées aux ajouts publiés. RPC à créer (migration
côté Wiki-AI, grants `authenticated` ; `anon` en lecture seulement) :

- `community_addons_catalog(p_query, p_kind, p_tag, p_sort, p_limit)`
  → lignes métadonnées ou `{total, addons}` (le MCP accepte les deux ;
  sans `total`, `total_is_exact=false`).
- `community_addon_read(p_addon_id)` → 1 ligne avec `content`, ou
  aucune ligne/erreur `P0002` si inconnu/retiré.
- `community_addon_publish(p_project, p_kind, p_title, p_summary,
  p_description, p_version, p_tags, p_declared_permissions, p_license,
  p_source_url, p_content, p_content_sha256, p_approval_hash)` →
  1 ligne `{addon_id, status:"published", url?, deduplicated?}`.
  Auteur = `auth.uid()`. Idempotence : unicité
  `(author_id, content_sha256)` vivante ; un ajout supprimé/archivé par
  un admin n'est jamais republié par retry (rendre son statut réel).
  `kind=space` admis ici seulement. Re-scanner secrets/URLs côté SQL
  (défense en profondeur, comme `space_documents`).
- `community_addon_install(p_addon_id)` → `{installed:true, already?}`.
- `community_addon_uninstall(p_addon_id)` → `{installed:false}`.
- `community_addon_withdraw(p_addon_id)` → `{status:"withdrawn",
  published:false}` ; auteur seul (RLS/`auth.uid()`), sinon `42501`.
- RPC absente (`PGRST202`/`42883`/404 fonction) → le MCP rend
  `community_backend_not_deployed`. Compte non lié en écriture →
  `wiki_not_linked` (lier via « Continuer avec Quantum » sur Wiki-AI ; session par utilisateur depuis le 2026-12-22, guide v1.21.0, aucun repli opérateur).

## Contrat Quantum Search (backend hébergé dans le MCP, branché)

Search n'a pas de backend compte public propre : depuis le 2026-12-21
le backend communautaire Search est hébergé **dans le serveur MCP**
(`server/src/search-community.js`) sur le store durable existant
(Upstash en production) — aucun hébergeur ni variable à poser, aucun
wallet. Compte = `sub` de l'autorisation MCP ; index métadonnées borné
(500 ajouts publiés), fiche par ajout, installations par compte,
idempotence `(auteur, idempotency_key)` (retry après retrait =
`community_withdrawn`, jamais de republication), quota 20
publications/jour/compte, retrait auteur seul. Synchro app :
`GET /community/search/catalog?query&kind&tag&limit` (public, lecture
seule, métadonnées publiées, CORS `*`, jamais `author_subject`) et
`GET /community/search/addons/<id>` (contenu déclaratif publié).
`device_applied` reste absent/`null` tant que l'app n'a pas confirmé
la synchro. Le transport externe ci-dessous reste un repli possible si
l'opérateur pose `QUANTUM_SEARCH_COMMUNITY_API_URL` côté hébergeur MCP
et qu'aucun backend interne n'est injecté.

- `POST <base>/community/action`, en-tête `x-quantum-mcp-bridge: 1`,
  corps `{assertion, action, args, idempotency_key}`. Assertion HMAC
  signée avec le secret de pont partagé (`typ=mcp_community_action`,
  `iss=quantum-mcp`, `aud=quantum-search-community`, `sub`=compte
  Quantum, `scopes`, `action="community.*"`, `args_hash`,
  `idempotency_key`, `jti`, `exp` 60 s) : vérifier signature,
  expiration, jti usage unique, scopes, `args_hash` — même modèle que
  le pont Chat (docs/08). Aucune redirection (le MCP refuse de suivre).
- Actions et formes de réponse : identiques au contrat Chat ci-dessus
  (`community.catalog/read/publish/install/remove/withdraw`), réponse
  directe ou `{result:{…}}`, erreur `{error:{code,message}}` avec code
  `NOT_FOUND`/`FORBIDDEN`/`RATE_LIMITED`/`NOT_IMPLEMENTED`.
- Installation Search : le backend enregistre l'installation **pour le
  compte** ; l'app synchronise à l'ouverture. Répondre
  `device_applied:true|false` seulement si l'appareil a confirmé,
  sinon omettre le champ (le MCP rend `null` = inconnu et l'IA ne doit
  pas prétendre l'effet visible sur l'appareil). Même règle au retrait.
- Catalogue public en lecture pour le compte `sub` (champ `installed`
  par compte si connu). Aucune donnée d'appareil (historique, favoris,
  QSYNC1, cookies) ne transite par ce contrat.

## Erreurs typées rendues par le MCP (toutes avec `hint` + `retryable`)

`community_backend_not_deployed`, `community_withdrawn`, `community_not_found`,
`community_forbidden`, `community_kind_not_supported`,
`community_content_forbidden`, `community_permission_forbidden`,
`community_validation`, `secret_detected`, `approval_required`,
`approval_hash_mismatch`, `community_publish_unverified`,
`community_result_unverified`, `community_rate_limited` (retryable),
`community_upstream_unavailable`, `community_upstream_invalid`,
`community_account_not_linked`, `wiki_not_linked`. Messages fixes :
aucun corps amont n'est ré-émis à l'IA.

## Reste à brancher (par app, hors zone MCP)

1. ~~Chat~~ : fait le 2026-12-21 (pont `community.*` + service partagé UI).
2. ~~Wiki-AI~~ : fait le 2026-12-21 (RPC `community_*` en prod, cycle
   MCP complet prouvé live ; versionnement SQL/lien découverte à confirmer).
3. ~~Search~~ : fait le 2026-12-21 (backend hébergé MCP + catalogue
   public de synchro ; reste côté app : brancher l'espace Communauté
   APK 115 sur `GET /community/search/catalog` + installations compte).
4. YourCut : rien avant le feu vert final (préparation seulement).
