import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  defineTool,
  isInNamespace,
  isValidToolName,
  parseNamespace,
  parseToolName,
  validateSchema,
  validateValue,
} from '../src/index.js';

function assertCode(fn, code) {
  assert.throws(fn, (error) => error.code === code);
}

describe('tool names and namespaces', () => {
  test('parses service.tool and deeper names', () => {
    assert.deepEqual(parseToolName('filesystem.read_file'), {
      namespace: 'filesystem', name: 'read_file', fullName: 'filesystem.read_file',
    });
    assert.equal(parseToolName('web.search.query').namespace, 'web.search');
  });

  test('rejects unnamespaced or malformed names', () => {
    for (const bad of ['read_file', 'Filesystem.read', 'fs.read-file', '.read', 'fs.', '', 'fs..read', 42]) {
      assertCode(() => parseToolName(bad), 'INVALID_TOOL_NAME');
      assert.equal(isValidToolName(bad), false);
    }
  });

  test('namespace selector service.* is normalized', () => {
    assert.equal(parseNamespace('filesystem.*'), 'filesystem');
    assert.equal(parseNamespace('web.search'), 'web.search');
    assertCode(() => parseNamespace('Bad NS'), 'INVALID_NAMESPACE');
    assertCode(() => parseNamespace(''), 'INVALID_NAMESPACE');
  });

  test('isInNamespace covers nested namespaces only', () => {
    assert.equal(isInNamespace('filesystem.read_file', 'filesystem.*'), true);
    assert.equal(isInNamespace('web.search.query', 'web'), true);
    assert.equal(isInNamespace('webx.query', 'web'), false);
    assert.equal(isInNamespace('filesystem.read_file', 'web'), false);
  });
});

describe('validateSchema', () => {
  test('accepts a realistic schema', () => {
    assert.equal(validateSchema({
      type: 'object',
      properties: { path: { type: 'string', minLength: 1 } },
      required: ['path'],
      additionalProperties: false,
    }), true);
  });

  test('rejects unknown keywords, bad types and bad patterns', () => {
    assertCode(() => validateSchema({ type: 'object', requiredd: [] }), 'INVALID_TOOL_SCHEMA');
    assertCode(() => validateSchema({ type: 'date' }), 'INVALID_TOOL_SCHEMA');
    assertCode(() => validateSchema({ type: 'string', pattern: '(' }), 'INVALID_TOOL_SCHEMA');
    assertCode(() => validateSchema({ type: 'object', required: ['a', 'a'] }), 'INVALID_TOOL_SCHEMA');
    assertCode(() => validateSchema('nope'), 'INVALID_TOOL_SCHEMA');
    assertCode(() => validateSchema({ enum: [] }), 'INVALID_TOOL_SCHEMA');
  });
});

describe('validateValue', () => {
  const schema = {
    type: 'object',
    properties: {
      path: { type: 'string', minLength: 1 },
      limit: { type: 'integer', minimum: 1, maximum: 100 },
      mode: { enum: ['read', 'write'] },
      tags: { type: 'array', items: { type: 'string' }, uniqueItems: true },
    },
    required: ['path'],
    additionalProperties: false,
  };

  test('valid value passes', () => {
    assert.deepEqual(validateValue(schema, { path: '/tmp', limit: 5, mode: 'read', tags: ['a'] }), {
      valid: true, errors: [],
    });
  });

  test('reports stable codes with paths', () => {
    const { valid, errors } = validateValue(schema, { limit: 0, mode: 'delete', extra: 1, tags: ['a', 'a', 3] });
    assert.equal(valid, false);
    const byCode = Object.fromEntries(errors.map((e) => [e.code, e.path]));
    assert.equal(byCode.required, '$.path');
    assert.equal(byCode.minimum, '$.limit');
    assert.equal(byCode.enum, '$.mode');
    assert.equal(byCode.additionalProperties, '$.extra');
    assert.ok(errors.some((e) => e.code === 'uniqueItems'));
    assert.ok(errors.some((e) => e.code === 'type' && e.path === '$.tags[2]'));
  });

  test('combinators anyOf / oneOf / not / allOf', () => {
    assert.equal(validateValue({ anyOf: [{ type: 'string' }, { type: 'integer' }] }, 3).valid, true);
    assert.equal(validateValue({ anyOf: [{ type: 'string' }] }, 3).valid, false);
    assert.equal(validateValue({ oneOf: [{ type: 'number' }, { type: 'integer' }] }, 3).valid, false);
    assert.equal(validateValue({ not: { type: 'string' } }, 3).valid, true);
    assert.equal(validateValue({ allOf: [{ type: 'integer' }, { minimum: 2 }] }, 1).valid, false);
  });

  test('number accepts integers, integer rejects floats', () => {
    assert.equal(validateValue({ type: 'number' }, 3).valid, true);
    assert.equal(validateValue({ type: 'integer' }, 3.5).valid, false);
    assert.equal(validateValue({ type: ['string', 'null'] }, null).valid, true);
  });
});

describe('defineTool', () => {
  test('normalizes and freezes a definition', () => {
    const tool = defineTool({
      name: 'filesystem.read_file',
      description: 'Read a file',
      inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    });
    assert.equal(tool.namespace, 'filesystem');
    assert.equal(tool.version, '1.0.0');
    assert.deepEqual(tool.metadata, {});
    assert.equal(Object.isFrozen(tool), true);
  });

  test('defaults inputSchema to a closed empty object', () => {
    const tool = defineTool({ name: 'system.ping', description: 'Ping' });
    assert.deepEqual(tool.inputSchema, { type: 'object', properties: {}, additionalProperties: false });
  });

  test('rejects missing description, bad version, non-object input', () => {
    assertCode(() => defineTool({ name: 'a.b', description: '' }), 'INVALID_TOOL_SCHEMA');
    assertCode(() => defineTool({ name: 'a.b', description: 'x', version: 'banana' }), 'INVALID_VERSION');
    assertCode(
      () => defineTool({ name: 'a.b', description: 'x', inputSchema: { type: 'string' } }),
      'INVALID_TOOL_SCHEMA',
    );
    assertCode(() => defineTool(null), 'INVALID_ARGUMENT');
  });

  test('definition is detached from caller objects', () => {
    const inputSchema = { type: 'object', properties: { path: { type: 'string' } } };
    const tool = defineTool({ name: 'a.b', description: 'x', inputSchema });
    inputSchema.properties.path.type = 'integer';
    assert.equal(tool.inputSchema.properties.path.type, 'string');
  });
});
