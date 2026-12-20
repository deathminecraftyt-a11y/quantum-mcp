# 02 — Règles de compatibilité

Ces règles protègent trois publics à la fois : les **clients IA** déjà
connectés (Muse, Codex, Claude…), les **appareils** pas encore mis à jour
(Quantum-Search Android/desktop), et les **services** liés au compte. Le
principe : **on ajoute, on déprécie proprement, on ne casse jamais en
silence.**

## 1. Protocole MCP

- Transport principal : **Streamable HTTP** (un endpoint `POST /mcp`),
  réponses JSON ou flux SSE selon la demande. Le SSE hérité (`GET /sse` +
  `POST /messages`) n'est qu'un mode de compatibilité optionnel pour vieux
  clients, jamais le défaut.
- **Négociation de version obligatoire** à `initialize` : la passerelle
  répond la plus haute version commune entre ce que le client propose et ce
  qu'elle supporte. Version inconnue ou trop ancienne → refus propre listant
  les versions supportées, pas de comportement indéfini.
- Les clients stdio (Claude Desktop…) passent par le **relais stdio**
  (`quantum-mcp-relay`) : stdout = protocole uniquement, journaux sur stderr,
  session et version propagées. Le relais ne contient aucun secret en dur ;
  le jeton éventuel vient de l'environnement et n'est jamais journalisé.
- Auth : **OAuth 2.1 + PKCE S256 obligatoire**, enregistrement dynamique
  (DCR, RFC 7591) et/ou CIMD, métadonnées
  `/.well-known/oauth-protected-resource` (RFC 9728), resource indicator
  (RFC 8707), `iss` (RFC 9207), révocation (RFC 7009). **Aucun client ID à
  fournir par l'utilisateur, aucun passthrough de jeton** vers les services.
- Access token court (15 min), refresh rotatif avec détection de
  réutilisation (réutilisation = révocation de toute la famille). Scopes
  vérifiés **à chaque appel**, pas seulement à la connexion.

## 2. Outils : ajouts libres, retraits encadrés

- **Nom = identité** : `search.tabs_list` ne change ni de nom ni de sens.
  Renommer = nouvel outil + dépréciation de l'ancien. Les alias sans préfixe
  éventuels sont de la compatibilité, pas une seconde identité.
- **Ajouter** un outil, un champ de sortie, un paramètre optionnel : libre,
  sans rupture. Les clients anciens ignorent ce qu'ils ne connaissent pas.
- **Interdit sans rupture majeure** (voir `03`) : supprimer un outil,
  supprimer/renommer un champ, rendre obligatoire un paramètre optionnel,
  resserrer un schéma d'entrée, changer le sens d'un code d'erreur, exiger un
  scope plus fort pour le même outil.
- **Dépréciation** : l'outil reste fonctionnel, marqué déprécié dans le
  registre et la doc, avec son remplaçant et la version de retrait prévue.
  Retrait seulement après au moins un cycle de version majeur annoncé, et
  jamais dans la même livraison que l'annonce.
- Chaque outil déclare : schéma JSON d'entrée, scope requis, niveau de risque
  (lecture / action / destructeur), service d'origine, version
  d'introduction. Un outil non déclaré au registre n'existe pas.
- `tools/list` ne montre que ce qui est **réellement disponible et
  autorisé** : service lié au compte, scope accordé, appareil en ligne le cas
  échéant. Un outil désactivé n'apparaît pas ; un outil autorisé mais
  temporairement indisponible répond une erreur typée, il ne disparaît pas
  sans trace.

## 3. Scopes

- Format `quantum:<service>:<niveau>` (`quantum:search:read`,
  `quantum:search:act`, `quantum:chat:read`, `quantum:chat:send`,
  `quantum:code:act`, `quantum:wiki:read`, `quantum:wiki:edit`,
  `quantum:hub:read`, `quantum:releases:read`, `quantum:desktop:read`…).
- Un scope accordé ne perd jamais de droits en silence et n'en gagne jamais
  sans nouveau consentement. Élargir ce qu'un scope couvre = nouveau
  consentement demandé à l'utilisateur.
- Lecture et action sont des scopes **séparés** ; l'action n'est jamais
  implicite dans la lecture, même avec « Tout accepter » passé (voir `05`).
- Retirer un scope suit la même dépréciation que les outils ; les jetons
  existants restent valides jusqu'à expiration/révocation, sans droits
  supplémentaires.

## 4. Appareils et versions anciennes

- L'appareil annonce à la connexion : type (Search Android/desktop), version
  d'app, version de protocole relais, outils fournis. La passerelle ne lui
  demande que ce qu'il déclare savoir faire.
- **Ancien appareil, nouvelle passerelle** : les outils qu'il ne connaît pas
  sont absents de son `tools/list` ; ceux qu'il connaît continuent de
  marcher. On ne force pas une mise à jour d'app pour garder l'existant.
- **Nouvel appareil, ancienne passerelle** : négociation à la baisse ; les
  nouveautés attendent la passerelle, rien ne casse.
- Plancher de support : une version de protocole relais reste supportée au
  moins jusqu'à la version majeure suivante du module. Passé le plancher,
  l'appareil reçoit une erreur typée « trop ancien, mettre à jour
  Quantum-Search » — et le compte, les autres services et les clients IA ne
  sont pas affectés.
- Réinstallation / nouvelle clé de signature : l'appareil se ré-appaire au
  même compte (QR/code) ; ses anciens secrets d'appairage sont révoqués, les
  scopes des clients IA sont inchangés.

## 5. Erreurs et contenu

- Erreurs **typées et stables** (code + message humain) : scope manquant,
  appareil hors ligne, appareil trop ancien, blocage dur, rate-limit
  (`429` + `Retry-After`), corps trop grand, type de contenu refusé. Un code
  d'erreur publié ne change pas de sens.
- Contenu externe (pages web, conversations) toujours marqué **données non
  fiables** ; aucune action ne découle d'instructions trouvées dans une page
  sans approbation.
- **Blocages durs inconditionnels**, quelle que soit la version ou le
  consentement : mots de passe, paiements, OTP, onglets privés (sans fuite de
  titre/URL), domaines sensibles configurés, champs sensibles en saisie. Le
  texte saisi n'est jamais journalisé ni retourné.
- Limites stables et documentées : taille de réponse max, timeout par outil,
  rate-limit par compte+client. Les resserrer brutalement est une rupture de
  compatibilité comme une autre : annonce + progressivité.

## 6. Ce qui casse la compatibilité (à traiter comme rupture majeure)

Suppression/renommage d'outil ou de scope · schéma d'entrée resserré ·
endpoint OAuth déplacé · URL publique changée sans redirection durable ·
plancher de protocole relevé sans période de coexistence · format de données
du compte migré sans retour arrière. Chacun exige la procédure `03`
(version majeure, migration, annonce) — et l'URL publique, une fois publiée,
ne change **jamais** sans redirection permanente : c'est l'adresse que les
utilisateurs ont collée dans leurs clients IA.
