> ARCHIVÉ — ne pas déployer. Production unique : `server/` OAuth + `packages/service-tools`.

# @quantum-mcp/gateway

Passerelle HTTP unique, **sans aucune dépendance** (Node ≥ 20, bibliothèque
standard uniquement), exposant les outils Quantum MCP en JSON-RPC 2.0
style MCP.

## Démarrage

```sh
npm start            # node src/main.js, PORT=8787 HOST=127.0.0.1 par défaut
npm test             # node --test
```

Variables d'environnement du CLI : `PORT`, `HOST`,
`QUANTUM_GATEWAY_TOKEN` (jeton Bearer unique ; jamais journalisé),
`QUANTUM_GATEWAY_SCOPES` (scopes séparés par des virgules),
`QUANTUM_GATEWAY_RATE_MAX` (requêtes/minute/appelant, défaut 120).
Parsing dans `src/config.js` : en production (`NODE_ENV=production` ou
`RENDER=true`) le jeton est **obligatoire** (≥ 16 caractères), sinon le
processus refuse de démarrer — jamais de `/mcp` anonyme public par oubli.
Sur Render, `HOST` vaut `0.0.0.0` par défaut. Déploiement :
[`../../render.yaml`](../../render.yaml) + runbook
[`../../docs/07-deploiement-render.md`](../../docs/07-deploiement-render.md).
Le CLI enregistre aussi l'outil intégré `gateway.status` (lecture seule,
aucun scope) pour prouver le chemin complet dès le déploiement.

## Endpoints (un seul serveur HTTP)

| Méthode | Chemin     | Description                                             |
|---------|------------|---------------------------------------------------------|
| POST    | `/mcp`     | JSON-RPC 2.0 : `initialize`, `ping`, `tools/list`, `tools/call`, `notifications/*` (202, sans corps) |
| GET     | `/health`  | `{status:"ok", name, version, uptimeMs, registrySource}` — public, hors rate-limit |
| GET     | `/version` | `{name, version, protocolVersions, registrySource}` — public |
| GET     | `/journal` | Journal d'audit en mémoire ; exige le scope `journal:read` |

Pas de flux SSE (`GET /mcp` → 405), pas de batch JSON-RPC, corps limité à
1 Mio par défaut (413), `content-type: application/json` exigé (415).

`initialize` négocie `protocolVersion` parmi `2025-06-18`, `2025-03-26`,
`2024-11-05` (version inconnue → la plus récente) et renvoie
`capabilities: {tools: {listChanged: false}}` + `serverInfo`.

`tools/list` pagine via `params.cursor` / `nextCursor` (taille de page
configurable, défaut 100) et **masque les outils dont l'appelant n'a pas
les scopes** (sauf `exposeUnauthorizedTools: true`).

`tools/call` prend `{name, arguments}`. Validation minimale du schéma
(champs `required`, types primitifs, `enum`). Un outil qui lève une erreur
renvoie un résultat MCP `{content:[{type:"text",…}], isError:true}`, pas
une erreur de protocole. Un retour non-`content` est emballé en texte JSON
+ `structuredContent`.

Codes d'erreur JSON-RPC : `-32700` parse, `-32600` requête invalide,
`-32601` méthode inconnue, `-32602` paramètres invalides / outil inconnu,
`-32603` interne, `-32001` non autorisé (HTTP 401), `-32003` scope
manquant (HTTP 403, `error.data.requiredScopes`), `-32029` rate-limit
(HTTP 429 + `Retry-After`).

## Registre dynamique (`../protocol`)

`createGateway()` importe dynamiquement le package frère par chemin
relatif (`../protocol`) **s'il existe** : point d'entrée résolu via
`package.json` (`exports["."]`/`main`), sinon `index.js`, `src/index.js`,
`main.js`. Exports reconnus, dans l'ordre :

1. `createRegistry()` / `createToolRegistry()` / `default()` → registre
2. `registry` / `toolRegistry` / `default` → objet registre
3. `ToolRegistry` (classe, cas réel de `../protocol`) → `new ToolRegistry()`
4. `tools` → tableau ou `Map` d'outils
5. `registerTools(registry)` → remplit un registre local

