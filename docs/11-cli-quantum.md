# CLI Quantum derrière le MCP (2026-12-21)

## Origine et licence
Méthode inspirée de **CLI-Anything** (HKUDS, https://github.com/HKUDS/CLI-Anything,
**Apache-2.0**) : analyser le backend, cartographier les actions en groupes de
commandes structurées `--json`, tester avec preuves. **Aucun code, template ni
texte tiers copié** : réimplémentation propre pour Quantum. La licence Apache-2.0
du dépôt upstream ne couvre pas les applications cibles ni les CLI du registre
public hébergées chez des tiers (licence à vérifier par harness).

## Pourquoi pas CLI-Anything tel quel dans le MCP public
Audit (lecture texte seulement, aucun script tiers exécuté) : le principe
upstream appelle le vrai logiciel en subprocess, le hub installe des paquets
(pip/npm/brew/`install_cmd` de registre) et le meta-skill pousse l'agent à
installer seul. Branché tel quel au MCP unique, ce serait un shell déguisé
offert à tout client, contraire au modèle Quantum (permission avant action,
journal, scopes). Donc : **pas d'outil install/launch/génération, pas de
commande libre**.

## Ce qui est livré (réel, testé)
- `cli.catalog` {project?} — commandes `quantum <projet> <commande>` de
  **chaque projet** (chat 22, wiki 32, search 39, hub, releases, ecosystem, cli,
  yourcut 99 activés par défaut, kill-switch serveur =0 ; 206 outils au
  total, 204 commandes dispatchables via `cli.run`, 105 sans YourCut),
  dérivées automatiquement du registre d'outils MCP, **filtrées par scopes**.
- `cli.run` {command, arguments} — dispatch d'**une** commande de l'allowlist
  vers son handler MCP existant : parse strict (aucun métacaractère shell),
  récursion `cli.*` interdite, **scope de la cible re-contrôlé**
  (`insufficient_scope` sinon), arguments validés contre l'`inputSchema`
  cible, approbations des écritures inchangées (`approved=true`,
  `approval_hash`, approbation sur l'appareil Search).
- Ajouts communautaires (guide v1.19.0) : sous-commande
  `quantum <chat|wiki|search> community <catalog|read|publish|install|remove|withdraw>`
  vers `<projet>.community_*`, mêmes garde-fous (allowlist, scope cible
  re-contrôlé, approbations inchangées, récursion interdite). Registre
  YourCut communauté `quantum yourcut community …` **non branché**
  (backend non prouvé) : absent du catalogue, `cli_command_unknown`.
- YourCut montage (phase B, guide v1.22.0, compteurs guide v1.52.0) :
  `quantum yourcut <commande>` pour les 99 outils `yourcut.*` (7 méta +
  92 montage dispatch branchés, dont les 7 récents
  `asset_proxy_create|asset_proxy_status|asset_proxy_toggle`,
  `multicam_create|multicam_get`, `lottie_import|lottie_export` :
  lecture sans approbation pour `asset_proxy_status`/`multicam_get`,
  écriture en approbation renforcée pour les 5 autres), mêmes
  garde-fous, seulement
  si la surface est activée (défaut, kill-switch =0) et le scope
  `quantum:yourcut:*` accordé ; kill-switch =0, catalogue et `cli.run`
  les masquent/refusent. Catalogue hors ligne : visibles par défaut,
  masqués avec `QUANTUM_YOURCUT_ACCOUNT=0` local.
- Programme local `cli/quantum.mjs` : `catalog [projet]` hors ligne (JSON),
  `run "quantum wiki search" '{"query":"Quantum"}'` via le MCP unique
  (`QUANTUM_MCP_TOKEN` par l'environnement, jamais affiché ni en argument).

## Limites honnêtes
- La CLI ne contrôle pas d'application locale tierce (Blender, LibreOffice…)
  et n'installe rien : elle pilote les services Quantum via le MCP.
- Un harness local typé par application (ex. LibreOffice convert) resterait
  côté Quantum Code local, avec carte de permission et journal — pas livré ici.
- YourCut : commandes phase B activées par défaut (feu vert Nlox
  2026-12-22, kill-switch `QUANTUM_YOURCUT_ACCOUNT=0`).
