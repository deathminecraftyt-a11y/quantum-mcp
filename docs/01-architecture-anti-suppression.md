# 01 — Architecture anti-suppression (updates Quantum-Search)

## Le problème

Quantum-Search est le service qui change le plus souvent : nouvelles versions
Android/desktop, resync depuis GitHub, code remplacé en bloc, clé de signature
qui a déjà changé une fois (release du 2026-12-17, réinstallation imposée aux
utilisateurs existants). Si le MCP vit *dans* ce code, chaque mise à jour
risque de le supprimer, de casser son protocole ou de perdre les appairages —
exactement le genre de régression silencieuse qu'on ne découvre que lorsque le
client IA de l'utilisateur ne se connecte plus.

**Règle fondatrice : le MCP est un module séparé, versionné, qui ne dépend
d'aucune app. Ce sont les apps qui se branchent à lui, par adaptateur, derrière
un contrat versionné.** Une mise à jour de Search peut changer tout son
intérieur ; tant que son adaptateur respecte le contrat, le MCP, les clients
IA et les appairages ne voient rien.

## Vue d'ensemble

```
Client IA (Muse / Codex / Claude)
        │  MCP Streamable HTTP + OAuth 2.1 (PKCE, DCR/CIMD)
        ▼
┌──────────────────── quantum-mcp (ce module) ────────────────────┐
│  packages/protocol       contrat : versions, schémas, scopes    │
│  packages/gateway        passerelle : auth, routage par         │
│                          préfixe, scopes, journal, rate-limit   │
│  packages/search-adapter adaptateur Search (côté passerelle)    │
└───┬──────────────┬──────────────┬──────────────┬────────────────┘
    │              │              │              │
 Quantum Chat   Wiki-AI      Hub / Releases   Relais appareils
 (compte        (session     (lecture         (WebSocket sortante,
  unique)        liée)        GitHub)          chiffrée de bout en bout)
                                                   │
                                     Quantum-Search Android/Desktop
                                     (serveur d'outils local, adaptateur
                                      côté app, aucun port ouvert)
```

- **Passerelle** : point d'entrée unique (une URL). Elle authentifie le
  compte, vérifie les scopes **à chaque appel**, route par préfixe d'outil
  (`search.*`, `chat.*`, `wiki.*`, `hub.*`, `releases.*`, `desktop.*`,
  `code.*`), journalise, limite le débit. Elle ne stocke que compte (délégué
  au compte Quantum), clients OAuth, scopes et journal — pas le contenu des
  pages ou conversations des appareils.
- **Adaptateur Search** : traduit le contrat MCP (`search.tabs_list`,
  `search.tab_read`, …) vers les internes de Search (onglets, capture,
  extraction DOM) et inversement. C'est **le seul endroit** qui connaît les
  internes de Search. Si Search renomme une fonction, change son moteur
  d'onglets ou réécrit son UI, seul l'adaptateur bouge.
- **Côté appareil** : le serveur d'outils local de Search ouvre une connexion
  **sortante** vers le relais (aucun port ouvert sur le téléphone), s'appaire
  au compte par QR/code, et n'expose ses outils que s'il est en ligne,
  autorisé et non révoqué. Hors ligne = état propre « appareil hors ligne »,
  jamais une erreur cryptique ni des outils fantômes dans `tools/list`.

## Les sept garde-fous anti-suppression

### 1. Séparation physique

Le code MCP vit dans `quantum-mcp/`, avec son propre `VERSION`, ses packages
et ses tests. Il n'est ni copié dans le dépôt Search, ni généré par lui, ni
supprimé par un remplacement de code d'app. Un remplacement en bloc d'une app
(comme celui de `calm-idea-companion` le 2026-12-19) ne peut pas l'emporter :
il n'y est pas.

### 2. Contrat versionné, pas d'appels directs

Passerelle, adaptateurs et appareils ne se parlent qu'à travers
`packages/protocol` : noms d'outils, schémas JSON d'entrée/sortie, scopes,
codes d'erreur, numéros de version. Aucun package n'importe les internes d'un
autre. Le contrat est la seule surface qui doit rester stable ; tout le reste
peut être réécrit.

### 3. Registre d'outils déclaratif

Chaque outil est **déclaré** (nom préfixé, schéma, scope requis, niveau de
risque lecture/action/destructeur, service d'origine, version d'introduction)
dans un registre versionné (`registry-schema` dans `VERSION`), pas codé en dur
dans la passerelle. Conséquences :

- ajouter un outil = ajouter une déclaration + un handler dans l'adaptateur ;
- retirer un outil = procédure de dépréciation (voir `02`), jamais une
  disparition silencieuse entre deux versions ;
- `tools/list` est **calculé** : services liés au compte ∩ scopes accordés ∩
  appareils en ligne. Un service délié ou un appareil hors ligne retire ses
  outils proprement, sans casser les autres.

### 4. Données hors des apps

Compte, clients OAuth, scopes consentis, appairages d'appareils (hashes,
jamais les secrets en clair), journal : tout vit côté compte/passerelle, dans
la base du compte Quantum. Mettre à jour, réinstaller ou même désinstaller
Search ne touche ni l'identité, ni les autorisations, ni l'historique.
L'appareil ne conserve que son secret d'appairage et ses réglages locaux ; s'il
les perd (réinstallation, nouvelle clé de signature), il se **ré-appaire** au
même compte — les clients IA et leurs scopes, eux, n'ont pas bougé.

### 5. Tests de contrat comme filet

Les tests de `tests/` et de chaque package vérifient le contrat, pas
l'implémentation : négociation de version, `tools/list` filtré par scopes,
erreurs typées, blocages durs, révocation effective. Une mise à jour de
Search qui casse l'adaptateur fait échouer ces tests **avant** livraison,
pas chez l'utilisateur. La checklist `04` rend leur passage obligatoire.

### 6. Dégradation propre, jamais de casse en cascade

- Appareil hors ligne / ancienne version : ses outils disparaissent de
  `tools/list` ou répondent une erreur typée « hors ligne / trop ancien » ;
  les autres services continuent.
- Service web indisponible (hébergement gratuit endormi, voir `06`) : erreur
  explicite et réessayable, pas de timeout muet.
- Version de protocole inconnue : négociation vers la plus haute version
  commune, ou refus propre avec les versions supportées — jamais de
  comportement indéfini.

### 7. Aucune suppression sans trace

Supprimer un outil, un scope, un endpoint ou une donnée exige : dépréciation
annoncée dans la doc, période de coexistence, migration écrite (`03`), et
entrée au journal des changements. Le remplacement de code d'une app ne vaut
jamais suppression de fonctionnalité MCP : si une update Search ne peut pas
encore fournir un outil, l'outil répond « temporairement indisponible » avec
la version qui le rétablira — il ne disparaît pas du registre.

## Ce que cette architecture ne fait pas (honnêtement)

- Elle n'empêche pas une update Search de **casser son propre adaptateur** :
  elle garantit que la casse est détectée par les tests, localisée dans
  l'adaptateur, et sans effet sur le compte, les autres services et les
  clients déjà connectés.
- Le chiffrement de bout en bout du relais appareils et l'intégration Search
  réelle sont **à implémenter/prouver** (prototypes sur fixtures au
  2026-12-20) ; ce document décrit le contrat cible, pas un état livré.
- La passerelle hébergée gratuitement dort après inactivité : voir les
  limites réelles dans `06` avant de promettre une disponibilité.
