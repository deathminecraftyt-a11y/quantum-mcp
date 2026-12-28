# Quantum MCP — module unique, compte unique, URL unique

> **État honnête (2026-12-22, activation YourCut A+B, feu vert Nlox ;
> compteurs alignés 2026-12-23, lot non déployé)** :
> serveur MCP déployé (https://quantum-mcp-nlox.vercel.app/mcp, OAuth
> compte Quantum), registre **248 outils** dans ce lot dont 134 `yourcut.*` et 7 `control.*` (Quantum Control)
> (7 méta + 127 dispatch branchés, audit MCP unique 2026-12-26 dont SoundCraft DAW, proxies
> `asset_proxy_*`, multicam `multicam_*` et Lottie `lottie_*`), surface
> YourCut **activée par défaut** dès ce déploiement (kill-switch rollback
> `QUANTUM_YOURCUT_ACCOUNT=0` : 107 outils et 0 `yourcut.*`). Matrice
> YourCut : **555/1323 — harnais local, D1 tranchée, réserve 44+8** (jamais annoncée
> « utilisable par une IA » sur cette base). Guide obligatoire IA v1.53.0
> (`ecosystem.guide`). Écriture Quantum AI et
> publication Wiki-AI directe prouvées bout-en-bout, appairage + navigation
> Quantum Search implémentés côté MCP (pilotage seulement appareil lié +
> approbation sur l'appareil ; écran appairage/vue live app et publication de
> l'app en attente du feu vert de Nlox). Parité restante honnête dans
> `ecosystem.parity` (médias upload/liste/édition, commentaires lecture/édition,
> projects/library/… : pas encore disponibles). Détail et preuves :
> `RAPPORT-*.md` à la racine.

Un seul connecteur MCP **« Quantum »** donne à une IA externe (Muse, Codex,
Claude…) accès, selon les autorisations de l'utilisateur, à tous ses services
Quantum liés : Quantum-Search, Quantum Chat, Quantum Code, Wiki-AI, Quantum
Desktop, hub de skills, releases. **Compte Quantum obligatoire, aucune clé ni
client ID à copier** : l'utilisateur ajoute une URL, se connecte, approuve sur
l'écran de consentement (« Tout accepter » / « Tout refuser » / « Choisir »).

## Le principe qui gouverne ce module : survivre aux mises à jour

Quantum-Search évolue vite (APK, desktop, resync GitHub, remplacement de
code). Le MCP ne doit **jamais disparaître, perdre ses appairages ou casser
ses clients** à cause d'une mise à jour de Search — ni d'aucun autre service.
Donc :

- **Module séparé et versionné** (`quantum-mcp`, voir `VERSION`), jamais
  fondu dans le code d'une app : Search se branche au MCP par un **adaptateur**
  derrière un contrat versionné, pas l'inverse.
- **Contrat stable** : protocole, noms d'outils, scopes et schémas changent
  selon des règles de compatibilité strictes (ajouts oui, suppressions
  silencieuses jamais).
- **Données hors du code des apps** : compte, appairages, autorisations et
  journal vivent côté compte/passerelle ; réinstaller ou mettre à jour Search
  ne les efface pas.
- **Preuves avant livraison** : chaque mise à jour de Search passe la
  checklist anti-suppression (tests de contrat, QSYNC1 vérifiées, appairage
  conservé) avant d'être déclarée bonne.

Détail : [`docs/01-architecture-anti-suppression.md`](docs/01-architecture-anti-suppression.md).

## Documentation

| Document | Contenu |
|---|---|
| [`docs/01-architecture-anti-suppression.md`](docs/01-architecture-anti-suppression.md) | Architecture : module séparé, adaptateur Search, registre d'outils, garde-fous anti-suppression lors des updates |
| [`docs/02-regles-compatibilite.md`](docs/02-regles-compatibilite.md) | Règles de compatibilité : protocole MCP, outils, scopes, clients, appareils anciens |
| [`docs/03-versioning-migrations.md`](docs/03-versioning-migrations.md) | Versioning (module, protocole, schéma de registre) et migrations de données |
| [`docs/04-checklist-update-search.md`](docs/04-checklist-update-search.md) | Checklist obligatoire à chaque mise à jour de Quantum-Search |
| [`docs/05-integration-compte-unique.md`](docs/05-integration-compte-unique.md) | Intégration : compte unique, URL unique, « Tout accepter », liaison/déliaison par service |
| [`docs/06-deploiement-gratuit-limites.md`](docs/06-deploiement-gratuit-limites.md) | Déploiement 100 % gratuit et ses limites honnêtes (sommeil, quotas, timeouts) |
| [`docs/07-deploiement-render.md`](docs/07-deploiement-render.md) | Déploiement Render (historique ; production actuelle Vercel) |
| [`docs/08-pont-ecriture-quantum-chat.md`](docs/08-pont-ecriture-quantum-chat.md) | Pont signé MCP → Quantum Chat (conversations, envoi approuvé, image/vidéo) |
| [`docs/09-appairage-navigation-directe-search.md`](docs/09-appairage-navigation-directe-search.md) | Appairage QR/code + navigation directe Quantum Search, vue live |
| [`docs/14-yourcut-compte-preparation.md`](docs/14-yourcut-compte-preparation.md) | Compte YourCut phase A : scopes, client officiel, `/whoami`, activée par défaut (kill-switch =0) |
| [`docs/15-yourcut-outils-phase-b.md`](docs/15-yourcut-outils-phase-b.md) | Outils YourCut : 127 dispatch branchés + 7 méta = 134 `yourcut.*` (248 total avec Quantum Control), relais appareil, CLI, guide v1.56.0, matrice 555/1323 harnais local D1 tranchée, réserve 44+8, non déployé |
| [`docs/16-mcp-local-et-cloud.md`](docs/16-mcp-local-et-cloud.md) | **Local et/ou cloud au choix** : MCP local stdio sur l'appareil (Claude Desktop, sans Upstash ni quota, `node server/stdio.js`) et cloud public (IA en ligne type Claude web), limites de sync écrites |
| [`docs/17-quantum-control.md`](docs/17-quantum-control.md) | **Quantum Control** : tous les projets, sites, données, revues et avancement des IA sur le MCP unique (7 outils `control.*`, scopes `quantum:control:read/write`, page `/control` style glace Blanc neige par défaut, couleur et fond photo/vidéo dans Paramètres) |
| [`docs/guide-ia-obligatoire/`](docs/guide-ia-obligatoire/README.md) | Dossier obligatoire IA (même contenu que `ecosystem.guide`, anti-dérive testée) |

## Structure du module

```
quantum-mcp/
├── README.md          ← ce fichier
├── VERSION            ← versions module / protocole / schéma de registre
├── docs/              ← documentation (cette zone)
├── server/              serveur MCP déployé (OAuth, outils, guide, relais Search)
├── packages/
│   ├── protocol/        contrat MCP/OAuth partagé (types, schémas, versions)
│   ├── gateway/         passerelle MCP Streamable HTTP (routage, scopes, journal)
│   ├── search-adapter/  adaptateur Quantum-Search derrière le contrat
│   └── service-tools/   outils services (Wiki/Chat/releases) utilisés par server/
└── tests/             ← tests de contrat inter-packages
```

D'autres packages (OAuth/consentement, relais appareils, relais stdio)
peuvent s'ajouter sous `packages/` sans changer ce contrat : chacun se
branche au protocole, aucun ne devient un point de passage obligé pour les
autres. La liste ci-dessus décrit l'état au moment de l'écriture, pas une
promesse figée — `VERSION` et les tests de contrat font foi.

## Règles non négociables (résumé)

1. **Compte obligatoire** : pas de compte Quantum, pas de MCP. Aucun accès
   anonyme, aucun jeton partagé.
2. **Lecture par défaut, actions décochées** : les outils d'action exigent un
   scope explicite et, sur appareil, une approbation.
3. **Blocages durs même avec « Tout accepter »** : mots de passe, paiements,
   onglets privés, champs sensibles — jamais lus, jamais remplis.
4. **Révocation immédiate** par client IA, par service, par appareil, ou
   totale ; journal de chaque connexion, consentement et appel d'outil.
5. **Contenu externe = données non fiables** : pages web et conversations
   sont marquées comme telles (anti-injection de prompt).
6. **Gratuit et open source** : hébergement sur niveaux gratuits ou
   auto-hébergé ; aucun abonnement, aucune clé payante. Limites assumées et
   écrites dans `docs/06`, jamais cachées.
7. **Aucun secret dans le dépôt** : ni jeton, ni clé, ni mot de passe, dans le
   code, la doc ou les exemples.

## Références

- Plan MCP Quantum unique : `~/workspace/quantum/plan-mcp-quantum-2026-12-20.md`
- Plan MCP Quantum-Search (serveur local dans l'app) :
  `~/workspace/quantum/plan-mcp-quantum-search-2026-12-20.md`
- Prototypes et rapport d'intégration du 2026-12-20 :
  `~/workspace/quantum/mcp-quantum-mission-2026-12-20/`
