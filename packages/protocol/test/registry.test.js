import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { PROTOCOL_VERSION, ToolRegistry, createRegistry } from '../src/index.js';

const readFile = {
  name: 'filesystem.read_file',
  description: 'Read a file',
  inputSchema: {
    type: 'object',
    properties: { path: { type: 'string', minLength: 1 } },
    required: ['path'],
    additionalProperties: false,
  },
  outputSchema: { type: 'object', properties: { content: { type: 'string' } }, required: ['content'] },
};
const writeFile = { name: 'filesystem.write_file', description: 'Write a file' };
const search = { name: 'web.search.query', description: 'Search the web' };
const ping = { name: 'system.ping', description: 'Ping' };

function assertCode(fn, code) {
  assert.throws(fn, (error) => error.code === code);
}
async function assertRejectsCode(promise, code) {
  await assert.rejects(promise, (error) => error.code === code);
}

describe('ToolRegistry register/unregister/list', () => {
  test('registers, lists sorted, filters by namespace service.*', () => {
    const registry = new ToolRegistry();
    registry.register(writeFile);
    registry.register(readFile);
    registry.register(search);
    registry.register(ping);

    assert.equal(registry.size, 4);
    assert.deepEqual(
      registry.list().map((t) => t.name),
      ['filesystem.read_file', 'filesystem.write_file', 'system.ping', 'web.search.query'],
    );
    assert.deepEqual(
      registry.list({ namespace: 'filesystem.*' }).map((t) => t.name),
      ['filesystem.read_file', 'filesystem.write_file'],
    );
    assert.deepEqual(
      registry.list({ namespace: 'web' }).map((t) => t.name),
      ['web.search.query'],
    );
    assert.deepEqual(registry.namespaces(), ['filesystem', 'system', 'web.search']);
    assert.equal(registry.has('system.ping'), true);
    assert.equal(registry.get('system.ping').description, 'Ping');
  });

  test('duplicate registration throws TOOL_ALREADY_REGISTERED, replace overwrites', () => {
    const registry = new ToolRegistry();
    registry.register(ping);
    assertCode(() => registry.register(ping), 'TOOL_ALREADY_REGISTERED');
    const replaced = registry.register({ ...ping, description: 'Ping v2' }, { replace: true });
    assert.equal(replaced.description, 'Ping v2');
    assert.equal(registry.size, 1);
  });

  test('unregister removes and reports, unknown name returns false', () => {
    const registry = new ToolRegistry();
    registry.register(ping);
    assert.equal(registry.unregister('system.ping'), true);
    assert.equal(registry.unregister('system.ping'), false);
    assert.equal(registry.size, 0);
    assert.equal(registry.get('system.ping'), undefined);
    assertCode(() => registry.unregister('not-namespaced'), 'INVALID_TOOL_NAME');
  });

  test('invalid definitions are rejected at registration', () => {
    const registry = new ToolRegistry();
    assertCode(() => registry.register({ name: 'ping', description: 'x' }), 'INVALID_TOOL_NAME');
    assertCode(
      () => registry.register({ name: 'a.b', description: 'x', inputSchema: { type: 'object', bogus: 1 } }),
      'INVALID_TOOL_SCHEMA',
    );
    assert.equal(registry.size, 0);
  });

  test('change events fire in order and unsubscribe works', () => {
    const registry = new ToolRegistry();
    const events = [];
    const off = registry.onChange((event) => events.push(`${event.type}:${event.name}`));
    registry.register(ping);
    registry.register({ ...ping, description: 'v2' }, { replace: true });
    registry.unregister('system.ping');
    off();
    registry.register(ping);
    assert.deepEqual(events, ['registered:system.ping', 'replaced:system.ping', 'unregistered:system.ping']);
  });

  test('a throwing listener does not break mutations', () => {
    const registry = new ToolRegistry();
    registry.onChange(() => { throw new Error('observer bug'); });
    registry.register(ping);
    assert.equal(registry.size, 1);
  });

  test('clear empties the registry', () => {
    const registry = new ToolRegistry();
    registry.register(ping);
    registry.register(search);
    registry.clear();
    assert.equal(registry.size, 0);
    assert.deepEqual(registry.list(), []);
  });
});

