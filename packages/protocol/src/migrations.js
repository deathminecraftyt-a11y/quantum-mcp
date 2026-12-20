/**
 * Registry snapshot migrations.
 *
 * v1 snapshot (legacy):
 *   {
 *     version: 1,
 *     tools: {                       // map form (array form also accepted)
 *       "read_file": {               // names may lack a namespace
 *         description: "...",
 *         parameters: {              // flat param map, or a full schema
 *           path: { type: "string", required: true, description: "..." }
 *         },
 *         returns: { type: "string" }   // optional output schema
 *       }
 *     }
 *   }
 *
 * v2 snapshot (current):
 *   {
 *     registryVersion: 2,
 *     protocolVersion: "2.0.0",
 *     tools: [ { name: "default.read_file", namespace: "default",
 *                description, version, inputSchema, outputSchema?,
 *                metadata } ]
 *   }
 *
 * Migration is pure: the input is never mutated. Migrating an already-v2
 * snapshot returns a normalized copy (idempotent).
 */

import { ErrorCodes, ProtocolError } from './errors.js';
import { defineTool, isValidToolName } from './schema.js';
import { PROTOCOL_VERSION, REGISTRY_VERSION } from './version.js';

/** Namespace given to v1 tools whose name had no namespace. */
export const DEFAULT_NAMESPACE = 'default';

function migrationError(message, details) {
  return new ProtocolError(ErrorCodes.MIGRATION_FAILED, message, details);
}

/** Detect the snapshot format version. Returns 1 or 2. */
export function detectRegistryVersion(snapshot) {
  if (snapshot === null || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    throw new ProtocolError(ErrorCodes.INVALID_ARGUMENT, 'Registry snapshot must be an object', {
      received: snapshot === null ? 'null' : Array.isArray(snapshot) ? 'array' : typeof snapshot,
    });
  }
  const declared = snapshot.registryVersion ?? snapshot.version;
  if (declared === 1 || declared === 2) return declared;
  throw new ProtocolError(
    ErrorCodes.UNSUPPORTED_REGISTRY_VERSION,
    `Unsupported registry version: ${JSON.stringify(declared)}`,
    { declared: declared ?? null, supported: [1, REGISTRY_VERSION] },
  );
}

function isSchemaLike(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (value.type !== undefined || value.properties !== undefined
      || value.required !== undefined || value.enum !== undefined);
}

/**
 * Convert a v1 `parameters` value to a v2 inputSchema.
 * Accepts a full schema (passed through) or a flat map of
 * `{ param: { type, required?, description?, ... } }`.
 */
function migrateParameters(parameters, toolName) {
  if (parameters === undefined || parameters === null) {
    return { type: 'object', properties: {}, additionalProperties: false };
  }
  if (typeof parameters !== 'object' || Array.isArray(parameters)) {
    throw migrationError(`v1 tool "${toolName}" has non-object parameters`, { tool: toolName });
  }
  if (isSchemaLike(parameters)) {
    const schema = structuredClone(parameters);
    if (schema.type === undefined) schema.type = 'object';
    return schema;
  }
  const properties = {};
  const required = [];
  for (const [param, spec] of Object.entries(parameters)) {
    if (spec === null || typeof spec !== 'object' || Array.isArray(spec)) {
      throw migrationError(`v1 tool "${toolName}" parameter "${param}" must be an object`, {
        tool: toolName,
        parameter: param,
      });
    }
    const { required: isRequired, ...rest } = spec;
    properties[param] = { type: 'string', ...structuredClone(rest) };
    if (isRequired === true) required.push(param);
  }
  return {
    type: 'object',
    properties,
    ...(required.length ? { required } : {}),
    additionalProperties: false,
  };
}

