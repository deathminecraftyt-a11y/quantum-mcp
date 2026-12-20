/**
 * Stable protocol errors.
 *
 * Error codes are part of the wire contract: once published, a code is
 * never renamed, reused for another meaning, or removed. New failures
 * get new codes. Messages are human-readable and may be reworded;
 * consumers MUST branch on `code`, never on `message`.
 */

export const ErrorCodes = Object.freeze({
  INVALID_VERSION: 'INVALID_VERSION',
  INCOMPATIBLE_VERSION: 'INCOMPATIBLE_VERSION',
  INVALID_TOOL_SCHEMA: 'INVALID_TOOL_SCHEMA',
  INVALID_TOOL_NAME: 'INVALID_TOOL_NAME',
  INVALID_NAMESPACE: 'INVALID_NAMESPACE',
  TOOL_ALREADY_REGISTERED: 'TOOL_ALREADY_REGISTERED',
  TOOL_NOT_FOUND: 'TOOL_NOT_FOUND',
  TOOL_HANDLER_MISSING: 'TOOL_HANDLER_MISSING',
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  INVALID_ARGUMENT: 'INVALID_ARGUMENT',
  UNSUPPORTED_REGISTRY_VERSION: 'UNSUPPORTED_REGISTRY_VERSION',
  MIGRATION_FAILED: 'MIGRATION_FAILED',
});

const DEFAULT_MESSAGES = Object.freeze({
  INVALID_VERSION: 'Invalid semantic version',
  INCOMPATIBLE_VERSION: 'Incompatible protocol version',
  INVALID_TOOL_SCHEMA: 'Invalid tool schema',
  INVALID_TOOL_NAME: 'Invalid tool name',
  INVALID_NAMESPACE: 'Invalid namespace',
  TOOL_ALREADY_REGISTERED: 'Tool already registered',
  TOOL_NOT_FOUND: 'Tool not found',
  TOOL_HANDLER_MISSING: 'Tool has no handler',
  VALIDATION_FAILED: 'Validation failed',
  INVALID_ARGUMENT: 'Invalid argument',
  UNSUPPORTED_REGISTRY_VERSION: 'Unsupported registry version',
  MIGRATION_FAILED: 'Registry migration failed',
});

export class ProtocolError extends Error {
  /**
   * @param {string} code one of ErrorCodes
   * @param {string} [message] human-readable detail (not part of contract)
   * @param {object} [details] structured, JSON-serializable context
   */
  constructor(code, message, details) {
    if (!Object.prototype.hasOwnProperty.call(ErrorCodes, code)) {
      // Programming error in this package, not a wire condition.
      throw new TypeError(`Unknown protocol error code: ${String(code)}`);
    }
    super(message ?? DEFAULT_MESSAGES[code]);
    this.name = 'ProtocolError';
    this.code = code;
    this.details = details ?? {};
  }

  /** Wire representation: { code, message, details }. */
  toJSON() {
    return { code: this.code, message: this.message, details: this.details };
  }

  /** Rebuild from a wire representation. Unknown codes are rejected. */
  static fromJSON(data) {
    if (data === null || typeof data !== 'object' || typeof data.code !== 'string') {
      throw new ProtocolError(ErrorCodes.INVALID_ARGUMENT, 'Error payload must be an object with a string code', {
        received: data === null ? 'null' : typeof data,
      });
    }
    if (!Object.prototype.hasOwnProperty.call(ErrorCodes, data.code)) {
      throw new ProtocolError(ErrorCodes.INVALID_ARGUMENT, `Unknown error code: ${data.code}`, { code: data.code });
    }
    return new ProtocolError(
      data.code,
      typeof data.message === 'string' ? data.message : undefined,
      data.details !== null && typeof data.details === 'object' ? data.details : {},
    );
  }
}

export function isProtocolError(value) {
  return value instanceof ProtocolError;
}
