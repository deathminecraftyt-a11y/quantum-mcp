# 01 — Démarrage et commandes

Ordre obligatoire :
1. `ecosystem.guide` — ce guide
2. `ecosystem.services` — catalogue services/URLs
3. `ecosystem.status` — état en direct
4. `ecosystem.parity` — parité utilisateur par projet
5. Outils du service visé, dans la limite des scopes accordés

Commandes actuelles :
- Écosystème : `ecosystem.guide`, `ecosystem.parity`, `ecosystem.services`, `ecosystem.status`
- Quantum AI : `chat.status`, `chat.models`, `chat.models_list`, `chat.features`
- Wiki-AI : `wiki.status`, `wiki.search`, `wiki.page_read`, `wiki.spaces_list`, `wiki.space_read`, `wiki.draft_propose` (écriture)
- Quantum Search : `search.status`, `search.capabilities`
- Hub/Releases : `hub.skills_search`, `releases.latest`, `releases.list`, `releases.download_link`

Scopes : `quantum:<service>:read` lecture, `quantum:<service>:write` écriture
(inclut la lecture du service), `quantum:full` tout. N'utilise que les outils
exposés dans `tools/list` : un outil absent = non autorisé, ne contourne jamais.
