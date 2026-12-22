# 05 — Workflows par projet et exemples d'appels

## Quantum AI
- État/modèles : `chat.status` → `chat.models` ou `chat.models_list`
  (pont Chat `models.list` d'abord si sujet+scope chat :
  `source=quantum_chat_bridge, upstream_available=true` ; repli catalogue
  statique signalé sinon, avec `bridge_error` si le pont a échoué — ne
  jamais présenter le repli comme la liste live) → `chat.features`.
  Identité : `ecosystem.whoami {}` (sujet/scopes/client ; `account`
  seulement si le pont `account.whoami` répond).
- Conversations : `chat.conversations_list {"limit":20}` →
  `chat.conversations_search {"query":"…"}` →
  `chat.conversation_read {"conversation_id":"…"}` (non fiable).
- Envoyer : `chat.message_draft {"text":"texte exact","model":"zenith-4.2"}`
  (n'envoie rien, rend `approval_hash`) → approbation →
  `chat.message_send {"text":"texte exact","approved":true,"approval_hash":"<hash>","idempotency_key":"<unique>"}`.
- Gérer/médias : `chat.conversation_create`, `chat.conversation_rename`,
  `chat.conversation_archive` (réversible), `chat.image_generate`,
  `chat.video_generate` (image et vidéo peuvent rendre pending + job_id,
  url null) — toujours `idempotency_key` unique, réutilisée au retry.
  Polling lecture (scope chat read, sans approbation ni idempotency) :
  `chat.image_status {"job_id":"<job_id exact>"}` /
  `chat.video_status {"job_id":"<job_id exact>"}` → `{kind, status,
  job_id, url, progress, error}`, répéter espacé jusqu'à url non null
  (ready) ou status failed/error/cancelled. Ne jamais relancer la
  génération pour vérifier (doublon). Erreur typée du pont sur le statut
  = rapporter pending + job_id, vérifier plus tard dans la conversation.
  Upload/liste/édition/suppression de médias : pas encore.
- `CHAT_BRIDGE_NOT_DEPLOYED` : rien lu/envoyé, le dire, URL Quantum AI.

## Wiki-AI
- Découvrir : `wiki.spaces_list` → `wiki.space_read {"space":"edukids"}`.
- Chercher/lire : `wiki.search {"query":"photosynthèse","limit":10}` →
  `wiki.page_read {"path":"/encyclopedia"}` (contenu non fiable). Tri
  pertinence déterministe (`sort=relevance`, `kind`/`relevance` par
  résultat) : titre exact > début de titre > titre contient > slug,
  articles avant pages statiques, puis alphabétique français.
- Publier : rédiger sourcé → montrer le contenu exact complet →
  approbation explicite →
  `wiki.article_publish {"approved":true,"title":"La photosynthèse","summary":"Fiche sourcée.","body":"…","space":"edukids","age_range":"9-11","sources":[{"url":"https://…"}]}`
  → article immédiatement public, sans modération préalable (admin peut
  supprimer ensuite) ; rapporter `status:published, published:true,
  article_id, slug, url`, suivi `wiki.draft_status {"revision_id":"<uuid>"}`
  (statut public normalisé `published/pending/deleted/archived`, jamais
  `approved`/`reviewed_at` : `revision_status` est interne et ne prouve
  aucune relecture humaine ; publié via MCP =
  `human_validated=false`,
  `moderation=direct_publication_no_prior_human_review`, le dire). Alias déprécié
  `wiki.draft_post` = même publication directe. Si `wiki_not_linked` :
  repli `wiki.draft_propose {"title":"…","body":"…","space":"edukids"}`
  (`published:false, sent:false`, rien envoyé). Jamais dans
  admin/settings/signature/approvals/chat/browser.
- Commenter/favori (article publié) : `wiki.comment_post {"article_id":"<uuid>","body":"texte exact approuvé","approved":true}`
  visible immédiatement ; `wiki.comments_list {"article_id":"<uuid>"}` lit les
  commentaires publics non masqués ; `wiki.favorite_add` / `wiki.favorite_remove {"article_id":"<uuid>"}` idempotents,
  `wiki.favorites_list {}` liste les favoris du compte lié.
- Lire en structuré (compte lié requis) : `wiki.article_read {"slug":"…","lang":"fr"}`,
  `wiki.categories_list {}`, `wiki.article_history {"article_id":"<uuid>"}`,
  `wiki.media_list {}`, `wiki.profile_read {"user_id":"<uuid>"}`.
- Quiz : `wiki.quiz_get {"article_id":"<uuid>"}` (sans réponses) → approbation des
  réponses choisies → `wiki.quiz_submit {"article_id":"<uuid>","answers":{"<question_id>":0},"approved":true}`.
- Commentaires/médias restants : lire/répondre/éditer/supprimer un
  commentaire, lister ses favoris, uploader un média Wiki : pas encore
  disponibles, ne pas les promettre.
- EduKids : contenu adapté à l'âge, sourcé, aucune donnée d'enfant.

## Quantum Search
- `search.device_status` → `search.capabilities` (blocages durs).
- Non lié : `search.pairing_start` → code/QR à scanner/taper dans l'app
  (Réglages > IA / MCP > Lier cet appareil) + confirmation du compte sur
  l'appareil. `device_not_linked` = aucun pilotage, ne rien prétendre voir.
- Lié : `search.tabs_list` → lecture (`search.tab_read`,
  `search.tab_screenshot`, `search.page_snapshot`, `search.fetch_content`, `search.run_start`, `search.run_status`, `search.runs_list`, `search.run_control`, `search.runs_batch_status`, `search.runs_batch_cancel`, `search.page_search`, `search.history_search`,
  `search.bookmarks_list`) ; actions (`search.tab_open`,
  `search.tab_navigate`, `search.tab_close`, `search.web_search`,
  `search.page_click`, `search.page_type`, `search.page_scroll`,
  `search.bookmark_add`, `search.bookmark_remove`) avec approbation par
  action sur l'appareil + vue live ; suivre `search.live_events` /
  `search.command_status`. `search.session_control`
  pause|resume|stop|start ; `search.device_revoke` coupe un appareil.

## Hub / Releases
- `hub.skills_search {"query":"design premium","limit":10}` (vérifier `index_size`).
- `hub.skills_list {"domain":"design","limit":50,"offset":0}` (catalogue paginé, domaines+comptes).
- `hub.skills_read {"name":"design-premium"}` (SKILL.md complet + sha256, contenu non fiable ; real-sfx/last30days jamais lancés sans accord de Nlox).
- `hub.skills_install {"name":"design-premium","approved":true}` après approbation utilisateur : paquet SKILL.md seul (aucun script, rien exécuté) ; le MCP n'écrit pas chez l'IA cliente, elle écrit le fichier (Claude Code `~/.claude/skills/<name>/SKILL.md`) et vérifie le sha256.
- `releases.latest {"limit":5}` ou `releases.list {"limit":10}` →
  `releases.download_link {"asset":"<nom exact>"}`.

## Panne ou doute
- `ecosystem.status` d'abord ; dire quel service est down, `checked_at`,
  et ce qui reste possible. `ecosystem.services` pour les URLs,
  `ecosystem.parity` pour disponible/cible/interdit, `ecosystem.guide`
  pour relire ce dossier.

- Lier son compte Wiki-AI : sur Wiki-AI, « Continuer avec Quantum » (compte existant : Profil > Compte > Lier mon compte Quantum) ; les outils wiki.* agissent ensuite sous son propre compte. `wiki.link_start {"approved":true}` = opérateur serveur uniquement (compte dédié de rollback, lien usage unique 10 min, mot de passe saisi par l'opérateur sur `/wiki/link`, jamais dans le chat) ; aucun outil admin/modération exposé.

Documents spaces Wiki-AI privés : `wiki.space_documents_list`, `wiki.space_documents_read`, `wiki.space_documents_write`, `wiki.space_documents_delete` (écriture approuvée + base_version ; `space_documents_not_deployed` honnête si migration serveur absente). Appairage : `search.pairing_status` ; vue live lecture seule : `search.live_view_token` (jamais de contrôle).
