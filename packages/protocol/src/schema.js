/**
 * Tool definitions and a dependency-free JSON-Schema subset validator.
 *
 * Tool names are namespaced: `service.tool_name`, optionally with deeper
 * segments (`service.group.tool_name`). The namespace is everything
 * before the last dot, so `service.*` selects a whole service.
 *
 * Supported schema keywords: type, enum, const, properties, required,
 * additionalProperties (boolean or schema), items, minItems, maxItems,
 * uniqueItems, minLength, maxLength, pattern, minimum, maximum,
 * exclusiveMinimum, exclusiveMaximum, multipleOf, minProperties,
 * maxProperties, allOf, anyOf, oneOf, not, default (annotation only),
 * description/title (annotations). Unknown keywords are rejected at
 * definition time so typos cannot silently disable validation.
 */

import { ErrorCodes, ProtocolError } from './errors.js';
import { isValidVersion } from './version.js';

const SEGMENT_RE = /^[a-z][a-z0-9_]*$/;
const SCHEMA_TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']);
const SCHEMA_KEYWORDS = new Set([
  'type', 'enum', 'const', 'properties', 'required', 'additionalProperties',
  'items', 'minItems', 'maxItems', 'uniqueItems', 'minLength', 'maxLength',
  'pattern', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum',
  'multipleOf', 'minProperties', 'maxProperties', 'allOf', 'anyOf', 'oneOf',
  'not', 'default', 'description', 'title', 'examples',
]);

/** Split `service.group.tool` into { namespace: 'service.group', name: 'tool' }. */
export function parseToolName(fullName) {
  if (typeof fullName !== 'string' || fullName.length === 0) {
    throw new ProtocolError(ErrorCodes.INVALID_TOOL_NAME, 'Tool name must be a non-empty string', {
      received: fullName === null ? 'null' : typeof fullName,
    });
  }
  const segments = fullName.split('.');
  if (segments.length < 2) {
    throw new ProtocolError(
      ErrorCodes.INVALID_TOOL_NAME,
      `Tool name must be namespaced as "service.tool": ${fullName}`,
      { name: fullName },
    );
  }
  for (const segment of segments) {
    if (!SEGMENT_RE.test(segment)) {
      throw new ProtocolError(
        ErrorCodes.INVALID_TOOL_NAME,
        `Invalid tool name segment "${segment}" in "${fullName}" (expected [a-z][a-z0-9_]*)`,
        { name: fullName, segment },
      );
    }
  }
  return Object.freeze({
    namespace: segments.slice(0, -1).join('.'),
    name: segments[segments.length - 1],
    fullName,
  });
}

export function isValidToolName(fullName) {
  try {
    parseToolName(fullName);
    return true;
  } catch {
    return false;
  }
}

/** A namespace is one or more valid segments, e.g. `service` or `service.group`. */
export function parseNamespace(namespace) {
  if (typeof namespace !== 'string' || namespace.length === 0) {
    throw new ProtocolError(ErrorCodes.INVALID_NAMESPACE, 'Namespace must be a non-empty string', {
      received: namespace === null ? 'null' : typeof namespace,
    });
  }
  // Accept the selector form "service.*" and normalize it away.
  const bare = namespace.endsWith('.*') ? namespace.slice(0, -2) : namespace;
  const segments = bare.split('.');
  for (const segment of segments) {
    if (!SEGMENT_RE.test(segment)) {
      throw new ProtocolError(ErrorCodes.INVALID_NAMESPACE, `Invalid namespace: ${namespace}`, { namespace });
    }
  }
  return bare;
}

/** Does `fullName` live under `namespace` (selector form allowed)? */
export function isInNamespace(fullName, namespace) {
  const { namespace: toolNamespace } = parseToolName(fullName);
  const wanted = parseNamespace(namespace);
  return toolNamespace === wanted || toolNamespace.startsWith(`${wanted}.`);
}

function schemaError(message, details) {
  return new ProtocolError(ErrorCodes.INVALID_TOOL_SCHEMA, message, details);
}

/**
 * Validate a schema document itself.
 * @throws {ProtocolError} INVALID_TOOL_SCHEMA
 */
