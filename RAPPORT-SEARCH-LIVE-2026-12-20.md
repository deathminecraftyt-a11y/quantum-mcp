# Rapport — Lot appairage + navigation directe Quantum Search (2026-12-20)

Objectif Nlox : IA naviguant sur internet avec le compte de l'utilisateur
dans Quantum Search, vue en direct (page réelle, curseur IA, narration,
journal, Pause/Reprendre/Arrêter), approbation par action, blocages
privé/mots de passe/paiement/cookies/captcha. Module séparé/versionné,
survit aux updates. Détail contrat : `docs/09-appairage-navigation-directe-search.md`.

## Fait (côté MCP/adapter)

- **Adapter 1.2.0** (`packages/search-adapter/`) : `PairingRegistry`
  (QR/code usage unique 10 min, jeton d'appareil hashé, révocation,
  heartbeat), `LiveSession` (running/paused/stopped, journal séquencé
  narration/curseur/actions/approbations/blocages sans texte tapé, gate
  pause/arrêt y compris après approbation), capacités étendues
  tabs.open/close, page.scroll/search, search.web, bookmarks, history
  (host ancien non dégradé), blocages domaines sensibles
  (banque/mail/santé/compte/État) + cookies/captcha.
- **Relais serveur** (`server/src/search-device.js`, protocole
  `quantum-search-relay/1`) : appairage lié au compte Quantum, file de
  commandes, polling sortant app, journal live expurgé, session
  pause/resume/stop/start partagée MCP/app, révocation, re-vérification
  serveur des arguments avant file. Endpoints
  `/search/pair/claim`, `/search/device/{heartbeat,poll,result,events,session}`.
- **21 outils MCP `search.*`** (device_status, pairing_start, device_revoke,
  session_control, live_events, command_status, tabs_list, tab_read,
  tab_screenshot, page_search, history_search, bookmarks_list, tab_open,
  tab_navigate, tab_close, web_search, page_click, page_type, page_scroll,
  bookmark_add, bookmark_remove) avec scopes read/write ; sans appareil
  lié : `device_not_linked` honnête. Guide/parité/docs alignés,
  allowlist connecteur Muse mise à jour.
- **App (patch prêt, non intégré UI)** : dépôt Quantum-Search
  (`fonds-quantum-search/repo`), `src/main/lib/mcp-live.js` +
  `test/mcp-live.test.js`, commit local `dbe33c9`, **aucun push, aucune
  publication**. Logique pure : parsing QR, client relais, narration,
  carte d'approbation, exécuteur de commandes.

## Preuves

- Adapter : **54/54** (41 historiques + 11 lot + durcissements parallèles).
- Relais serveur : **7/7** (`server/test/search-device.test.js`).
- Suite MCP complète : **244/244** (inclut les lots parallèles chat/wiki/
  gateway/guide présents dans le même arbre de travail).
- App : tests ciblés mcp-live + QSYNC1 **9/9** (sauvegardes QSYNC1
  vérifiées sur ce périmètre ; pas de build APK).
- Grep secrets sur les fichiers du lot : aucun (à re-vérifier à
  l'intégration).

## Blocages / limites exactes

- **Pas de commit/push MCP par ce lot** : d'autres agents travaillent en
  parallèle dans le même arbre (chat-write, wiki-write, gateway, guide,
  durcissements sécurité) avec des fichiers partagés modifiés
  (tools.js/app.js/guide.js/policy.js). Intégration + push = coordinateur,
  après resync et suite verte (244/244 au moment du rapport).
- **Aucun appareil lié, aucune navigation réelle prouvée** : il manque
  côté app l'écran d'appairage, la vue live UI, le pont WebView host
  (15 capacités, `fieldType` DOM réel), le service premier plan.
  Tant que ce n'est pas branché + QA appareil réel, les outils répondent
  `device_not_linked` — c'est voulu et honnête.
- Déploiement serveur MCP avec ce lot : non fait ici (dépend de
  l'intégration/push + redéploiement Vercel/Render par le coordinateur).

## Reste avant l'update app

1. Intégrer/pousser le MCP (coordinateur), redéployer, vérifier
   `/search/pair/claim` en ligne.
2. Brancher l'app : écran appairage QR/code + confirmation compte, jeton
   au coffre, bandeau live (narration/curseur/Pause-Reprendre-Arrêter/
   journal), cartes d'approbation, pont host, polling premier plan.
3. QA appareil réel (téléphone/tablette), checklist
   `docs/04-checklist-update-search.md`, QSYNC1 export/import sur build.
4. Publication app uniquement sur feu vert explicite de Nlox.
