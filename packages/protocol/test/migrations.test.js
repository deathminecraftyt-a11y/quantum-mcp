import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  ErrorCodes,
  ProtocolError,
  ToolRegistry,
  detectRegistryVersion,
  isProtocolError,
  migrateRegistry,
  migrateRegistryV1ToV2,
} from '../src/index.js';

function assertCode(fn, code) {
  assert.throws(fn, (error) => error.code === code);
}

const v1Map = {
  version: 1,
  tools: {
    read_file: {
      description: 'Read a file',
      parameters: {
        path: { type: 'string', required: true, description: 'File path' },
        encoding: { type: 'string', enum: ['utf8', 'base64'] },
      },
      returns: { type: 'object', properties: { content: { type: 'string' } }, required: ['content'] },
    },
    'web.search': {
      description: 'Search',
      parameters: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
    },
    ping: { description: 'Ping' },
  },
};

describe('migrateRegistryV1ToV2', () => {
  test('migrates map form: namespaces, parameters, returns', () => {
    const migrated = migrateRegistryV1ToV2(structuredClone(v1Map));
    assert.equal(migrated.registryVersion, 2);
    assert.deepEqual(
      migrated.tools.map((t) => t.name),
      ['default.ping', 'default.read_file', 'web.search'],
    );

    const readFile = migrated.tools.find((t) => t.name === 'default.read_file');
    assert.equal(readFile.namespace, 'default');
    assert.deepEqual(readFile.inputSchema.required, ['path']);
    assert.equal(readFile.inputSchema.properties.path.type, 'string');
    assert.equal(readFile.inputSchema.properties.path.required, undefined);
    assert.equal(readFile.inputSchema.additionalProperties, false);
    assert.deepEqual(readFile.outputSchema.required, ['content']);
    assert.equal(readFile.metadata.migratedFrom, 1);
    assert.equal(readFile.version, '1.0.0');

    const ping = migrated.tools.find((t) => t.name === 'default.ping');
    assert.deepEqual(ping.inputSchema, { type: 'object', properties: {}, additionalProperties: false });

    // Full-schema parameters pass through untouched.
    const search = migrated.tools.find((t) => t.name === 'web.search');
    assert.deepEqual(search.inputSchema.required, ['q']);
  });

  test('migrates array form', () => {
    const migrated = migrateRegistryV1ToV2({
      version: 1,
      tools: [{ name: 'echo', description: 'Echo', parameters: { text: { type: 'string', required: true } } }],
    });
    assert.equal(migrated.tools[0].name, 'default.echo');
    assert.deepEqual(migrated.tools[0].inputSchema.required, ['text']);
  });

  test('does not mutate the input snapshot', () => {
    const input = structuredClone(v1Map);
    migrateRegistryV1ToV2(input);
    assert.deepEqual(input, v1Map);
  });

  test('migrated snapshot loads into a working registry', async () => {
    const registry = ToolRegistry.fromJSON(structuredClone(v1Map));
    assert.equal(registry.size, 3);
    registry.register(
      { ...registry.get('default.read_file') },
      async ({ path }) => ({ content: path }),
      { replace: true },
    );
    assert.deepEqual(await registry.call('default.read_file', { path: '/tmp' }), { content: '/tmp' });
    await assert.rejects(
      registry.call('default.read_file', {}),
      (error) => error.code === 'VALIDATION_FAILED',
    );
  });

  test('unmigratable tools fail with MIGRATION_FAILED and a cause code', () => {
    assertCode(
      () => migrateRegistryV1ToV2({ version: 1, tools: { 'Bad Name!': { description: 'x' } } }),
      'MIGRATION_FAILED',
    );
    assertCode(
      () => migrateRegistryV1ToV2({ version: 1, tools: { ok_name: { description: '' } } }),
      'MIGRATION_FAILED',
    );
    // default.echo and an explicit default.echo collide after migration.
    assertCode(
      () => migrateRegistryV1ToV2({
        version: 1,
        tools: {
          echo: { description: 'a' },
          'default.echo': { description: 'b' },
        },
      }),
      'MIGRATION_FAILED',
    );
  });
});

describe('migrateRegistry', () => {
  test('v2 input is normalized and migration is idempotent', () => {
    const once = migrateRegistry(structuredClone(v1Map));
    const twice = migrateRegistry(structuredClone(once));
    assert.deepEqual(twice, once);
  });

  test('detectRegistryVersion', () => {
    assert.equal(detectRegistryVersion({ version: 1, tools: {} }), 1);
    assert.equal(detectRegistryVersion({ registryVersion: 2, tools: [] }), 2);
    assertCode(() => detectRegistryVersion({ version: 3, tools: [] }), 'UNSUPPORTED_REGISTRY_VERSION');
    assertCode(() => detectRegistryVersion({ tools: [] }), 'UNSUPPORTED_REGISTRY_VERSION');
    assertCode(() => detectRegistryVersion(null), 'INVALID_ARGUMENT');
    assertCode(() => migrateRegistry({ version: 99, tools: [] }), 'UNSUPPORTED_REGISTRY_VERSION');
  });
});

describe('stable errors', () => {
  test('codes are frozen and complete', () => {
    assert.equal(Object.isFrozen(ErrorCodes), true);
    for (const code of [
      'INVALID_VERSION', 'INCOMPATIBLE_VERSION', 'INVALID_TOOL_SCHEMA',
      'INVALID_TOOL_NAME', 'INVALID_NAMESPACE', 'TOOL_ALREADY_REGISTERED',
      'TOOL_NOT_FOUND', 'TOOL_HANDLER_MISSING', 'VALIDATION_FAILED',
      'INVALID_ARGUMENT', 'UNSUPPORTED_REGISTRY_VERSION', 'MIGRATION_FAILED',
    ]) {
      assert.equal(ErrorCodes[code], code);
    }
  });

  test('ProtocolError serializes and round-trips by code', () => {
    const error = new ProtocolError('TOOL_NOT_FOUND', 'Tool not found: a.b', { name: 'a.b' });
    assert.equal(isProtocolError(error), true);
    assert.equal(error instanceof Error, true);
    const wire = JSON.parse(JSON.stringify(error));
    assert.deepEqual(wire, { code: 'TOOL_NOT_FOUND', message: 'Tool not found: a.b', details: { name: 'a.b' } });
    const restored = ProtocolError.fromJSON(wire);
    assert.equal(restored.code, 'TOOL_NOT_FOUND');
    assert.deepEqual(restored.details, { name: 'a.b' });
  });

  test('unknown codes are rejected, never invented', () => {
    assert.throws(() => new ProtocolError('SOMETHING_ELSE'), TypeError);
    assertCode(() => ProtocolError.fromJSON({ code: 'SOMETHING_ELSE' }), 'INVALID_ARGUMENT');
    assertCode(() => ProtocolError.fromJSON(null), 'INVALID_ARGUMENT');
  });
});
