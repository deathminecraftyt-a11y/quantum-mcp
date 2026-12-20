/**
 * Dynamic tool registry.
 *
 * Tools can be registered and unregistered at runtime; every mutation
 * emits a change event so transports can push `tools/list_changed`
 * notifications. Definitions are validated on the way in and stored
 * frozen; handlers are kept apart from definitions and are never
 * serialized into snapshots.
 */

import { ErrorCodes, ProtocolError } from './errors.js';
import { migrateRegistry } from './migrations.js';
import {
  defineTool,
  isInNamespace,
  parseNamespace,
  parseToolName,
  validateToolArguments,
  validateToolResult,
} from './schema.js';
import { PROTOCOL_VERSION, REGISTRY_VERSION } from './version.js';

export class ToolRegistry {
  #tools = new Map(); // fullName -> frozen definition
  #handlers = new Map(); // fullName -> function
  #listeners = new Set();

  /**
   * Register a tool, optionally with its handler.
   * @param {object} definition see defineTool
   * @param {Function} [handler] async (args, context) => result
   * @param {object} [options]
   * @param {boolean} [options.replace] allow overwriting an existing tool
   * @returns the normalized frozen definition
   * @throws TOOL_ALREADY_REGISTERED | INVALID_TOOL_NAME |
   *         INVALID_TOOL_SCHEMA | INVALID_ARGUMENT
   */
  register(definition, handler, options = {}) {
    if (handler !== undefined && handler !== null && typeof handler !== 'function'
        && typeof handler === 'object') {
      // register(def, { replace: true }) convenience form.
      options = handler;
      handler = undefined;
    }
    if (handler !== undefined && handler !== null && typeof handler !== 'function') {
      throw new ProtocolError(ErrorCodes.INVALID_ARGUMENT, 'Handler must be a function', {
        received: typeof handler,
      });
    }
    // Foreign tool objects (e.g. from the gateway) embed their handler.
    if ((handler === undefined || handler === null) && definition !== null && typeof definition === 'object') {
      const embedded = definition.handler ?? definition.execute ?? definition.run;
      if (typeof embedded === 'function') handler = embedded;
    }
    const tool = defineTool(definition);
    const exists = this.#tools.has(tool.name);
    if (exists && options.replace !== true) {
      throw new ProtocolError(ErrorCodes.TOOL_ALREADY_REGISTERED, `Tool already registered: ${tool.name}`, {
        name: tool.name,
      });
    }
    this.#tools.set(tool.name, tool);
    if (typeof handler === 'function') {
      this.#handlers.set(tool.name, handler);
    } else if (!exists) {
      this.#handlers.delete(tool.name);
    }
    this.#emit({ type: exists ? 'replaced' : 'registered', name: tool.name, namespace: tool.namespace });
    return tool;
  }

  /**
   * Remove a tool and its handler.
   * @returns {boolean} true if a tool was removed
   * @throws INVALID_TOOL_NAME on a malformed name
   */
  unregister(name) {
    parseToolName(name);
    if (!this.#tools.has(name)) return false;
    const { namespace } = this.#tools.get(name);
    this.#tools.delete(name);
    this.#handlers.delete(name);
    this.#emit({ type: 'unregistered', name, namespace });
    return true;
  }

  /**
   * Look up a tool definition.
   * @returns {object|undefined} undefined when absent (Map-like);
   *   use call() when a TOOL_NOT_FOUND error is wanted.
   */
  get(name) {
    return typeof name === 'string' ? this.#tools.get(name) : undefined;
  }

  has(name) {
    return typeof name === 'string' && this.#tools.has(name);
  }

  get size() {
    return this.#tools.size;
  }

  /**
   * List tool definitions, sorted by name.
   * @param {object} [filter]
   * @param {string} [filter.namespace] "service" or "service.*" —
   *        includes nested namespaces (service.group.tool)
   * @param {string} [filter.prefix] raw name prefix
   */
  list(filter = {}) {
    let tools = [...this.#tools.values()];
    if (filter.namespace !== undefined) {
      const namespace = parseNamespace(filter.namespace);
      tools = tools.filter((tool) => isInNamespace(tool.name, namespace));
    }
    if (filter.prefix !== undefined) {
      if (typeof filter.prefix !== 'string') {
        throw new ProtocolError(ErrorCodes.INVALID_ARGUMENT, 'prefix filter must be a string');
      }
      tools = tools.filter((tool) => tool.name.startsWith(filter.prefix));
    }
    return tools.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Sorted unique namespaces currently present, e.g. ["filesystem", "web"]. */
  namespaces() {
    return [...new Set([...this.#tools.values()].map((tool) => tool.namespace))].sort();
  }

  /** Remove every tool. Emits one "cleared" event if anything was removed. */
  clear() {
    if (this.#tools.size === 0) return;
    this.#tools.clear();
    this.#handlers.clear();
    this.#emit({ type: 'cleared', name: null, namespace: null });
  }

  /**
   * Subscribe to registry changes.
   * Events: { type: 'registered'|'replaced'|'unregistered'|'cleared',
   *           name: string|null, namespace: string|null }
   * Listener exceptions are swallowed so a broken observer cannot
   * corrupt a mutation that already happened.
   * @returns {Function} unsubscribe
   */
  onChange(listener) {
    if (typeof listener !== 'function') {
      throw new ProtocolError(ErrorCodes.INVALID_ARGUMENT, 'Listener must be a function');
    }
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #emit(event) {
    const frozen = Object.freeze(event);
    for (const listener of this.#listeners) {
      try {
        listener(frozen);
      } catch {
        // Observer errors must not break the registry.
      }
    }
  }

  /**
   * Validate arguments, run the handler, validate the result.
   * @throws TOOL_NOT_FOUND | TOOL_HANDLER_MISSING | VALIDATION_FAILED
   */
  async call(name, args, context) {
    const tool = this.get(name);
    if (!tool) {
      throw new ProtocolError(ErrorCodes.TOOL_NOT_FOUND, `Tool not found: ${name}`, { name });
    }
    const handler = this.#handlers.get(name);
    if (!handler) {
      throw new ProtocolError(ErrorCodes.TOOL_HANDLER_MISSING, `Tool has no handler: ${name}`, { name });
    }
    const validatedArgs = validateToolArguments(tool, args);
    const result = await handler(validatedArgs, context);
    return validateToolResult(tool, result);
  }

  /** Serializable v2 snapshot (definitions only, never handlers). */
  toJSON() {
    return {
      registryVersion: REGISTRY_VERSION,
      protocolVersion: PROTOCOL_VERSION,
      tools: this.list().map((tool) => structuredClone(tool)),
    };
  }

  /**
   * Build a registry from a snapshot of any supported version
   * (v1 snapshots are migrated transparently). Handlers are not
   * restored; re-register with { replace: true } to attach them.
   */
  static fromJSON(snapshot) {
    const migrated = migrateRegistry(snapshot);
    const registry = new ToolRegistry();
    for (const tool of migrated.tools) {
      registry.#tools.set(tool.name, defineTool(tool));
    }
    return registry;
  }
}

/**
 * Factory recognised by sibling packages that load this package
 * dynamically (e.g. the gateway's protocol-loader).
 * @param {object[]} [tools] definitions, handlers may be embedded
 */
export function createRegistry(tools = []) {
  const registry = new ToolRegistry();
  for (const tool of tools) registry.register(tool);
  return registry;
}

/** Alias of createRegistry. */
export const createToolRegistry = createRegistry;
