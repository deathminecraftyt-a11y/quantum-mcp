# 15 — Outils YourCut : phase B serveur (activation A+B)

Suite de `docs/14-yourcut-compte-preparation.md` (phase A compte).
Même activation `QUANTUM_YOURCUT_ACCOUNT` (**actif par défaut**,
kill-switch `=0`) : kill-switch posé = aucun scope yourcut en découverte, 0 outil
`yourcut.*` en `tools/list` (même `quantum:full`), endpoints
`/yourcut/*` en 404, `/whoami` en 404. Feu vert Nlox du 2026-12-22
19:54 : ce lot s'active au déploiement, sans variable à poser côté
hébergeur ; rollback = `QUANTUM_YOURCUT_ACCOUNT=0` + redéploiement.

## Ce qui est codé

- **74 outils de montage branchés** (miroir du manifeste YourCut-ai
  `docs/mcp-quantum/manifeste.json`, statut `branche`, + specs
  `yourcut/mcp/server.py`) dans `server/data/yourcut-tools.json`,
  exposés par `server/src/yourcut-tools.js` avec leurs schémas
  d'entrée/sortie réels, scope (`quantum:yourcut:read|write`) et
  niveau d'approbation (`none|plan|enhanced`) du manifeste.
- **Exclus honnêtement** (déclarés non branchés, absents de
  `tools/list`, refus typé `tool_not_available` si dispatchés) :
  `yourcut.voice_generate`, `yourcut.render_create`,
  `yourcut.export_interchange`. Communauté `yourcut.community_*`
  absente aussi (backend non prouvé, docs/13).
- **7 outils méta** : `yourcut.status`, `yourcut.capabilities`,
  `yourcut.device_status`, `yourcut.pairing_start`,
  `yourcut.pairing_status`, `yourcut.device_revoke`,
  `yourcut.command_status`.
- **Relais appareil** (`server/src/yourcut-device.js`, contrat client
  `yourcut/mcp/relay.py`) : appairage par code usage unique 10 min
  (`POST /yourcut/pair/claim`), poll/result/revoke authentifiés par
  jeton d'appareil hashé serveur, capacités annoncées intersectées
  avec les 74 actions (brut shell/command_run et les 3 exclus jamais
  dispatchés), file par appareil, résultat borné 8 Mio, erreur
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
- **CLI** : `quantum yourcut <commande>` dans l'allowlist
  (`cli.catalog`/`cli.run`, scope cible re-contrôlé, arguments JSON
  séparés, aucun shell/subprocess) ; masquée kill-switch =0 côté
  serveur et dans le catalogue hors ligne sans
  le défaut local (kill-switch `QUANTUM_YOURCUT_ACCOUNT=0` pour masquer). `quantum yourcut community …`
  reste inconnu.
- **Guide v1.22.0** (`ecosystem.guide`/parité/docs
  `guide-ia-obligatoire/07-yourcut-montage.md`) : commandes, parité,
  un exemple valide par outil, workflow montage, approbations,
  erreurs — parité testée diff = ∅. Texte conditionnel honnête :
  surface visible seulement drapeau allumé + scope accordé.

## Preuves (branche)

`server/test/yourcut-tools.test.js` : registre 74+7, exclus absents,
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
