# Dossier obligatoire IA — Quantum MCP (skill)

Toute IA connectée au MCP Quantum **doit lire ce dossier avant d'utiliser les outils**.
Version machine (même contenu, servie par le MCP) : outil `ecosystem.guide`,
ressource `quantum://guide-ia`, prompt `guide-ia-obligatoire`.
Parité utilisateur complète : outil `ecosystem.parity`, ressource `quantum://parite-utilisateur`.
Version du guide : **1.53.0** (doit rester égale à `GUIDE_VERSION` dans `server/src/guide.js`).

Objectif (Nlox, 2026-12-20) : l'IA peut tout faire comme l'utilisateur dans tout
l'écosystème Quantum — Quantum AI, Wiki-AI (16 spaces dont EduKids et Wiki),
Quantum Search, hub skills, releases, YourCut AI (si activé serveur) — selon les autorisations accordées
(Tout accepter / Choisir / Tout refuser, révocable à tout moment).

**État réel honnête** : lecture partout ; écriture Wiki-AI directe
(`wiki.article_publish` publie immédiatement et publiquement après
approbation du contenu exact, sans modération préalable, admin peut
supprimer ensuite ; alias déprécié `wiki.draft_post` identique,
`wiki.comment_post` approuvé, favoris, `wiki.draft_propose` qui n'envoie
rien) ; Quantum AI
conversations/message/image/vidéo via pont MCP (erreur
`CHAT_BRIDGE_NOT_DEPLOYED` si pont non déployé) ; Quantum Search appairage + navigation directe implémentés côté MCP
(pilotage seulement appareil lié + approbation par action sur l'appareil,
sinon `device_not_linked`). Le reste de la parité
est une cible, pas encore disponible : ne jamais le promettre.
`tools/list` fait foi à chaque session : un outil absent n'existe pas pour l'IA.

Fichiers :
1. `01-demarrage-commandes.md` — ordre d'appel, découverte, toutes les commandes
2. `02-fonctionnalites-parite.md` — fonctionnalités par projet, disponible vs cible
3. `03-securite-interdits.md` — approbations, sécurité, interdits absolus
4. `04-erreurs-honnetete.md` — erreurs exactes, retries, honnêteté des rapports
5. `05-workflows-exemples.md` — workflows par projet + exemples d'appels
6. `06-ajouts-communautaires.md` — ajouts communautaires par projet (catalogue, publication directe, installation)
7. `07-yourcut-montage.md` — YourCut AI : 92 outils montage dispatch branchés (dont `asset_proxy_*`, `multicam_*`, `lottie_*`) + 7 méta = 99 `yourcut.*`, appareil lié, approbations plan/enhanced (activée par défaut (kill-switch serveur =0)) ; matrice 555/1323 — harnais local, D1 tranchée, réserve 44+8
6. `SKILL.md` — ce dossier au format skill (frontmatter), pour les IA qui chargent des skills

**Mise à jour (mainteneurs)** : tout nouvel outil exige, dans le même commit,
son entrée dans `GUIDE.commandes` + `PARITY.disponible_mcp` (+ exemple si
arguments), ces docs, l'allowlist du connecteur Muse, bump `GUIDE_VERSION`,
et `server/test/guide-parity.test.js` vert (anti-dérive guide ↔ outils réels).


## CLI Quantum (guide 1.12.0)

- `cli.catalog` {project?} : commandes `quantum <projet> <commande>` de chaque projet Quantum (chat, wiki, search, hub, releases, ecosystem, yourcut si activé), filtrées par les scopes accordés. Lecture seule. Compte honnête : **204 commandes dispatchables** via `cli.run` avec YourCut activé (206 outils − `cli.catalog`/`cli.run`, récursion interdite ; dont 99 `yourcut.*` = 7 méta + 92 dispatch), **105 sans YourCut** (107 outils, kill-switch =0) ; `total`/`total_dispatchable` du catalogue fait foi selon les scopes.
- `cli.run` {command, arguments} : dispatch structuré vers le handler MCP de la commande, scope cible re-contrôlé, arguments validés, approbations des écritures inchangées. Aucun shell, aucun subprocess, aucune installation.
- Programme local : `node cli/quantum.mjs catalog [projet]` / `run "quantum wiki search" '{"query":"Quantum"}'` (jeton MCP par l'environnement, jamais affiché). Voir `docs/11-cli-quantum.md`.

## Navigateur cloud + Tout accepter (guide 1.12.0)
Appareil éteint : mêmes outils search.* en cloud public gratuit (mode=cloud, sans JS/session/capture). Tout accepter session dans l'app pour actions non sensibles ; saisie/fermeture/suppression toujours approuvées.