export function validateSchema(schema, path = '$') {
  if (schema === null || typeof schema !== 'object' || Array.isArray(schema)) {
    throw schemaError(`Schema at ${path} must be an object`, { path });
  }
  for (const keyword of Object.keys(schema)) {
    if (!SCHEMA_KEYWORDS.has(keyword)) {
      throw schemaError(`Unknown schema keyword "${keyword}" at ${path}`, { path, keyword });
    }
  }
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (types.length === 0 || types.some((t) => !SCHEMA_TYPES.has(t))) {
      throw schemaError(`Invalid schema type at ${path}: ${JSON.stringify(schema.type)}`, { path });
    }
  }
  if (schema.enum !== undefined && (!Array.isArray(schema.enum) || schema.enum.length === 0)) {
    throw schemaError(`enum at ${path} must be a non-empty array`, { path });
  }
  if (schema.properties !== undefined) {
    if (schema.properties === null || typeof schema.properties !== 'object' || Array.isArray(schema.properties)) {
      throw schemaError(`properties at ${path} must be an object`, { path });
    }
    for (const [key, sub] of Object.entries(schema.properties)) {
      validateSchema(sub, `${path}.properties.${key}`);
    }
  }
  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required) || schema.required.some((r) => typeof r !== 'string')) {
      throw schemaError(`required at ${path} must be an array of strings`, { path });
    }
    if (new Set(schema.required).size !== schema.required.length) {
      throw schemaError(`required at ${path} contains duplicates`, { path });
    }
  }
  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== 'boolean') {
    validateSchema(schema.additionalProperties, `${path}.additionalProperties`);
  }
  if (schema.items !== undefined) validateSchema(schema.items, `${path}.items`);
  for (const combinator of ['allOf', 'anyOf', 'oneOf']) {
    if (schema[combinator] !== undefined) {
      if (!Array.isArray(schema[combinator]) || schema[combinator].length === 0) {
        throw schemaError(`${combinator} at ${path} must be a non-empty array of schemas`, { path });
      }
      schema[combinator].forEach((sub, i) => validateSchema(sub, `${path}.${combinator}[${i}]`));
    }
  }
  if (schema.not !== undefined) validateSchema(schema.not, `${path}.not`);
  if (schema.pattern !== undefined) {
    if (typeof schema.pattern !== 'string') {
      throw schemaError(`pattern at ${path} must be a string`, { path });
    }
    try {
      new RegExp(schema.pattern);
    } catch {
      throw schemaError(`pattern at ${path} is not a valid regular expression`, { path, pattern: schema.pattern });
    }
  }
  for (const numeric of ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf']) {
    if (schema[numeric] !== undefined && (typeof schema[numeric] !== 'number' || !Number.isFinite(schema[numeric]))) {
      throw schemaError(`${numeric} at ${path} must be a finite number`, { path });
    }
  }
  if (schema.multipleOf !== undefined && schema.multipleOf <= 0) {
    throw schemaError(`multipleOf at ${path} must be > 0`, { path });
  }
  for (const count of ['minItems', 'maxItems', 'minLength', 'maxLength', 'minProperties', 'maxProperties']) {
    if (schema[count] !== undefined && (!Number.isInteger(schema[count]) || schema[count] < 0)) {
      throw schemaError(`${count} at ${path} must be a non-negative integer`, { path });
    }
  }
  return true;
}

function typeOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value; // string | boolean | object | undefined | function...
}

function matchesType(value, type) {
  const actual = typeOf(value);
  if (type === 'number') return actual === 'number' || actual === 'integer';
  return actual === type;
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length
      && a.every((item, i) => deepEqual(item, b[i]));
  }
  if (typeof a === 'object') {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    return keysA.length === keysB.length
      && keysA.every((key) => Object.prototype.hasOwnProperty.call(b, key) && deepEqual(a[key], b[key]));
  }
  return false;
}

/**
 * Validate a value against a schema.
 * @returns {{valid:boolean, errors:Array<{path:string, code:string, message:string}>}}
 *   `code` is a stable machine-readable reason (type, required, enum, ...).
 */
export function validateValue(schema, value) {
  const errors = [];
  collectErrors(schema, value, '$', errors);
  return { valid: errors.length === 0, errors };
}

