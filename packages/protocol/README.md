# @quantum-mcp/protocol

Protocole Quantum MCP : versionnement semver, négociation de compatibilité,
schémas d'outils, registre dynamique et migrations. **Zéro dépendance**,
Node ≥ 18, ESM.

```bash
npm test   # node --test test/*.test.js
```

## Version du protocole et négociation

`PROTOCOL_VERSION = "2.0.0"`. Règles de compatibilité :

| Cas | Direction | Version négociée |
| --- | --- | --- |
| Versions identiques | `exact` | cette version |
| Même majeur, pair plus ancien | `backward` (ascendante) | version du pair |
| Même majeur, pair plus récent | `forward` (descendante) | version locale |
| Majeur plus ancien listé dans `supportedMajors` (`[1, 2]`) | `backward` | version du pair (traduction) |
| Majeur non supporté, ou prerelease différente | — | erreur `INCOMPATIBLE_VERSION` |

On ne parle jamais une version plus récente que soi-même : la version
négociée est toujours ≤ chaque côté.

```js
import { negotiateVersion, negotiateFromList, negotiateHandshake } from '@quantum-mcp/protocol';

negotiateVersion('1.4.2');
// { version: '1.4.2', localVersion: '2.0.0', remoteVersion: '1.4.2',
//   direction: 'backward', compatible: true }

negotiateFromList(['1.0.0', '2.5.0', '3.0.0']); // -> version '2.0.0'
negotiateHandshake(
  { versions: ['1.0.0', '2.0.0'], capabilities: ['tools', 'future.thing'] },
  { capabilities: ['tools', 'resources'] },
); // capacités inconnues ignorées, jamais une erreur
```

Utilitaires semver : `parseVersion`, `isValidVersion`, `formatVersion`,
`compareVersions`, `versionsEqual`, `satisfiesRange` (`*`, `1.x`, `>=1.0.0 <2.0.0`,
`^1.2.3`, `~1.2`, `||`).

## Schémas d'outils

Noms **namespacés** : `service.outil`, éventuellement `service.groupe.outil`.
Le namespace est tout ce qui précède le dernier point ; le sélecteur
`service.*` désigne tout un service (sous-namespaces inclus).

```js
import { defineTool, validateValue } from '@quantum-mcp/protocol';

const tool = defineTool({
  name: 'filesystem.read_file',
  description: 'Read a file',
  inputSchema: {
    type: 'object',
    properties: { path: { type: 'string', minLength: 1 } },
    required: ['path'],
    additionalProperties: false,
  },
  outputSchema: { type: 'object', properties: { content: { type: 'string' } }, required: ['content'] },
});
```

Validateur JSON-Schema maison (sous-ensemble) : `type` (dont unions),
`enum`, `const`, `properties`, `required`, `additionalProperties`
(booléen ou schéma), `items`, `min/maxItems`, `uniqueItems`,
`min/maxLength`, `pattern`, `minimum/maximum`, `exclusiveMinimum/Maximum`,
`multipleOf`, `min/maxProperties`, `allOf`, `anyOf`, `oneOf`, `not`.
Un mot-clé inconnu est rejeté à la définition (`INVALID_TOOL_SCHEMA`)
pour qu'une faute de frappe ne désactive pas silencieusement la validation.
`validateValue(schema, value)` renvoie `{ valid, errors: [{ path, code, message }] }`
avec des `code` stables (`type`, `required`, `enum`, …).

## Registre dynamique

```js
import { ToolRegistry } from '@quantum-mcp/protocol';

const registry = new ToolRegistry();
registry.register(tool, async ({ path }) => ({ content: '…' }));
registry.list({ namespace: 'filesystem.*' }); // trié par nom
registry.namespaces();                        // ['filesystem']
registry.onChange((e) => { /* registered | replaced | unregistered | cleared */ });
await registry.call('filesystem.read_file', { path: '/tmp/a' }); // arguments + résultat validés
registry.unregister('filesystem.read_file');  // -> true ; inconnu -> false
```

Doublon sans `{ replace: true }` → `TOOL_ALREADY_REGISTERED`.
`createRegistry(tools?)` est la fabrique reconnue par les packages voisins
qui chargent ce package dynamiquement (loader de la gateway) ; un handler
embarqué (`handler`/`execute`/`run`) et `requiredScopes` sont acceptés et
préservés (jamais sérialisés pour le handler). `get(name)` renvoie
`undefined` si absent ; `call()` lève `TOOL_NOT_FOUND`. Les handlers
ne sont jamais sérialisés ; `toJSON()` produit un snapshot v2,
`ToolRegistry.fromJSON(snapshot)` accepte v1 (migration transparente) et v2.

## Migration registre v1 → v2

```js
import { migrateRegistry } from '@quantum-mcp/protocol';

migrateRegistry({
  version: 1,
  tools: {
    read_file: {
      description: 'Read a file',
      parameters: { path: { type: 'string', required: true } },
      returns: { type: 'object', properties: { content: { type: 'string' } } },
    },
  },
});
// -> { registryVersion: 2, protocolVersion: '2.0.0', tools: [
//      { name: 'default.read_file', namespace: 'default', …,
//        inputSchema: { type: 'object', properties: { path: { type: 'string' } },
//                       required: ['path'], additionalProperties: false },
//        metadata: { migratedFrom: 1 } } ] }
```

- Nom v1 sans namespace → namespace `default`.
- `parameters` plat `{ param: { type, required } }` → `inputSchema` ;
  un schéma complet passe tel quel. `returns` → `outputSchema`.
- Formes map et tableau acceptées. Entrée jamais mutée.
- Idempotent sur v2. Version inconnue → `UNSUPPORTED_REGISTRY_VERSION` ;
  outil non migrable ou doublon après migration → `MIGRATION_FAILED`
  (avec `details.cause`).

## Erreurs stables

`ProtocolError` porte un `code` du contrat filaire : une fois publié, un
code n'est jamais renommé ni réutilisé. Brancher sur `code`, jamais sur
`message`. Sérialisation `{ code, message, details }`,
`ProtocolError.fromJSON()` rejette tout code inconnu.

Codes : `INVALID_VERSION`, `INCOMPATIBLE_VERSION`, `INVALID_TOOL_SCHEMA`,
`INVALID_TOOL_NAME`, `INVALID_NAMESPACE`, `TOOL_ALREADY_REGISTERED`,
`TOOL_NOT_FOUND`, `TOOL_HANDLER_MISSING`, `VALIDATION_FAILED`,
`INVALID_ARGUMENT`, `UNSUPPORTED_REGISTRY_VERSION`, `MIGRATION_FAILED`.
