/**
 * @quantum-mcp/protocol — public API.
 * Zero dependencies, Node >= 18, ESM.
 */

export { ErrorCodes, ProtocolError, isProtocolError } from './errors.js';

export {
  PROTOCOL_VERSION,
  REGISTRY_VERSION,
  SUPPORTED_MAJORS,
  parseVersion,
  isValidVersion,
  formatVersion,
  compareVersions,
  versionsEqual,
  satisfiesRange,
  negotiateVersion,
  negotiateFromList,
  negotiateHandshake,
} from './version.js';

export {
  parseToolName,
  isValidToolName,
  parseNamespace,
  isInNamespace,
  validateSchema,
  validateValue,
  defineTool,
  validateToolArguments,
  validateToolResult,
} from './schema.js';

export { ToolRegistry, createRegistry, createToolRegistry } from './registry.js';

export {
  DEFAULT_NAMESPACE,
  detectRegistryVersion,
  migrateRegistryV1ToV2,
  normalizeRegistryV2,
  migrateRegistry,
} from './migrations.js';