function collectErrors(schema, value, path, errors) {
  const fail = (code, message) => errors.push({ path, code, message });

  if (schema.const !== undefined && !deepEqual(value, schema.const)) {
    fail('const', `must equal ${JSON.stringify(schema.const)}`);
  }
  if (schema.enum !== undefined && !schema.enum.some((allowed) => deepEqual(value, allowed))) {
    fail('enum', `must be one of ${JSON.stringify(schema.enum)}`);
  }
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => matchesType(value, t))) {
      fail('type', `expected ${types.join(' | ')}, got ${typeOf(value)}`);
      return; // deeper checks would only add noise
    }
  }

  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) fail('minimum', `must be >= ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) fail('maximum', `must be <= ${schema.maximum}`);
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) {
      fail('exclusiveMinimum', `must be > ${schema.exclusiveMinimum}`);
    }
    if (schema.exclusiveMaximum !== undefined && value >= schema.exclusiveMaximum) {
      fail('exclusiveMaximum', `must be < ${schema.exclusiveMaximum}`);
    }
    if (schema.multipleOf !== undefined) {
      const quotient = value / schema.multipleOf;
      if (Math.abs(quotient - Math.round(quotient)) > 1e-9) fail('multipleOf', `must be a multiple of ${schema.multipleOf}`);
    }
  }

  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      fail('minLength', `length must be >= ${schema.minLength}`);
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      fail('maxLength', `length must be <= ${schema.maxLength}`);
    }
    if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(value)) {
      fail('pattern', `must match /${schema.pattern}/`);
    }
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) fail('minItems', `must have >= ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) fail('maxItems', `must have <= ${schema.maxItems} items`);
    if (schema.uniqueItems === true) {
      for (let i = 0; i < value.length; i += 1) {
        for (let j = i + 1; j < value.length; j += 1) {
          if (deepEqual(value[i], value[j])) fail('uniqueItems', `items ${i} and ${j} are duplicates`);
        }
      }
    }
    if (schema.items !== undefined) {
      value.forEach((item, i) => collectErrors(schema.items, item, `${path}[${i}]`, errors));
    }
  }

  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const properties = schema.properties ?? {};
    for (const requiredKey of schema.required ?? []) {
      if (!Object.prototype.hasOwnProperty.call(value, requiredKey) || value[requiredKey] === undefined) {
        errors.push({ path: `${path}.${requiredKey}`, code: 'required', message: 'is required' });
      }
    }
    if (schema.minProperties !== undefined && Object.keys(value).length < schema.minProperties) {
      fail('minProperties', `must have >= ${schema.minProperties} properties`);
    }
    if (schema.maxProperties !== undefined && Object.keys(value).length > schema.maxProperties) {
      fail('maxProperties', `must have <= ${schema.maxProperties} properties`);
    }
    for (const [key, propertyValue] of Object.entries(value)) {
      if (Object.prototype.hasOwnProperty.call(properties, key)) {
        collectErrors(properties[key], propertyValue, `${path}.${key}`, errors);
      } else if (schema.additionalProperties === false) {
        errors.push({ path: `${path}.${key}`, code: 'additionalProperties', message: 'is not an allowed property' });
      } else if (schema.additionalProperties !== undefined && typeof schema.additionalProperties === 'object') {
        collectErrors(schema.additionalProperties, propertyValue, `${path}.${key}`, errors);
      }
    }
  }

  if (schema.allOf !== undefined) {
    schema.allOf.forEach((sub) => collectErrors(sub, value, path, errors));
  }
  if (schema.anyOf !== undefined) {
    const ok = schema.anyOf.some((sub) => validateValue(sub, value).valid);
    if (!ok) fail('anyOf', 'must match at least one schema in anyOf');
  }
  if (schema.oneOf !== undefined) {
    const matches = schema.oneOf.filter((sub) => validateValue(sub, value).valid).length;
    if (matches !== 1) fail('oneOf', `must match exactly one schema in oneOf (matched ${matches})`);
  }
  if (schema.not !== undefined && validateValue(schema.not, value).valid) {
    fail('not', 'must not match the schema in not');
  }
}

