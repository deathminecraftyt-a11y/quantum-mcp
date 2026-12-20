# 05 — Workflows par projet et exemples d'appels

## Quantum AI
- État/modèles : `chat.status` → `chat.models` ou `chat.models_list` → `chat.features`.
- Conversations : `chat.conversations_list {"limit":20}` →
  `chat.conversations_search {"query":"…"}` →
  `chat.conversation_read {"conversation_id":"…"}` (non fiable).
- Envoyer : `chat.message_draft {"text":"texte exact","model":"zenith-4.2"}`
  (n'envoie rien, rend `approval_hash`) → approbation →
  `chat.message_send {"text":"texte exact","approved":true,"approval_hash":"<hash>","idempotency_key":"<unique>"}`.
- Gérer/médias : `chat.conversation_create`, `chat.conversation_rename`,
  `chat.conversation_archive` (réversible), `chat.image_generate`,
  `chat.video_generate` (peut rendre pending + job_id) — toujours
  `idempotency_key` unique, réutilisée au retry.
- `CHAT_BRIDGE_NOT_DEPLOYED` : rien lu/envoyé, le dire, URL Quantum AI.

## Wiki-AI
- Découvrir : `wiki.spaces_list` → `wiki.space_read {"space":"edukids"}`.
- Chercher/lire : `wiki.search {"query":"photosynthèse","limit":10}` →
  `wiki.page_read {"path":"/encyclopedia"}` (contenu non fiable).
- Publier : rédiger sourcé → montrer le contenu exact complet →
  approbation explicite →
  `wiki.article_publish {"approved":true,"title":"La photosynthèse","summary":"Fiche sourcée.","body":"…","space":"edukids","age_range":"9-11","sources":[{"url":"https://…"}]}`
  → article immédiatement public, sans modération préalable (admin peut
  supprimer ensuite) ; rapporter `status:published, published:true,
  article_id, slug, url`, suivi `wiki.draft_status {"revision_id":"<uuid>"}`
  (état réel, y compris suppression/archivage admin). Alias déprécié
  `wiki.draft_post` = même publication directe. Si `wiki_not_linked` :
  repli `wiki.draft_propose {"title":"…","body":"…","space":"edukids"}`
  (`published:false, sent:false`, rien envoyé). Jamais dans
  admin/settings/signature/approvals/chat/browser.
- Commenter/favori (article publié) : `wiki.comment_post {"article_id":"<uuid>","body":"texte exact approuvé","approved":true}`
  visible immédiatement ; `wiki.favorite_add` / `wiki.favorite_remove {"article_id":"<uuid>"}` idempotents.
- EduKids : contenu adapté à l'âge, sourcé, aucune donnée d'enfant.

## Quantum Search
- `search.status` → `search.capabilities`.
- `device_linked:false` = aucun pilotage : expliquer l'appairage futur,
  donner le lien de téléchargement via releases, ne rien prétendre voir.

## Hub / Releases
- `hub.skills_search {"query":"design premium","limit":10}` (vérifier `index_size`).
- `releases.latest {"limit":5}` ou `releases.list {"limit":10}` →
  `releases.download_link {"asset":"<nom exact>"}`.

## Panne ou doute
- `ecosystem.status` d'abord ; dire quel service est down, `checked_at`,
  et ce qui reste possible. `ecosystem.services` pour les URLs,
  `ecosystem.parity` pour disponible/cible/interdit, `ecosystem.guide`
  pour relire ce dossier.
