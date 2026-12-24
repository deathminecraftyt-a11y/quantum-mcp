# 15 — Outils YourCut : phase B serveur (activation A+B)

Suite de `docs/14-yourcut-compte-preparation.md` (phase A compte).
Même activation `QUANTUM_YOURCUT_ACCOUNT` (**actif par défaut**,
kill-switch `=0`) : kill-switch posé = aucun scope yourcut en découverte, 0 outil
`yourcut.*` en `tools/list` (même `quantum:full`), endpoints
`/yourcut/*` en 404, `/whoami` en 404. Feu vert Nlox du 2026-12-22
19:54 : ce lot s'active au déploiement, sans variable à poser côté
hébergeur ; rollback = `QUANTUM_YOURCUT_ACCOUNT=0` + redéploiement.

## Ce qui est codé

- **92 outils de montage dispatch branchés** (miroir du manifeste YourCut-ai
  `docs/mcp-quantum/manifeste.json`, statut `branche`, + specs
  `yourcut/mcp/server.py`) dans `server/data/yourcut-tools.json`,
  exposés par `server/src/yourcut-tools.js` avec leurs schémas
  d'entrée/sortie réels, scope (`quantum:yourcut:read|write`) et
  niveau d'approbation (`none|plan|enhanced`) du manifeste.
- **Inclus (2026-12-23)** : SoundCraft DAW (6 outils audio pro) et
  `yourcut.voice_generate`, `yourcut.render_create`,
  `yourcut.export_interchange` en approbation renforcée.
  Communauté `yourcut.community_*` absente (backend non prouvé).
- **7 outils récents (85 → 92 dispatch, 2026-12-23)** :
  proxies `yourcut.asset_proxy_create` (écriture, enhanced : proxy
  540p d'un asset vidéo, rejeu `already_created`, export toujours en
  pleine résolution), `yourcut.asset_proxy_status` (lecture, aucune
  approbation : mode actif, source servie, proxy présent/périmé) et
  `yourcut.asset_proxy_toggle` (écriture, enhanced : bascule projet
  proxy/original, aucun fichier supprimé) ; multicam
  `yourcut.multicam_create` (écriture, enhanced : 2 à 9 angles
  synchronisés audio ou alignés en tête, nouvelle timeline aplatie
  V1 rendable, coupes figées à la création, pas une structure
  multicam FilmCraft) et `yourcut.multicam_get` (lecture, aucune
  approbation : angles, lags mesurés, segments, angle actif) ;
  Lottie `yourcut.lottie_import` (écriture, enhanced : `.json`/
  `.lottie` déjà déposé, `asset_id` + sha256 exacts, import
  EffectCraft, rendu timeline de la comp non promis) et
  `yourcut.lottie_export` (écriture, enhanced : Lottie JSON ou
  dotLottie dans `exports/`, `warnings` de pertes, jamais
  d'écrasement). Total : 92 dispatch + 7 méta = **99 `yourcut.*`**,
  registre **206 outils** (107 hors YourCut).
- **Matrice YourCut** : **555/1323 — harnais local, D1 tranchée, réserve 44+8**
  (recompteur réconcilié ; 560/555 possibles selon la décision D1,
  lignes Lottie non comptées dans le dénominateur 1320 tant que D1
  n'est pas tranchée). Ne jamais annoncer ce compteur comme
  « utilisable par une IA » : promotion seulement après déploiement,
  retest indépendant et D1 tranchée.
- **7 outils méta** : `yourcut.status`, `yourcut.capabilities`,
  `yourcut.device_status`, `yourcut.pairing_start`,
  `yourcut.pairing_status`, `yourcut.device_revoke`,
  `yourcut.command_status`.
- **Relais appareil** (`server/src/yourcut-device.js`, contrat client
  `yourcut/mcp/relay.py`) : appairage par code usage unique 10 min
  (`POST /yourcut/pair/claim`), poll/result/revoke authentifiés par
  jeton d'appareil hashé serveur, capacités annoncées intersectées
  avec les 92 actions dispatch (brut shell/command_run jamais dispatché), file par appareil, résultat borné 8 Mio, erreur
  appareil assainie (allowlist `approval_request_id`, niveau, action,
  scope manquant, champs). Un compte ne voit que ses appareils et
  commandes (refus sans oracle, vecteur 12).
- **Enforcement** : drapeau → scope (absent de `tools/list` sans lui,
  `insufficient_scope` nommant le scope à l'appel direct, vecteurs
  5-6) → appareil lié (`device_not_linked`, rien inventé) → capacité
  annoncée (`unsupported_action`) → plan/hash/révision ou
  `approval_request_id` **sur l'appareil** (vecteur 7 : sans
  approbation, `approval_required`, rien exécuté). Scope ≠
  approbation ; élicitation exacte dans l'app IA en plus pour
  plan/enhanced et `device_revoke`, jamais « Tout accepter » session ;
  `plan_preview` dry-run exempté d'élicitation.
- **CLI** : `quantum yourcut <commande>` pour les 99 `yourcut.*`
  dans l'allowlist (204 commandes dispatchables au total)
  (`cli.catalog`/`cli.run`, scope cible re-contrôlé, arguments JSON
  séparés, aucun shell/subprocess) ; masquée kill-switch =0 côté
  serveur et dans le catalogue hors ligne sans
  le défaut local (kill-switch `QUANTUM_YOURCUT_ACCOUNT=0` pour masquer). `quantum yourcut community …`
  reste inconnu.
- **Guide v1.53.0** (`ecosystem.guide`/parité/docs
  `guide-ia-obligatoire/07-yourcut-montage.md`) : commandes, parité,
  un exemple valide par outil, workflow montage, approbations,
  erreurs — parité testée diff = ∅. Texte conditionnel honnête :
  surface visible seulement drapeau allumé + scope accordé.

## Preuves (branche)

`server/test/yourcut-tools.test.js` : registre 92 dispatch + 7 méta
= 99 `yourcut.*` (206 outils au total, 107 kill-switch =0),
communauté absente,
scopes/approbations miroir, kill-switch =0 (0 outil même full,
endpoints 404), drapeau allumé (lecture/write filtrés par scope,
appel write en read refusé), appairage claim→poll→result bout-en-bout
via HTTP, dispatch lecture, `approval_required` avec détails
assainis, isolation compte A/B, révocation appareil et compte,
capacité non annoncée, CLI allowlist sans shell. Suite complète verte
kill-switch =0 (non-régression live).

## Reste avant activation (hors cette branche)

1. Porte d'entrée du plan d'activation (décision Nlox, YourCut
   fini/prouvé, origine PWA/`yourcut-web`, `client_id` définitifs).
2. Allowlist + version du connecteur Muse (`custom.quantum-mcp`)
   dans le même lot que le déploiement, jamais avant.
3. Poser le drapeau côté hébergeur, prouver en live les vecteurs
   5-7 et 11-12 (compte de test, appareil réel), sans annonce.
4. Côté client : cocher `preuves_serveur` une à une, relancer les
   suites connexion ; Nlox ne saisit jamais de `client_id`.

Rollback : poser `QUANTUM_YOURCUT_ACCOUNT=0` coupe scopes, outils,
relais et `/whoami` sans toucher au produit ; aucun secret à faire
tourner (clients publics, jetons d'appareil révocables).