/**
 * Validate and normalize a tool definition.
 *
 * @param {object} definition
 * @param {string} definition.name namespaced, e.g. "filesystem.read_file"
 * @param {string} definition.description
 * @param {object} [definition.inputSchema] defaults to an empty object schema
 * @param {object} [definition.outputSchema]
 * @param {string} [definition.version] semver of the tool itself, default "1.0.0"
 * @param {string[]} [definition.requiredScopes] scopes a caller must hold
 * @param {object} [definition.metadata] JSON-serializable annotations
 * @returns frozen normalized definition with derived `namespace`
 * @throws {ProtocolError} INVALID_TOOL_NAME | INVALID_TOOL_SCHEMA |
 *         INVALID_VERSION | INVALID_ARGUMENT
 */
export function defineTool(definition) {
  if (definition === null || typeof definition !== 'object' || Array.isArray(definition)) {
    throw new ProtocolError(ErrorCodes.INVALID_ARGUMENT, 'Tool definition must be an object');
  }
  const { namespace, fullName } = parseToolName(definition.name);

  if (typeof definition.description !== 'string' || definition.description.trim() === '') {
    throw schemaError(`Tool ${fullName} must have a non-empty description`, { name: fullName });
  }

  const inputSchema = definition.inputSchema ?? { type: 'object', properties: {}, additionalProperties: false };
  validateSchema(inputSchema, `${fullName}.inputSchema`);
  if (inputSchema.type !== undefined && inputSchema.type !== 'object') {
    throw schemaError(`Tool ${fullName} inputSchema must describe an object`, { name: fullName });
  }

  let outputSchema;
  if (definition.outputSchema !== undefined) {
    validateSchema(definition.outputSchema, `${fullName}.outputSchema`);
    outputSchema = structuredClone(definition.outputSchema);
  }

  const version = definition.version ?? '1.0.0';
  if (!isValidVersion(version)) {
    throw new ProtocolError(ErrorCodes.INVALID_VERSION, `Tool ${fullName} has an invalid version: ${version}`, {
      name: fullName,
      version,
    });
  }

  const rawScopes = definition.requiredScopes ?? definition.scopes ?? [];
  if (!Array.isArray(rawScopes) || rawScopes.some((scope) => typeof scope !== 'string' || scope.trim() === '')) {
    throw new ProtocolError(
      ErrorCodes.INVALID_ARGUMENT,
      `Tool ${fullName} requiredScopes must be an array of non-empty strings`,
      { name: fullName },
    );
  }
  const requiredScopes = Object.freeze([...new Set(rawScopes.map((scope) => scope.trim()))]);

  const metadata = definition.metadata ?? {};
  if (metadata === null || typeof metadata !== 'object' || Array.isArray(metadata)) {
    throw new ProtocolError(ErrorCodes.INVALID_ARGUMENT, `Tool ${fullName} metadata must be an object`, { name: fullName });
  }
  try {
    JSON.stringify(metadata);
  } catch {
    throw new ProtocolError(ErrorCodes.INVALID_ARGUMENT, `Tool ${fullName} metadata must be JSON-serializable`, { name: fullName });
  }

  return Object.freeze({
    name: fullName,
    namespace,
    description: definition.description,
    version,
    inputSchema: structuredClone(inputSchema),
    ...(outputSchema !== undefined ? { outputSchema } : {}),
    requiredScopes,
    metadata: structuredClone(metadata),
  });
}

/**
 * Validate call arguments against a tool definition.
 * @throws {ProtocolError} VALIDATION_FAILED with details.errors
 */
export function validateToolArguments(tool, args) {
  const value = args ?? {};
  const { valid, errors } = validateValue(tool.inputSchema, value);
  if (!valid) {
    throw new ProtocolError(ErrorCodes.VALIDATION_FAILED, `Invalid arguments for ${tool.name}`, {
      tool: tool.name,
      errors,
    });
  }
  return value;
}

/**
 * Validate a handler result against the tool outputSchema, if declared.
 * @throws {ProtocolError} VALIDATION_FAILED with details.errors
 */
export function validateToolResult(tool, result) {
  if (tool.outputSchema === undefined) return result;
  const { valid, errors } = validateValue(tool.outputSchema, result);
  if (!valid) {
    throw new ProtocolError(ErrorCodes.VALIDATION_FAILED, `Invalid result from ${tool.name}`, {
      tool: tool.name,
      errors,
    });
  }
  return result;
}
