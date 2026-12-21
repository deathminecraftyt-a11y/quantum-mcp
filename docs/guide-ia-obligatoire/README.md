# Dossier obligatoire IA — Quantum MCP (skill)

Toute IA connectée au MCP Quantum **doit lire ce dossier avant d'utiliser les outils**.
Version machine (même contenu, servie par le MCP) : outil `ecosystem.guide`,
ressource `quantum://guide-ia`, prompt `guide-ia-obligatoire`.
Parité utilisateur complète : outil `ecosystem.parity`, ressource `quantum://parite-utilisateur`.
Version du guide : **1.11.0** (doit rester égale à `GUIDE_VERSION` dans `server/src/guide.js`).

Objectif (Nlox, 2026-12-20) : l'IA peut tout faire comme l'utilisateur dans tout
l'écosystème Quantum — Quantum AI, Wiki-AI (15 spaces dont EduKids et Wiki),
Quantum Search, YourCut (montage vidéo), hub skills, releases — selon les
autorisations accordées (Tout accepter / Choisir / Tout refuser, révocable
à tout moment), via **un seul MCP et une seule page d'auth** qui connecte
tous les services, sans liaison service par service.

**État réel honnête** : lecture partout ; écriture Wiki-AI directe
(`wiki.article_publish` publie immédiatement et publiquement après
approbation du contenu exact, sans modération préalable, admin peut
supprimer ensuite ; alias déprécié `wiki.draft_post` identique,
`wiki.comment_post` approuvé, favoris, `wiki.draft_propose` qui n'envoie
rien) ; Quantum AI
conversations/message/image/vidéo via pont MCP (erreur
`CHAT_BRIDGE_NOT_DEPLOYED` si pont non déployé) ; Quantum Search appairage + navigation directe implémentés côté MCP
(pilotage seulement appareil lié + approbation par action sur l'appareil,
sinon `device_not_linked`) ; YourCut : chapitre 06 écrit (outils
`yourcut.*`, scopes `quantum:yourcut:read|write`, flux plan approuvé par
hash, backend **local lié** au compte via le MCP unique, jamais un serveur
séparé) mais aucun outil `yourcut.*` live tant qu'il n'est pas dans
`tools/list` (sinon `yourcut_not_linked` / pas encore livré, ne pas le
promettre). Le reste de la parité
est une cible, pas encore disponible : ne jamais le promettre.
`tools/list` fait foi à chaque session : un outil absent n'existe pas pour l'IA.

Fichiers :
1. `01-demarrage-commandes.md` — ordre d'appel, découverte, toutes les commandes
2. `02-fonctionnalites-parite.md` — fonctionnalités par projet, disponible vs cible
3. `03-securite-interdits.md` — approbations, sécurité, interdits absolus
4. `04-erreurs-honnetete.md` — erreurs exactes, retries, honnêteté des rapports
5. `05-workflows-exemples.md` — workflows par projet + exemples d'appels
6. `06-yourcut-montage.md` — YourCut : un seul MCP/auth, scopes
   `quantum:yourcut:*`, flux plan approuvé (hash), backend local lié
   jamais serveur séparé, interdits et erreurs
7. `SKILL.md` — ce dossier au format skill (frontmatter), pour les IA qui chargent des skills

**Mise à jour (mainteneurs)** : tout nouvel outil exige, dans le même commit,
son entrée dans `GUIDE.commandes` + `PARITY.disponible_mcp` (+ exemple si
arguments), ces docs, l'allowlist du connecteur Muse, bump `GUIDE_VERSION`,
et `server/test/guide-parity.test.js` vert (anti-dérive guide ↔ outils réels).
