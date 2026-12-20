# 05 — Intégration : compte unique, URL unique, « Tout accepter »

## Le modèle en une phrase

**Un seul compte Quantum, une seule URL MCP, un seul écran de consentement.**
L'utilisateur lie chaque service Quantum à son compte une fois, ajoute l'URL
unique dans son IA, approuve — et l'IA voit les outils de tous les services
liés, selon les scopes accordés. Aucun client ID, aucune clé à copier, aucun
connecteur par service.

> État au 2026-12-20 : modèle et prototypes prouvés en local (OAuth +
> consentement, UI compte lié, relais appareils, relais stdio). Le compte
> réel, l'URL publique définitive et la liaison des vrais services restent à
> brancher (phase 0 ci-dessous). Les URL citées sont des exemples provisoires.

## Compte unique

- Le **compte Quantum** est la racine de confiance : identité, services
  liés, appareils appairés, clients IA autorisés, scopes, journal,
  révocation. Pas de compte, pas de MCP — aucun accès anonyme.
- Création/connexion : « Continuer avec Google » ou e-mail + mot de passe,
  sur le service qui porte déjà les comptes (Quantum Chat). Ce compte devient
  le compte unique de tous les services ; on ne crée pas un compte par app.
- Sécurité du compte : sessions listées et révocables, alerte nouvelle
  connexion, MFA optionnelle à terme. Suppression du compte = révocation
  immédiate de tous les jetons MCP et appairages (les données locales des
  apps ne sont pas touchées).
- **Phase 0 bloquante avant toute ouverture** : compte du propriétaire créé,
  inscriptions publiques fermées, puis seulement clés IA ajoutées et preuves
  (message réel, persistance après redémarrage). Le MCP ne doit jamais
  exposer un compte à inscriptions ouvertes.

## Liaison par service

Dans chaque service, **Réglages → Compte Quantum** :

- état « lié / non lié », photo/nom du compte, appareils, connexions IA ;
- bouton **Délier** (ce service seulement : ses outils disparaissent du MCP
  immédiatement, les autres services restent liés) ;
- bouton **Révoquer partout** (tous les clients IA et appareils).

Parcours de liaison :

1. Première ouverture du service → « Se connecter avec Quantum » → même écran
   de consentement que les clients IA → service lié.
2. Quantum-Search / Desktop (appareils) : QR code ou code court scanné/saisi
   depuis le compte déjà connecté ; appairage à usage unique, durée courte,
   secret d'appareil montré une fois et stocké hashé côté serveur.
3. Un service non lié n'expose **aucun** outil : `tools/list` ne montre que
   les services liés ∩ scopes accordés ∩ appareils en ligne.

Services et préfixes d'outils : `search.*` (Quantum-Search), `chat.*`
(Quantum Chat), `code.*` (Quantum Code, approbation par action), `wiki.*`
(Wiki-AI), `desktop.*` (Quantum Desktop), `hub.*` (hub de skills),
`releases.*` (releases). Lecture par défaut ; envoi/édition/action décochés
par défaut.

## URL unique

- Une seule adresse à ajouter dans le client IA, de la forme
  `https://<domaine-quantum>/mcp` (domaine définitif à choisir ; en attendant
  un sous-domaine d'hébergement gratuit provisoire). Nom affiché dans les
  clients : **Quantum**.
- Le client découvre tout tout seul : métadonnées
  `/.well-known/oauth-protected-resource`, enregistrement dynamique
  (DCR/CIMD), redirection vers la page Quantum, consentement, jeton. C'est le
  même parcours que les autres MCP (Composio, Opera) — l'utilisateur ne voit
  jamais un champ « client ID ».
- Une fois publiée, l'URL **ne change plus** sans redirection permanente
  (voir `02` §6) : c'est l'adresse collée dans les clients des utilisateurs.
- Clients stdio uniquement (Claude Desktop…) : même URL, via le relais
  stdio local ; l'utilisateur ne gère toujours qu'une seule connexion
  Quantum.

## Écran de consentement et « Tout accepter »

Trois boutons, toujours visibles, dans cet ordre :

- **« Tout accepter »** (principal) : un clic coche tous les services et
  outils demandés (lecture + actions) et approuve. Pour l'IA de confiance.
- **« Tout refuser »** : rien n'est accordé, le client repart sans jeton.
- **« Choisir »** : cases une par une, par service et par niveau ; actions
  décochées par défaut ; durée au choix (session / 30 jours / jusqu'à
  révocation — défaut à confirmer par le propriétaire).

Même trio dans chaque app quand une IA demande une action sur l'appareil :
**Tout accepter pour cette session / Accepter une fois / Refuser**.
« Tout accepter » ne dure que la session, sauf choix explicite « toujours »
dans le compte.

Garde-fous non négociables, même avec « Tout accepter » :

- mots de passe, paiements, OTP et onglets privés restent bloqués en dur ;
- l'autorisation est revérifiée à chaque appel d'outil, pas seulement à la
  connexion ;
- tout est journalisé : qui, quand, quels scopes, quels appels ; notification
  au compte à chaque nouvelle IA acceptée ;
- révocation possible à tout moment, effective immédiatement (jetons courts
  + liste de révocation vérifiée à chaque appel).

## Page « Connexions IA » du compte

Un seul endroit pour tout voir et tout couper : chaque client IA (nom,
scopes, dernier usage, **Révoquer**), chaque appareil appairé, chaque service
lié (**Délier**), le journal complet (consultable, exportable, purgeable),
et **Révoquer partout**. Délier un service ou révoquer un client ne touche
ni aux données locales des apps, ni aux autres services/clients.

## Parcours utilisateur, simplement

1. Créer le compte Quantum (« Continuer avec Google »).
2. Dans chaque Quantum (Chat, Search, Wiki-AI…), Réglages → Compte Quantum →
   Se connecter. C'est lié.
3. Dans l'IA (Muse, Codex, Claude…), ajouter le connecteur **Quantum** avec
   son URL unique.
4. L'écran Quantum s'ouvre : se connecter, puis **« Tout accepter »** (ou
   Choisir). Terminé : l'IA voit les outils de tous les services liés.
