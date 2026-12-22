# CLI Quantum locale

```bash
node cli/quantum.mjs catalog          # toutes les commandes (JSON)
node cli/quantum.mjs catalog wiki     # projet Wiki-AI seulement
QUANTUM_YOURCUT_ACCOUNT=1 node cli/quantum.mjs catalog yourcut  # YourCut (miroir du drapeau serveur)
QUANTUM_MCP_TOKEN=… node cli/quantum.mjs run "quantum wiki search" '{"query":"Quantum"}'
```

Derrière le MCP unique : `cli.catalog` / `cli.run`, scopes et approbations
re-contrôlés côté serveur, aucun shell. Commandes YourCut
(`quantum yourcut <commande>`) seulement si le serveur a activé le
drapeau YourCut et accordé le scope ; le catalogue hors ligne les masque
sans `QUANTUM_YOURCUT_ACCOUNT=1` local. Détail : `docs/11-cli-quantum.md`.
