# Quantum MCP — module unique, compte unique, URL unique

> **État honnête (2026-12-20)** : module en construction. Les prototypes de la
> mission du 2026-12-20 (passerelle, OAuth + consentement, UI compte lié,
> relais appareils, relais stdio — 98 tests verts relancés par le
> coordinateur) prouvent le protocole en local, **pas encore la production** :
> compte Quantum réel, persistance, domaine/HTTPS définitif et intégration
> Quantum-Search réelle restent à faire. Aucune URL publique définitive
> n'existe à ce jour ; toute URL citée dans la doc est un exemple provisoire.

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

## Structure du module

```
quantum-mcp/
├── README.md          ← ce fichier
├── VERSION            ← versions module / protocole / schéma de registre
├── docs/              ← documentation (cette zone)
├── packages/
│   ├── protocol/        contrat MCP/OAuth partagé (types, schémas, versions)
│   ├── gateway/         passerelle MCP Streamable HTTP (routage, scopes, journal)
│   └── search-adapter/  adaptateur Quantum-Search derrière le contrat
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
