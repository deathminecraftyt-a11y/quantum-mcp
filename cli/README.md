# CLI Quantum locale

```bash
node cli/quantum.mjs catalog          # toutes les commandes (JSON)
node cli/quantum.mjs catalog wiki     # projet Wiki-AI seulement
node cli/quantum.mjs catalog yourcut  # YourCut (activé par défaut, miroir serveur)
QUANTUM_YOURCUT_ACCOUNT=0 node cli/quantum.mjs catalog  # kill-switch : sans yourcut
QUANTUM_MCP_TOKEN=… node cli/quantum.mjs run "quantum wiki search" '{"query":"Quantum"}'
```

Derrière le MCP unique : `cli.catalog` / `cli.run`, scopes et approbations
re-contrôlés côté serveur, aucun shell. Commandes YourCut
(`quantum yourcut <commande>`) activées par défaut côté serveur
(kill-switch `QUANTUM_YOURCUT_ACCOUNT=0`), scope yourcut accordé requis ;
le catalogue hors ligne les masque avec `QUANTUM_YOURCUT_ACCOUNT=0` local. Détail : `docs/11-cli-quantum.md`.