function migrateToolV1(rawName, rawTool) {
  if (rawTool === null || typeof rawTool !== 'object' || Array.isArray(rawTool)) {
    throw migrationError(`v1 tool "${rawName}" must be an object`, { tool: rawName });
  }
  const name = typeof rawName === 'string' && rawName.includes('.')
    ? rawName
    : `${DEFAULT_NAMESPACE}.${rawName}`;
  if (!isValidToolName(name)) {
    throw migrationError(`v1 tool name cannot be migrated: ${JSON.stringify(rawName)}`, { tool: rawName });
  }
  const candidate = {
    name,
    description: rawTool.description,
    version: rawTool.version ?? '1.0.0',
    inputSchema: migrateParameters(rawTool.parameters ?? rawTool.input ?? rawTool.inputSchema, rawName),
    ...(rawTool.returns ?? rawTool.output ?? rawTool.outputSchema
      ? { outputSchema: structuredClone(rawTool.returns ?? rawTool.output ?? rawTool.outputSchema) }
      : {}),
    ...(rawTool.requiredScopes ?? rawTool.scopes
      ? { requiredScopes: rawTool.requiredScopes ?? rawTool.scopes }
      : {}),
    metadata: {
      ...(rawTool.metadata !== null && typeof rawTool.metadata === 'object' ? structuredClone(rawTool.metadata) : {}),
      migratedFrom: 1,
    },
  };
  try {
    return defineTool(candidate);
  } catch (error) {
    if (error instanceof ProtocolError) {
      throw migrationError(`v1 tool "${rawName}" is not migratable: ${error.message}`, {
        tool: rawName,
        cause: error.code,
        causeDetails: error.details,
      });
    }
    throw error;
  }
}

/** Migrate a v1 snapshot to v2. @throws MIGRATION_FAILED / INVALID_ARGUMENT */
export function migrateRegistryV1ToV2(snapshot) {
  if (detectRegistryVersion(snapshot) !== 1) {
    throw new ProtocolError(ErrorCodes.INVALID_ARGUMENT, 'migrateRegistryV1ToV2 expects a v1 snapshot', {
      declared: snapshot.registryVersion ?? snapshot.version ?? null,
    });
  }
  const rawTools = snapshot.tools ?? {};
  let entries;
  if (Array.isArray(rawTools)) {
    entries = rawTools.map((tool) => {
      if (tool === null || typeof tool !== 'object' || typeof tool.name !== 'string') {
        throw migrationError('v1 tools array entries must be objects with a string name');
      }
      return [tool.name, tool];
    });
  } else if (rawTools !== null && typeof rawTools === 'object') {
    entries = Object.entries(rawTools);
  } else {
    throw migrationError('v1 snapshot tools must be an object map or an array');
  }

  const tools = [];
  const seen = new Set();
  for (const [rawName, rawTool] of entries) {
    const tool = migrateToolV1(rawName, rawTool);
    if (seen.has(tool.name)) {
      throw migrationError(`Duplicate tool after migration: ${tool.name}`, { tool: tool.name });
    }
    seen.add(tool.name);
    tools.push(tool);
  }
  tools.sort((a, b) => a.name.localeCompare(b.name));

  return {
    registryVersion: REGISTRY_VERSION,
    protocolVersion: PROTOCOL_VERSION,
    tools: tools.map((tool) => structuredClone(tool)),
  };
}

/** Normalize a v2 snapshot (validates every tool, sorts by name). */
export function normalizeRegistryV2(snapshot) {
  if (detectRegistryVersion(snapshot) !== 2) {
    throw new ProtocolError(ErrorCodes.INVALID_ARGUMENT, 'normalizeRegistryV2 expects a v2 snapshot', {
      declared: snapshot.registryVersion ?? snapshot.version ?? null,
    });
  }
  if (!Array.isArray(snapshot.tools)) {
    throw migrationError('v2 snapshot tools must be an array');
  }
  const tools = [];
  const seen = new Set();
  for (const rawTool of snapshot.tools) {
    let tool;
    try {
      tool = defineTool(rawTool);
    } catch (error) {
      if (error instanceof ProtocolError) {
        throw migrationError(`Invalid tool in v2 snapshot: ${error.message}`, {
          tool: rawTool?.name ?? null,
          cause: error.code,
          causeDetails: error.details,
        });
      }
      throw error;
    }
    if (seen.has(tool.name)) {
      throw migrationError(`Duplicate tool in v2 snapshot: ${tool.name}`, { tool: tool.name });
    }
    seen.add(tool.name);
    tools.push(structuredClone(tool));
  }
  tools.sort((a, b) => a.name.localeCompare(b.name));
  return {
    registryVersion: REGISTRY_VERSION,
    protocolVersion: typeof snapshot.protocolVersion === 'string' ? snapshot.protocolVersion : PROTOCOL_VERSION,
    tools,
  };
}

/**
 * Migrate any supported snapshot to the current format.
 * v1 -> v2, v2 -> normalized v2 (idempotent).
 */
export function migrateRegistry(snapshot) {
  return detectRegistryVersion(snapshot) === 1
    ? migrateRegistryV1ToV2(snapshot)
    : normalizeRegistryV2(snapshot);
}