Avec le vrai `../protocol`, l'adaptateur traduit l'interface canonique :
`register(tool)` devient `register(definition, handler)`, les
`requiredScopes` transitent par `metadata.requiredScopes` (seul sac libre
des définitions protocol), une description absente est synthétisée depuis
le nom, et les noms d'outils doivent être namespacés (`service.outil`,
segments `[a-z][a-z0-9_]*`) comme l'exige protocol. `PROTOCOL_VERSION` du
package, s'il est exporté, apparaît dans `GET /version` sous
`registryProtocolVersion`. Les erreurs protocol `TOOL_NOT_FOUND` /
`INVALID_TOOL_NAME` / `VALIDATION_FAILED` sont mappées en `-32602`.

Si `../protocol` **n'existe pas**, la passerelle démarre avec le registre
local minimal ci-dessous (source `local`, visible dans `/health`) et les
outils s'enregistrent par programme. Si le package existe mais est cassé
ou n'expose aucun registre reconnaissable, le démarrage échoue bruyamment
(pas de repli silencieux).

### Interface locale minimale (canonique)

```js
// Un outil
{
  name: "echo",                       // unique, [A-Za-z0-9._-]
  description: "…",
  inputSchema: { type: "object", properties: {…}, required: […] },
  requiredScopes: ["echo:use"],       // scopes exigés de l'appelant
  handler: async (args, context) => …, // context: {subject, scopes, requestId, remoteAddress}
}

// Un registre
registry.register(tool)              // → registry (chaînable)
registry.list()                      // → descripteurs (sans handler)
registry.get(name)                   // → descripteur | undefined
registry.call(name, args, context)   // → Promise<résultat du handler>
```

Les registres étrangers sont adaptés (`adaptRegistry`) : alias acceptés
`registerTool/add/addTool`, `listTools/getTools`, `getTool`,
`callTool/invoke/execute`, collection `tools` (tableau/`Map`/objet).

## Scopes et authentification

- `tokens: { "<jeton>": {subject, scopes} }` (ou `Map`, ou tableau
  `[{token, subject, scopes}]`) : dès qu'un jeton est configuré, `/mcp`
  et `/journal` exigent `Authorization: Bearer <jeton>`. Les jetons sont
  hachés (SHA-256) dès la réception, comparés en temps constant, jamais
  stockés en clair ni journalisés.
- Sans jeton : appelant `anonymous` avec `defaultScopes` (défaut : aucun
  scope ; seuls les outils sans `requiredScopes` sont appelables).
- Scope accordé : exact, `préfixe:*`, ou `*`.
- `trustScopeHeader: true` honore l'en-tête `x-quantum-scopes`
  (**développement local uniquement** : n'importe quel appelant peut alors
  s'attribuer des scopes).

## Journal et rate-limit

- Journal d'audit en mémoire (anneau, défaut 1000 entrées, callback
  `onEntry` optionnel) : horodatage, méthode, outil, sujet, IP, issue
  (`ok`/`tool_error`/`error`/`notification`/`unauthorized`/`rate_limited`),
  code d'erreur, durée. **Jamais les arguments, jetons ou en-têtes.**
- Rate-limit fenêtre fixe par sujet (ou IP si non authentifié), défaut
  120 requêtes / 60 s sur `/mcp` et `/journal` ; en-têtes
  `X-RateLimit-Limit/Remaining/Reset`. `rateLimit: false` désactive.

## Usage programmatique

```js
import { createGateway } from "./src/index.js";

// Registre depuis ../protocol si présent, sinon local vide :
const gateway = await createGateway({
  tokens: { "…": { subject: "alice", scopes: ["vault:read"] } },
});
gateway.registry.register({ name: "echo", handler: ({ message }) => message });
await gateway.listen(8787, "127.0.0.1");
// … await gateway.close();
```

`createGatewayServer(options)` est la variante synchrone quand on fournit
soi-même `registry` ou `tools` (aucun import dynamique).
