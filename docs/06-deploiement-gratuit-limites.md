# 06 — Déploiement gratuit et limites honnêtes

## Le principe

**0 €, aucun abonnement, aucune clé payante.** La passerelle et le relais sont
open source et auto-hébergeables ; l'hébergement public par défaut utilise les
niveaux gratuits déjà en place pour Quantum. L'URL publique n'est qu'un
défaut, pas une dépendance : n'importe qui peut héberger sa propre instance
pour son propre compte.

Ce document écrit les limites **avant** qu'elles ne surprennent quelqu'un.
Un niveau gratuit qui dort, plafonne ou expire n'est pas un bug à cacher :
c'est le prix du gratuit, à assumer et à documenter.

## Cible de déploiement (état au 2026-12-20)

| Pièce | Hébergement gratuit visé | État |
|---|---|---|
| Passerelle MCP + OAuth/consentement | Render Free (à côté de Quantum Chat) | Prototypes locaux prouvés, pas encore déployés |
| Base du compte (clients, scopes, appairages, journal) | MongoDB Atlas Free (déjà utilisé par Quantum Chat) | À brancher, persistance à prouver |
| Quantum Chat (compte unique) | Render Free + Atlas Free, déjà en ligne | Phase 0 à terminer (compte, fermeture des inscriptions, clé IA) |
| Wiki-AI | Lovable / Supabase (existant) | Compte séparé à lier, pas encore unifié |
| Hub skills / Releases | Lecture GitHub | Sources réelles à brancher |
| Relais appareils | Même passerelle (WebSocket sortante des appareils) | Prototype protocole, chiffrement bout en bout à implémenter |
| Relais stdio | Machine de l'utilisateur (Node, zéro dépendance) | Prototype prouvé en local |

Aucune URL publique définitive n'existe encore ; le domaine et l'adresse MCP
finale sont une décision du propriétaire. Tant qu'elle n'est pas prise et
déployée, on ne promet ni disponibilité ni compatibilité client réelle.

## Limites honnêtes du gratuit

### Sommeil et latence (le point dur)

- Render Free **dort après inactivité** ; le réveil prend de l'ordre de
  **~50 s**. Or certains clients IA abandonnent bien avant (timeouts de
  l'ordre de 10 s observés côté clients). Conséquence réelle : **la première
  connexion après une période d'inactivité peut échouer**, puis réussir au
  réessai une fois le service réveillé.
- Ce n'est pas réglable par du code dans la passerelle. Options, par ordre de
  préférence : hébergement toujours éveillé (petit serveur dédié ou niveau
  gratuit qui ne dort pas — à décider par le propriétaire), auto-hébergement
  sur la machine/VM de l'utilisateur, ou acceptation documentée du
  « premier appel lent ». Les contournements type ping permanent pour
  empêcher le sommeil sont fragiles et contraires à l'esprit des niveaux
  gratuits : on ne construit pas dessus sans décision explicite.
- Même effet côté Quantum Chat hébergé au même endroit : la liaison de
  compte et les outils `chat.*` héritent du même réveil.

### Quotas et plafonds

- Atlas Free : stockage et connexions plafonnés — suffisant pour un usage
  personnel (comptes, scopes, journal borné), pas pour un service public à
  grande échelle. Le journal doit être borné/purgeable dès le départ.
- Render Free : CPU/mémoire modestes, bande passante limitée, pas de disque
  persistant garanti — **rien d'important ne vit sur le disque de
  l'hébergeur** ; tout état durable va dans la base du compte.
- GitHub (hub/releases en lecture) : rate-limits d'API ; prévoir cache et
  réponses dégradées propres plutôt que des erreurs en cascade.
- Les niveaux gratuits peuvent changer leurs conditions, réduire leurs
  quotas ou disparaître : l'auto-hébergement open source est la porte de
  sortie permanente, et le module ne doit dépendre d'aucune fonction
  propriétaire d'un hébergeur.

### Disponibilité et support

- Aucune garantie de disponibilité (pas de SLA gratuit) : maintenance,
  redéploiements et incidents de l'hébergeur coupent le MCP sans préavis.
  Les apps Quantum, elles, continuent de marcher localement — le MCP est un
  accès supplémentaire, jamais un point de passage obligé pour utiliser
  Search ou Chat.
- Appareil éteint, hors ligne ou app fermée = outils `search.*`/`desktop.*`
  indisponibles, proprement signalés. Le gratuit ne change rien à cette
  réalité physique.
- Sauvegardes : sur les niveaux gratuits, l'export de la base est manuel.
  Avant chaque migration (voir `03`), export prouvé, pas supposé.

### Sécurité sur hébergement gratuit

- HTTPS fourni par l'hébergeur ou le domaine ; sans HTTPS réel, pas
  d'OAuth en production. Les prototypes dev (stockage mémoire, session
  simulée) ne se déploient **jamais** tels quels.
- Secrets uniquement dans les variables d'environnement de l'hébergeur /
  coffre sécurisé, jamais dans le dépôt, la doc ou les exemples.
- Rate-limit et anti-abus dès le départ (par compte+client, enregistrement
  dynamique inclus) : un niveau gratuit partagé se fait fermer pour abus
  plus vite qu'un serveur dédié.

## Ordre de déploiement sûr

1. **Phase 0 compte** : compte du propriétaire créé sur Quantum Chat,
   inscriptions publiques fermées, clé IA ajoutée seulement après, message
   réel + persistance après redémarrage prouvés.
2. **Choix d'hébergement éveillé** (ou acceptation écrite du sommeil) et du
   domaine/URL MCP définitive.
3. Assembler passerelle + OAuth + UI compte en un service, persistance réelle
   branchée, HTTPS actif.
4. Brancher les sources lecture réelles (hub, releases), tester MCP
   Inspector, puis un client IA réel (Muse), puis Codex/Claude.
5. Appareils Search/Desktop par QR + relais chiffré, QSYNC1 vérifiées à
   chaque build Search (checklist `04`).
6. Actions avec approbation, audit sécurité, documentation publique.

Chaque étape se déclare avec ses preuves et son non-vérifié. Tant que les
étapes 1–4 ne sont pas prouvées sur l'hébergement réel, l'état correct à
annoncer est : **« prototypes locaux prouvés, production pas encore »**.
