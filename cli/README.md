# CLI Quantum locale

```bash
node cli/quantum.mjs catalog          # toutes les commandes (JSON)
node cli/quantum.mjs catalog wiki     # projet Wiki-AI seulement
QUANTUM_MCP_TOKEN=… node cli/quantum.mjs run "quantum wiki search" '{"query":"Quantum"}'
```

Derrière le MCP unique : `cli.catalog` / `cli.run`, scopes et approbations
re-contrôlés côté serveur, aucun shell. Détail : `docs/11-cli-quantum.md`.
