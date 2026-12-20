# 04 — Checklist obligatoire à chaque mise à jour de Quantum-Search

À passer **à chaque build** de Quantum-Search (Android ou desktop) qui touche
à l'app, avant de déclarer la mise à jour bonne. Objectif : prouver que
l'update n'a ni supprimé le MCP, ni cassé son contrat, ni perdu les données
de l'utilisateur. Une case non vérifiée se dit « non vérifié », jamais
« fait ». Copier cette liste dans le rapport de build et la cocher avec les
preuves (sorties de tests, captures, versions).

## Avant le build

- [ ] Version d'app, version de protocole relais annoncée et version de
      protocole MCP supportée notées dans le rapport de build.
- [ ] Changements touchant l'adaptateur Search listés explicitement
      (onglets, capture, extraction DOM, pont JS, permissions, service au
      premier plan). « Aucun » est une réponse acceptable, mais écrite.
- [ ] Aucun outil, scope ou endpoint MCP supprimé/renommé dans ce build sans
      dépréciation préalable au journal des changements (voir `02`/`03`).
      Si un outil ne peut pas encore être fourni : il répond
      « temporairement indisponible », il ne disparaît pas du registre.
- [ ] Clé de signature inchangée, ou changement annoncé avec procédure de
      réinstallation + ré-appairage écrite pour les utilisateurs existants
      (le précédent du 2026-12-17 ne doit pas se répéter en silence).
- [ ] Resync depuis GitHub fait avant tout push local (le snapshot local peut
      être en retard sur la version déployée).

## Données et sauvegardes

- [ ] **Sauvegardes QSYNC1 vérifiées** sur ce build : export puis import
      réel réussis, avant de dire « sauvegardes vérifiées ».
- [ ] Réglages MCP locaux conservés après update par-dessus l'ancienne
      version : activation, interrupteurs par outil, listes par domaine,
      approbations « toujours ce site ».
- [ ] Appairage existant toujours valide après update (même compte, même
      appareil reconnu) ; ou ré-appairage QR/code prouvé de bout en bout si
      la réinstallation était imposée.
- [ ] Journal local d'activité MCP conservé et consultable ; aucune purge
      silencieuse.
- [ ] Onglets, historique et données de navigation intacts après update
      (l'update MCP ne doit rien coûter au navigateur lui-même).

## Contrat et tests

- [ ] Tests de contrat du module au vert (`tests/` + packages concernés),
      sortie réelle jointe au rapport — pas un résumé.
- [ ] Tests unitaires/instrumentés Search touchant l'adaptateur au vert
      (JSON-RPC, auth, permissions, blocages).
- [ ] `tools/list` vérifié dans les trois états : appareil en ligne autorisé
      (outils présents), appareil hors ligne (outils absents ou erreur typée
      propre), scope non accordé (outil invisible).
- [ ] Outils lecture prouvés sur page réelle/fixture : `search.tabs_list`,
      `search.tab_read`, `search.page_search` (+ capture si exposée).
- [ ] Outils action prouvés avec approbation : carte affichée, refus
      respecté, « une fois / session / tout accepter session » honorés,
      défaut = refus.
- [ ] **Blocages durs prouvés**, y compris après « Tout accepter » : onglet
      privé invisible (sans fuite de titre/URL), domaine sensible bloqué,
      champ mot de passe/paiement/OTP jamais lu ni rempli, texte saisi jamais
      journalisé.
- [ ] Contenu de page marqué données non fiables dans les réponses.
- [ ] Ancienne version d'app encore acceptée par la passerelle (ou erreur
      « trop ancien » typée et propre) : pas de casse pour les utilisateurs
      pas encore à jour.

## Sécurité et réseau

- [ ] Aucun port ouvert sur l'appareil : connexion sortante uniquement vers
      le relais ; serveur local éventuel limité à localhost/LAN avec jeton,
      contrôle `Host`/`Origin` anti-DNS-rebinding actif.
- [ ] Service au premier plan + notification visible quand le connecteur est
      actif ; bouton « Tout arrêter » fonctionnel, sessions coupées
      immédiatement.
- [ ] Révocation prouvée : révoquer l'appareil ou le client IA coupe l'accès
      tout de suite, reconnexion refusée.
- [ ] Aucun secret nouveau dans le dépôt, les logs ou le rapport de build
      (jetons, clés, mots de passe) ; secrets d'appairage stockés hashés
      côté serveur.

## Livraison

- [ ] Entrée au journal des changements du module si le contrat, le registre
      ou les planchers ont bougé (voir `03`).
- [ ] Rapport de build publié avec : versions, preuves de tests, cases
      cochées, et la liste explicite du **non-vérifié** (appareil réel,
      client IA réel, réseau réel…).
- [ ] Rollback possible : version précédente réinstallable/redéployable sans
      perte de compte, d'appairages ni de sauvegardes QSYNC1.
- [ ] Si une case échoue : la mise à jour n'est pas déclarée bonne. On
      corrige l'adaptateur ou on livre avec l'outil en « temporairement
      indisponible » annoncé — on ne livre pas une suppression silencieuse.
