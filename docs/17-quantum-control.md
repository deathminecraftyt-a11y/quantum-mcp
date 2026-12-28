# 17 — Quantum Control : registre des fonctionnalités

Décision de Mahmoudi (2026-12-28) : construire Quantum Control sur le MCP
Quantum unique plutôt qu'installer Plane ou Vibe Kanban. Une application
qui regroupe tous ses projets, informations des sites, données, revues et
avancement des IA, utilisable par Omni, Solarus, Rex et Dividestrus et
Claude Code, via les outils MCP privés control.*. La page publique
/control (style glace Blanc neige) a été supprimée le 2026-12-29 sur
ordre de Mahmoudi ; le site reste intact.

Catalogue initial vérifié le 2026-12-28 22:17 CET : API publique GitHub
`deathminecraftyt-a11y` (6 repos publics : YourCut-ai, quantum-mcp,
labo-ai, Quantum-Releases, SpinYT, google-ai-edge-gallery-privacy fork)
et tests HTTP réels des sites (yourcut-web, quantum-optimus, wiki-ai et
quantum-mcp en 200 ; quantum-chat Render en timeout 30 s, réveil possible).
10 projets logiques : quantum-search, yourcut, quantum-mcp, quantum-chat,
quantum-desktop, wiki-ai, labo-ai, hub-skills, nloxyt, autres.

## Registre (une entrée par fonctionnalité)

### control.overview
- Domaine : Quantum Control. Description : vue complète du compte
  (Vue Royalis, projets, revues, données branchées ou non branchées).
- Code : `server/src/control.js` (service), `server/src/tools.js` (dispatch).
- Paramètres : `live` booléen, défaut true (false = catalogue 2026-12-28 seulement).
- CLI : `quantum control overview`. MCP : `control.overview`, scope `quantum:control:read`.
- Statut : codé, preuve d'appel réel ci-dessous. Licence : code original du repo.
- Export : JSON structuré MCP.

### control.projects_list
- Domaine : Quantum Control. Description : tous les projets regroupés,
  repos GitHub publics relus, santé HTTP réelle des sites, sources.
- Code : `server/src/control.js`. Paramètres : `live` booléen, défaut true.
- CLI : `quantum control projects-list`. MCP : `control.projects_list`, scope read.
- Statut : codé, preuve ci-dessous. Licence : code original. Export : JSON.

### control.project_get
- Domaine : Quantum Control. Description : détail d'un projet exact,
  revues et historique des rapports IA du compte.
- Code : `server/src/control.js`.
- Paramètres : `project_id` enum des 10 projets (requis), `live` booléen défaut true.
- CLI : `quantum control project-get`. MCP : `control.project_get`, scope read.
- Statut : codé, preuve ci-dessous. Licence : code original. Export : JSON.

### control.agents_list
- Domaine : Quantum Control. Description : avancement déclaré d'Omni,
  Solarus, Rex et Dividestrus et Claude Code ; aucun rapport = honnête.
- Code : `server/src/control.js`. Paramètres : aucun.
- CLI : `quantum control agents-list`. MCP : `control.agents_list`, scope read.
- Statut : codé, preuve ci-dessous. Licence : code original. Export : JSON.

### control.progress_report
- Domaine : Quantum Control. Description : une IA déclare son avancement
  réel (statut, %, résumé, blocage, preuve), privé par compte.
- Code : `server/src/control.js` (store existant, clé par sujet haché,
  TTL 400 jours renouvelé à chaque écriture).
- Paramètres : `agent_id` enum (requis), `project_id` enum (requis),
  `status` enum en_cours/bloque/termine/attend_test/en_pause (requis),
  `percent` entier 0-100 optionnel, `summary` texte 1-1000 (requis),
  `blocker` texte ≤500 optionnel, `proof` texte ≤500 optionnel.
- CLI : `quantum control progress-report`. MCP : `control.progress_report`,
  scope `quantum:control:write`.
- Statut : codé, preuve ci-dessous (valeurs refusées testées).
  Licence : code original. Export : JSON.

