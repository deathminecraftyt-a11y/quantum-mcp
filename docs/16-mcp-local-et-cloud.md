# 16 — MCP Quantum en local et en cloud

Le MCP Quantum existe en **deux modes, au choix de chaque personne** :
local sur son appareil, cloud public, ou les deux. Même catalogue
d'outils dans les deux cas.

## En simple

| | Local (ton appareil) | Cloud (grand public) |
|---|---|---|
| Où tourne le MCP | Sur ton ordinateur | Sur le serveur public Quantum (Vercel) |
| Pour quelle IA | IA locale : Claude Desktop, client MCP sur ton appareil | IA en ligne : Claude web, app mobile, Muse… |
| Adresse | Aucune : l'IA lance le programme directement (stdio) | `https://quantum-mcp-nlox.vercel.app/mcp` |
| Compte / connexion | Aucune clé à fournir, secrets générés sur l'appareil | Compte Quantum + approbation OAuth |
| Quota | Aucun (pas d'Upstash) | Quotas du serveur public |
| Données | Chez toi, dans `~/.quantum-mcp` | Côté serveur public |
| Limite | Marche seulement appareil allumé, sur cet appareil | Marche partout, dépend du serveur |

Une IA en ligne (Claude sur le web) **ne peut pas** entrer dans ton
appareil : pour elle, le cloud est obligatoire. Une IA locale
(Claude Desktop) peut utiliser le mode local, plus rapide et privé.

## Mode local — installation en une commande

Prérequis : Node.js 20 ou plus. Aucune dépendance à installer
(zéro dépendance), aucune clé, aucun compte.

```bash
git clone https://github.com/deathminecraftyt-a11y/quantum-mcp.git
cd quantum-mcp
node server/stdio.js
```

Le serveur parle MCP sur stdin/stdout (stdio) ; les logs vont sur
stderr. Au premier lancement il crée `~/.quantum-mcp/` (données +
secrets générés sur l'appareil, fichier `secrets.json` en mode 0600,
jamais affichés). `QUANTUM_MCP_LOCAL_DATA_DIR` change l'endroit.

### Claude Desktop

Dans `claude_desktop_config.json` (voir
[`examples/claude-desktop-quantum-mcp.json`](../examples/claude-desktop-quantum-mcp.json),
remplacer le chemin) :

```json
{
  "mcpServers": {
    "quantum": {
      "command": "node",
      "args": ["/chemin/vers/quantum-mcp/server/stdio.js"]
    }
  }
}
```

### Client MCP générique (stdio)

Même principe partout : commande `node`, argument
`…/quantum-mcp/server/stdio.js`, transport stdio, aucun en-tête
d'autorisation. Voir
[`examples/client-generique-quantum-mcp.json`](../examples/client-generique-quantum-mcp.json).

### Autorisations locales (scopes)

Par défaut : lecture hub/releases/chat/wiki/search/écosystème +
YourCut lecture/écriture. Pour restreindre ou élargir :

```bash
QUANTUM_MCP_LOCAL_SCOPES="quantum:hub:read quantum:wiki:read" node server/stdio.js
```

Les outils sensibles gardent la même protection qu'en cloud :
`approved=true` déclaré par l'IA ne suffit pas, l'approbation exacte
reste exigée (fail-closed).

### Appareils YourCut / Quantum Search en local

Les outils `yourcut.*` et `search.*` existent en local. Sans appareil
appairé à **cette instance locale**, ils répondent proprement
« aucun appareil lié » (prouvé : `yourcut.status` dégradé, 0 appareil).
L'appairage appareil se fait aujourd'hui contre l'instance cloud
(compte Quantum) ; l'appairage direct contre l'instance locale stdio
n'est **pas encore prouvé** — limite honnête, pas une promesse.

## Mode cloud — grand public

Adresse MCP : `https://quantum-mcp-nlox.vercel.app/mcp`
(OAuth compte Quantum, approbation par scopes, aucun client ID à
copier : enregistrement dynamique). C'est le mode à donner à une IA
en ligne type Claude web : ajouter un connecteur MCP distant avec
cette URL, se connecter, approuver.

Le cloud n'a pas été modifié par l'ajout du mode local : même
serveur, même OAuth, même store (Upstash + repli mémoire).

## Les deux ensemble

Mêmes outils, même compte Quantum côté cloud, usage perso en local à
la maison et cloud dehors / IA en ligne. **Limite actuelle, écrite
clairement** : il n'y a pas encore de synchronisation automatique
entre l'état local (`~/.quantum-mcp`) et l'état cloud (appairages,
autorisations). Chaque instance a ses propres appairages. La sync
local↔cloud est un chantier séparé, non codé à ce jour.

## Sécurité

- Local : aucun port réseau ouvert par le mode stdio, aucun secret à
  taper, secrets générés sur l'appareil et jamais journalisés.
- Ne jamais exposer le mode local sur internet tel quel : pour un
  accès distant, utiliser le cloud (OAuth) ou un tunnel authentifié.
- Licence du dépôt : inchangée par cet ajout (voir le dépôt).
