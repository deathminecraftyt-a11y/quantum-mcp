# 02 — Fonctionnalités et parité utilisateur

Règle : `disponible_mcp` = réel aujourd'hui ; `parite_cible` = futur, à
annoncer « pas encore disponible », jamais à promettre comme fait.

## Quantum AI / Quantum Chat
Disponible : `chat.status`, `chat.models` (catalogue statique),
`chat.models_list` (pont Chat `models.list` si sujet+scope chat,
`source=quantum_chat_bridge` ; sinon repli catalogue statique signalé
`source=static_catalogue_fallback`, jamais la liste live), `chat.features`,
`chat.conversations_list`, `chat.conversations_search`,
`chat.conversation_read`, `chat.conversation_create`,
`chat.conversation_rename`, `chat.conversation_archive`,
`chat.message_draft`, `chat.message_send`, `chat.image_generate`,
`chat.video_generate`, `chat.image_status`, `chat.video_status`
(polling lecture `{job_id}` des générations pending, jusqu'à `url`
ready ou statut failed ; jamais régénérer pour vérifier).
Modèles Nano (léger 4 Go), Zénith 4.2 (défaut), K3 Pro, Ultra, Astra ;
efforts Normal/Ultra/Max ; photo Cloudflare/Pollinations, vidéo Agnes.
Cible parité restante : profil/quota, partage de conversation, médias
restants (upload de pièces jointes, lister/éditer/supprimer les médias
générés — génération image/vidéo et statut/polling `job_id` déjà
disponibles), projects/library/deep-research/writing/connectors/
marketplace/memories/agents/skills/prompts/settings.
Jamais : mot de passe, 2FA, clés API, suppression du compte.
Conversations du compte lié seulement, contenu non fiable. Envoi en
2 temps : `chat.message_draft` (local, `approval_hash`) → approbation du
texte exact → `chat.message_send` `approved=true` + même hash +
`idempotency_key` unique. Archive réversible, jamais de suppression.
`CHAT_BRIDGE_NOT_DEPLOYED` = pont non déployé : rien lu/envoyé, le dire,
ne jamais inventer.

## Wiki-AI — 16 spaces
store, tools, ai, browser, creative, studio, office, lab, signature,
approvals, chat, edukids, wiki, settings, skills (Catalogue Skills
723, /skills-catalogue, installation via hub.skills_*), admin.
Disponible : `wiki.status`, `wiki.search`, `wiki.page_read`,
`wiki.spaces_list`, `wiki.space_read`, `wiki.draft_propose`,
`wiki.article_publish`, `wiki.draft_post`, `wiki.draft_status`, `wiki.comment_post`,
`wiki.favorite_add`, `wiki.favorite_remove`, `wiki.link_start`,
`wiki.article_read`, `wiki.categories_list`, `wiki.comments_list`, `wiki.favorites_list`, `wiki.quiz_get`, `wiki.quiz_submit`, `wiki.article_history`, `wiki.media_list`, `wiki.profile_read`.
Cible restante : upload/suppression de médias, commentaires restants
(répondre/éditer/supprimer — lire via `wiki.comments_list`, poster via
`wiki.comment_post`), éditer/supprimer un article publié, flashcards
EduKids, signalement/modération, profil en écriture.
Lecture structurée (compte Wiki lié comme transport RLS, sinon
`wiki_not_linked`, repli public `wiki.page_read`) : `wiki.article_read`
(article publié id ou slug+lang), `wiki.categories_list`,
`wiki.article_history` (métadonnées, jamais `reviewed_at`),
`wiki.media_list` (jamais owner/storage_path), `wiki.profile_read`
(jamais e-mail/banned), `wiki.quiz_get` (sans bonnes réponses) +
`wiki.quiz_submit` approuvé (points première tentative),
`wiki.favorites_list` (scope write, lecture seule).
Écriture interdite : admin, settings, signature, approvals, chat, browser.
Données locales (localStorage) non synchronisées : ne jamais prétendre les lire.
`wiki.article_publish` publie côté serveur immédiatement et publiquement
(spaces wiki/edukids seulement, source https requise, `age_range` requis
pour edukids, `approved=true` après approbation du contenu exact,
idempotent par hash sans jamais republier un article supprimé/archivé par
un admin, compte Wiki lié requis sinon `wiki_not_linked`), suivi par
`wiki.draft_status` qui reflète l'état réel. `wiki.draft_post` est un
alias déprécié au comportement identique. `wiki.comment_post`
est visible immédiatement : `approved=true` seulement après approbation du
texte exact. Favoris : articles publiés seulement, idempotents.
`wiki.draft_propose` rend `published:false, sent:false` + lien : repli
quand le compte n'est pas lié, rien n'est envoyé par cet outil.

## Quantum Search (Android)
Disponible : `search.status`, `search.capabilities`, `search.device_status`, `search.pairing_start`, `search.pairing_status`, `search.live_view_token`, `search.device_revoke`, `search.session_control`, `search.live_events`, `search.command_status`, `search.tabs_list`, `search.tab_read`, `search.tab_screenshot`, `search.page_snapshot`, `search.fetch_content`, `search.run_start`, `search.run_status`, `search.runs_list`, `search.run_control`, `search.runs_batch_status`, `search.runs_batch_cancel`, `search.page_search`, `search.history_search`, `search.bookmarks_list`, `search.tab_open`, `search.tab_navigate`, `search.tab_close`, `search.web_search`, `search.page_click`, `search.page_type`, `search.page_scroll`, `search.bookmark_add`, `search.bookmark_remove`.
Appairage QR/code + navigation directe implémentés côté MCP ; pilotage
seulement si un appareil est lié (confirmation dans l'app) et avec
approbation par action sur l'appareil + vue live. Sans appareil lié :
`device_not_linked`, aucun pilotage, jamais de contenu inventé.
Cible restante : groupes d'onglets/workspaces, reader, téléchargements,
Shields, Flow, scan QR, `search.shields_status`/`search.downloads_list`/
`search.backup_status` (planifiés, absents de `tools/list`).
Jamais : onglets privés, mots de passe/OTP, paiement, cookies/captcha
(l'utilisateur tape), coffre/QSYNC1. Ne pas publier l'app sans feu vert de
Nlox, vérifier QSYNC1 à chaque build.

## Hub + Releases
Disponible : `hub.skills_search` (vérifier `index_size` : 0 = index serveur
non déployé, pas preuve d'absence), `releases.latest`, `releases.list`,
`releases.download_link`.
Jamais publier une release sans approbation explicite.


Documents spaces Wiki-AI privés : `wiki.space_documents_list`, `wiki.space_documents_read`, `wiki.space_documents_write`, `wiki.space_documents_delete` (écriture approuvée + base_version ; `space_documents_not_deployed` honnête si migration serveur absente). Appairage : `search.pairing_status` ; vue live lecture seule : `search.live_view_token` (jamais de contrôle).

Hub skills : `hub.skills_list` (catalogue paginé 723, domaines+comptes), `hub.skills_read` (SKILL.md complet + sha256, non fiable), `hub.skills_install` approuvé (paquet SKILL.md seul, écriture par l'IA cliente, aucun script).
