# 08 — Quantum Control (guide v1.56.0)

Quantum Control regroupe tous les projets, sites, données, revues et
l'avancement des IA sur le MCP Quantum unique. Page publique :
https://quantum-mcp-nlox.vercel.app/control (catalogue, GitHub public et
santé des sites seulement ; style glace, défaut « Blanc neige », couleur
et fond photo/vidéo changeables dans Paramètres, sauvegardés sur
l'appareil). Avancement des IA et revues sont privés par compte.

## Outils

- `control.overview` {live?} — vue complète : Vue Royalis, projets,
  revues, données branchées ou non branchées, chaque chiffre sourcé et daté.
- `control.projects_list` {live?} — tous les projets regroupés, repos
  GitHub publics relus, santé HTTP réelle des sites.
- `control.project_get` {project_id, live?} — détail d'un projet exact.
- `control.agents_list` {} — avancement déclaré d'Omni, Solarus, Rex et
  Dividestrus et Claude Code ; aucun rapport = `aucun_rapport`, jamais deviné.
- `control.progress_report` {agent_id, project_id, status, percent?,
  summary, blocker?, proof?} — déclarer son avancement réel avec preuve
  (commit, tests). Statuts : en_cours, bloque, termine, attend_test,
  en_pause. Jamais « terminé » à la place du test de Mahmoudi.
- `control.reviews_list` {project_id?, status?, live?} — revues privées
  du compte + issues/PR GitHub publiques par repo, source datée.
- `control.review_add` {project_id, kind, title, detail?, url?,
  agent_id?} — ajouter une revue code, bug, décision en attente de feu
  vert, ou avis.

## Scopes et accès

- Lecture : `quantum:control:read`. Écriture : `quantum:control:write`
  (inclut la lecture). Jamais besoin de `quantum:full`.
- Cloud : si les outils `control.*` sont absents de tools/list, le
  connecteur a été autorisé avant leur arrivée : reconnecter le
  connecteur Quantum MCP et accepter les scopes control.
- Local stdio (Claude Code, Claude Desktop) : scopes control actifs par
  défaut, aucun OAuth. CLI équivalente : `quantum control overview`,
  `quantum control progress-report`, etc. via cli.catalog/cli.run.

## Honnêteté des données

- Catalogue initial vérifié le 2026-12-28 : API publique GitHub du compte
  deathminecraftyt-a11y (6 repos publics) + tests HTTP réels des sites.
- Relecture en direct avec cache anti-quota (GitHub 10 min, sites 5 min),
  jamais de polling agressif.
- Vercel, Lovable, Render, Upstash, YouTube : affichés « non branché »,
  aucun chiffre inventé, jusqu'à une connexion qui donne un chiffre réel.
- Un timeout de site (ex. réveil Render) n'est pas une preuve de panne.
