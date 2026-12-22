# 01 — Démarrage, découverte et commandes

Ordre obligatoire à chaque session :
1. `ecosystem.guide` — ce guide, avant tout
2. `tools/list` — les seuls outils appelables (filtrés par les scopes accordés), avec leurs `inputSchema` exacts
3. `ecosystem.services` — catalogue services/URLs
4. `ecosystem.status` — état en direct (avant de conclure à une panne)
5. `ecosystem.parity` — disponible maintenant vs cible vs interdit, par projet
6. `ecosystem.whoami` — à qui appartient l'autorisation (sujet/scopes/client
   toujours ; identité du compte seulement via le pont Chat `account.whoami`
   si `quantum:chat:read` est accordé, sinon `account=null`,
   `identity_source=mcp_token_only` : ne jamais inventer nom/e-mail) +
   services liés connus (Wiki-AI compte de l'utilisateur, Quantum Search
   appareils ; peut ouvrir une session lecture Wiki courte pour prouver la liaison)
7. Outils du service visé, dans la limite des scopes accordés

Découverte :
- Un outil du guide absent de `tools/list` = non autorisé ou pas encore livré.
  Le dire, proposer la reconnexion avec l'autorisation du service, ne pas
  réessayer en boucle, ne jamais contourner ni inventer l'outil.
- Lire l'`inputSchema` avant d'appeler : argument inconnu, type faux,
  longueur dépassée ou enum invalide = refus `Invalid arguments`.
  N'envoyer aucun argument non déclaré.
- `annotations.readOnlyHint=false` = écriture : approbation avant l'appel
  (voir 03), même si le scope est accordé.
- Chaque outil porte un `outputSchema` : détaillé pour les outils compte
  `chat.*`/`wiki.*`, générique `{type:object}` quand le résultat amont ou
  appareil n'est pas figé (lire `structuredContent` tel quel, aucun champ
  inventé ; en `isError`, `{error:{code,message,retryable}}` possible).
- Ressources : `quantum://guide-ia`, `quantum://parite-utilisateur`.
  Prompt : `guide-ia-obligatoire`.

Commandes actuelles (liste exacte du moment : `tools/list`) :
- Écosystème : `ecosystem.guide`, `ecosystem.parity`, `ecosystem.services`, `ecosystem.status`, `ecosystem.whoami`
- Quantum AI : `chat.status`, `chat.models`, `chat.models_list`, `chat.features`, `chat.conversations_list`, `chat.conversations_search`, `chat.conversation_read`, `chat.conversation_create`, `chat.conversation_rename`, `chat.conversation_archive`, `chat.message_draft` (local, n'envoie rien), `chat.message_send` (approuvé + hash), `chat.image_generate`, `chat.video_generate`, `chat.image_status`, `chat.video_status` (polling lecture des jobs média pending)
- Wiki-AI : `wiki.status`, `wiki.search`, `wiki.page_read`, `wiki.spaces_list`, `wiki.space_read`, `wiki.draft_propose` (n'envoie rien, repli hors-ligne), `wiki.article_publish` (publication immédiate et publique après approbation du contenu exact, admin peut supprimer ensuite), `wiki.draft_post` (alias déprécié identique), `wiki.draft_status`, `wiki.comment_post` (approuvé, visible immédiatement), `wiki.favorite_add`, `wiki.favorite_remove`, `wiki.link_start`, `wiki.article_read`, `wiki.categories_list`, `wiki.comments_list`, `wiki.favorites_list`, `wiki.quiz_get`, `wiki.quiz_submit`, `wiki.article_history`, `wiki.media_list`, `wiki.profile_read` (lecture structurée/quiz via compte lié, `wiki.quiz_submit` approuvé)
- Quantum Search : `search.status`, `search.capabilities`, `search.device_status`, `search.pairing_start`, `search.pairing_status`, `search.live_view_token`, `search.device_revoke`, `search.session_control`, `search.live_events`, `search.command_status`, `search.tabs_list`, `search.tab_read`, `search.tab_screenshot`, `search.page_snapshot`, `search.fetch_content`, `search.run_start`, `search.run_status`, `search.runs_list`, `search.run_control`, `search.runs_batch_status`, `search.runs_batch_cancel`, `search.page_search`, `search.history_search`, `search.bookmarks_list`, `search.tab_open`, `search.tab_navigate`, `search.tab_close`, `search.web_search`, `search.page_click`, `search.page_type`, `search.page_scroll`, `search.bookmark_add`, `search.bookmark_remove`
- Hub/Releases : `hub.skills_search`, `hub.skills_list`, `hub.skills_read`, `hub.skills_install`, `releases.latest`, `releases.list`, `releases.download_link`

Scopes : `quantum:<service>:read` lecture (hub, releases, chat, wiki, search,
ecosystem), `quantum:<service>:write` écriture (inclut la lecture du service),
`quantum:full` tout. Le scope accordé n'est pas une approbation d'action.


Quantum Search : appairage QR/code (`search.pairing_start`, confirmation dans
l'app), puis navigation avec approbation par action sur l'appareil, journal
`search.live_events`, Pause/Reprendre/Arrêter `search.session_control`. Sans
appareil lié : `device_not_linked`, jamais de contenu inventé. Blocages durs :
privé, mots de passe/OTP, paiement, cookies/captcha, domaines sensibles.

Connexion grand public : l'utilisateur colle uniquement l'URL
`https://quantum-mcp-nlox.vercel.app/mcp` dans son application IA.
Enregistrement automatique (CIMD `client_id_metadata_document_supported`
ou DCR, aucun client ID ni clé à copier), puis UNE page Quantum
(connexion/création de compte + « Tout accepter ») connecte tout
l'écosystème. La même URL ouverte dans un navigateur affiche les étapes ;
`/authorize` en erreur affiche une page lisible, jamais du JSON brut.
Ne jamais demander à l'utilisateur un client ID, une clé ou un mot de
passe pour connecter le MCP.

Documents spaces Wiki-AI privés : `wiki.space_documents_list`, `wiki.space_documents_read`, `wiki.space_documents_write`, `wiki.space_documents_delete` (écriture approuvée + base_version ; `space_documents_not_deployed` honnête si migration serveur absente). Appairage : `search.pairing_status` ; vue live lecture seule : `search.live_view_token` (jamais de contrôle).
