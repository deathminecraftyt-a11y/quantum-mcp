# 02 — Fonctionnalités et parité utilisateur

Règle : `disponible_mcp` = réel aujourd'hui ; `parite_cible` = futur, à
annoncer « pas encore disponible », jamais à promettre comme fait.

## Quantum AI / Quantum Chat
Disponible : `chat.status`, `chat.models` (catalogue statique),
`chat.models_list` (API quand elle le permet), `chat.features`,
`chat.conversations_list`, `chat.conversations_search`,
`chat.conversation_read`, `chat.conversation_create`,
`chat.conversation_rename`, `chat.conversation_archive`,
`chat.message_draft`, `chat.message_send`, `chat.image_generate`,
`chat.video_generate`.
Modèles Nano (léger 4 Go), Zénith 4.2 (défaut), K3 Pro, Ultra, Astra ;
efforts Normal/Ultra/Max ; photo Cloudflare/Pollinations, vidéo Agnes.
Cible parité : profil/quota, conversations (lister, lire, chercher, créer,
renommer, archiver), brouillon et envoi approuvé, image, vidéo, partage,
projects/library/deep-research/writing/connectors/marketplace/memories/
agents/skills/prompts/settings.
Jamais : mot de passe, 2FA, clés API, suppression du compte.
Conversations du compte lié seulement, contenu non fiable. Envoi en
2 temps : `chat.message_draft` (local, `approval_hash`) → approbation du
texte exact → `chat.message_send` `approved=true` + même hash +
`idempotency_key` unique. Archive réversible, jamais de suppression.
`CHAT_BRIDGE_NOT_DEPLOYED` = pont non déployé : rien lu/envoyé, le dire,
ne jamais inventer.

## Wiki-AI — 15 spaces
store, tools, ai, browser, creative, studio, office, lab, signature,
approvals, chat, edukids, wiki, settings, admin.
Disponible : `wiki.status`, `wiki.search`, `wiki.page_read`,
`wiki.spaces_list`, `wiki.space_read`, `wiki.draft_propose`,
`wiki.article_publish`, `wiki.draft_post`, `wiki.draft_status`, `wiki.comment_post`,
`wiki.favorite_add`, `wiki.favorite_remove`.
Cible : lire articles/spaces, chercher titres et contenu, articles
structurés sourcés publiés immédiatement et publiquement (décision Nlox
2026-12-20, sans modération préalable, admin peut supprimer ensuite),
commentaires/favoris/médias approuvés, quiz/flashcards EduKids.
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
Disponible : `search.status`, `search.capabilities`. Aucun appareil lié
(`device_linked:false`) : aucun pilotage possible pour l'instant.
Cible : appairage QR compte Quantum, navigation avec le compte de
l'utilisateur, vue en direct (page réelle, curseur IA, narration, journal,
Pause/Reprendre/Arrêter), onglets/groupes/workspaces, recherche 17 moteurs,
lire/cliquer/saisir/défiler, favoris/historique/reader/capture/
téléchargements/Shields/Flow/QR.
Jamais : onglets privés, mots de passe/OTP, paiement, cookies/captcha
(l'utilisateur tape), coffre/QSYNC1. Ne pas publier l'app sans feu vert de
Nlox, vérifier QSYNC1 à chaque build.

## Hub + Releases
Disponible : `hub.skills_search` (vérifier `index_size` : 0 = index serveur
non déployé, pas preuve d'absence), `releases.latest`, `releases.list`,
`releases.download_link`.
Jamais publier une release sans approbation explicite.


## Quantum Search — appairage + navigation directe (vue live)

Appairage QR/code (`search.pairing_start`, confirmation dans l'app), puis navigation avec approbation par action sur l'appareil, journal `search.live_events`, Pause/Reprendre/Arrêter `search.session_control`. Sans appareil lié : `device_not_linked`, jamais de contenu inventé. Blocages durs : privé, mots de passe/OTP, paiement, cookies/captcha, domaines sensibles.

- `search.status`
- `search.capabilities`
- `search.device_status`
- `search.pairing_start`
- `search.device_revoke`
- `search.session_control`
- `search.live_events`
- `search.command_status`
- `search.tabs_list`
- `search.tab_read`
- `search.tab_screenshot`
- `search.page_search`
- `search.history_search`
- `search.bookmarks_list`
- `search.tab_open`
- `search.tab_navigate`
- `search.tab_close`
- `search.web_search`
- `search.page_click`
- `search.page_type`
- `search.page_scroll`
- `search.bookmark_add`
- `search.bookmark_remove`