### control.reviews_list
- Domaine : Quantum Control. Description : revues privées du compte
  filtrées par projet/statut + issues/PR GitHub publiques par repo.
- Code : `server/src/control.js`.
- Paramètres : `project_id` enum optionnel, `status` enum
  ouvert/en_cours/fait/rejete optionnel, `live` booléen défaut true.
- CLI : `quantum control reviews-list`. MCP : `control.reviews_list`, scope read.
- Statut : codé, preuve ci-dessous. Licence : code original. Export : JSON.

### control.review_add
- Domaine : Quantum Control. Description : ajoute une revue privée
  (code, bug, décision en attente de feu vert, avis) sur un projet.
- Code : `server/src/control.js`.
- Paramètres : `project_id` enum (requis), `kind` enum code/bug/decision/avis
  (requis), `title` texte 1-200 (requis), `detail` ≤2000 optionnel,
  `url` https ≤500 optionnelle, `agent_id` enum optionnel.
- CLI : `quantum control review-add`. MCP : `control.review_add`, scope write.
- Statut : codé, preuve ci-dessous. Licence : code original. Export : JSON.

### Page /control : SUPPRIMÉE le 2026-12-29
- Sur ordre de Mahmoudi (« Suprime la page… Ne suprime pas le site,
  mais juste la page control »), la page publique /control (HTML,
  thèmes glace, fond photo/vidéo) a été retirée : route supprimée,
  `server/src/control-page.js` supprimé, liens publics retirés.
  Le site quantum-mcp-nlox.vercel.app reste intact.
- Reste l'API privée `/control/api/overview` : Bearer + scope
  `quantum:control:read` exigés, 401 sans jeton.
- Code : routes dans `server/src/app.js`, service `server/src/control.js`.
- Statut : page supprimée, API privée conservée. Licence : code original.

## Preuves

Prouvé le 2026-12-28 (lot de construction, avant push) :
- Suite complète : **591/591 tests verts** (`npm test`), dont 7 tests
  Quantum Control dédiés (`server/test/control.test.js` : catalogue,
  overview sourcé, vie privée par compte, paramètres refusés, appels
  MCP locaux, routes /control).
- Appels MCP réels en local stdio (`node server/stdio.js`, données
  temporaires) : tools/list 202 outils dont 7 control.* ;
  control.progress_report OK (omni, quantum-mcp, attend_test, 95 %) ;
  control.review_add OK (revue décision ouverte) ;
  control.agents_list OK (omni=attend_test, autres aucun_rapport) ;
  control.reviews_list OK live (1 revue, issues/PR GitHub relues) ;
  control.projects_list OK live (10 projets, sites yourcut/mcp/chat 200) ;
  control.project_get OK live (YourCut-ai push 2026-12-28T18:49:22Z) ;
  control.overview OK live (10 projets, 6 repos publics, sites 7/7 OK,
  1 revue ouverte, 1 agent avec rapport) ;
  percent=101 refusé (Invalid arguments).
- Statut : codé et prouvé en local. Reste à prouver : déploiement cloud,
  reconnexion connecteur avec scopes control, rendu réel tablette/mobile
  390px et fond photo/vidéo par le test de Mahmoudi.

## Limites honnêtes phase 1

- État privé par compte OAuth : les trois comptes Royalis ne partagent
  pas encore le même état cloud (partage entre comptes = phase 2).
  En local stdio, le sujet local-owner est partagé par les IA locales.
- Cloud : reconnexion du connecteur requise pour obtenir les scopes
  `quantum:control:read/write` ; local : actifs par défaut.
- Vercel, Lovable, Render, Upstash, YouTube : non branchés, aucun chiffre.
- Repo Quantum Search et hub skills : non publics sous
  deathminecraftyt-a11y (vérifié 2026-12-28), suivis via rapports IA et
  releases publiques.
- Deux URLs quantum-mcp répondent (-nlox officiel, -nine homepage du
  repo) : à trancher par Mahmoudi.

Mise à jour 2026-12-29 : page publique /control supprimée sur ordre de
Mahmoudi, site conservé ; test de route adapté (/control = 404,
API privée sans jeton = 401), suite complète relancée avant push.