describe('ToolRegistry.call', () => {
  test('validates arguments, runs handler, validates result', async () => {
    const registry = new ToolRegistry();
    registry.register(readFile, async ({ path }) => ({ content: `data:${path}` }));
    assert.deepEqual(await registry.call('filesystem.read_file', { path: '/tmp/a' }), { content: 'data:/tmp/a' });
    await assertRejectsCode(registry.call('filesystem.read_file', {}), 'VALIDATION_FAILED');
    await assertRejectsCode(registry.call('filesystem.read_file', { path: '/x', nope: 1 }), 'VALIDATION_FAILED');
  });

  test('bad handler result is VALIDATION_FAILED', async () => {
    const registry = new ToolRegistry();
    registry.register(readFile, async () => ({ wrong: true }));
    await assertRejectsCode(registry.call('filesystem.read_file', { path: '/x' }), 'VALIDATION_FAILED');
  });

  test('missing tool / missing handler have stable codes', async () => {
    const registry = new ToolRegistry();
    registry.register(ping);
    await assertRejectsCode(registry.call('system.pong', {}), 'TOOL_NOT_FOUND');
    await assertRejectsCode(registry.call('system.ping', {}), 'TOOL_HANDLER_MISSING');
  });

  test('unregister also drops the handler', async () => {
    const registry = new ToolRegistry();
    registry.register(ping, async () => 'pong');
    registry.unregister('system.ping');
    registry.register(ping);
    await assertRejectsCode(registry.call('system.ping', {}), 'TOOL_HANDLER_MISSING');
  });
});

describe('ToolRegistry snapshots', () => {
  test('toJSON / fromJSON round-trip preserves definitions, not handlers', async () => {
    const registry = new ToolRegistry();
    registry.register(readFile, async () => ({ content: 'x' }));
    registry.register(ping);

    const snapshot = registry.toJSON();
    assert.equal(snapshot.registryVersion, 2);
    assert.equal(snapshot.protocolVersion, PROTOCOL_VERSION);
    assert.equal(snapshot.tools.length, 2);
    // Snapshot must survive a JSON round-trip (wire format).
    const restored = ToolRegistry.fromJSON(JSON.parse(JSON.stringify(snapshot)));
    assert.deepEqual(restored.list().map((t) => t.name), ['filesystem.read_file', 'system.ping']);
    assert.deepEqual(restored.get('filesystem.read_file').inputSchema, readFile.inputSchema);
    await assertRejectsCode(restored.call('system.ping', {}), 'TOOL_HANDLER_MISSING');
  });
});

describe('gateway-style integration', () => {
  test('createRegistry factory + embedded handler + requiredScopes', async () => {
    const registry = createRegistry([
      {
        name: 'vault.read',
        description: 'Needs a scope',
        inputSchema: { type: 'object', properties: {} },
        requiredScopes: ['vault:read', 'vault:read'],
        handler: () => 'secret-value',
      },
    ]);
    assert.deepEqual(registry.get('vault.read').requiredScopes, ['vault:read']);
    assert.equal(await registry.call('vault.read', {}), 'secret-value');
    // Handler is never serialized; scopes survive the snapshot.
    const snapshot = JSON.parse(JSON.stringify(registry.toJSON()));
    assert.equal(snapshot.tools[0].handler, undefined);
    assert.deepEqual(snapshot.tools[0].requiredScopes, ['vault:read']);
    assert.deepEqual(ToolRegistry.fromJSON(snapshot).get('vault.read').requiredScopes, ['vault:read']);
  });

  test('invalid requiredScopes are rejected', () => {
    const registry = new ToolRegistry();
    assertCode(
      () => registry.register({ name: 'a.b', description: 'x', requiredScopes: [42] }),
      'INVALID_ARGUMENT',
    );
  });
});
