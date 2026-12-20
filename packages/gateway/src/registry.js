import { isPublicTool, normalizeScopes, requiredScopesOf } from "./scopes.js";

/**
 * Local minimal tool registry.
 *
 * This is the fallback used when the sibling package `../protocol` does
 * not exist (yet), and it also documents the canonical registry interface
 * that `../protocol` is expected to provide:
 *
 *   registry.register(tool)            -> registry (chainable)
 *   registry.list()                    -> tool descriptors (no handlers)
 *   registry.get(name)                 -> descriptor | undefined
 *   registry.call(name, args, context) -> Promise<any> (handler result)
 *
 * A tool is:
 *   {
 *     name: string,                    // unique, non-empty
 *     description?: string,
 *     inputSchema?: object,            // JSON Schema for the arguments
 *     requiredScopes?: string[],       // scopes the caller must hold
 *     handler: (args, context) => any  // may be async
 *   }
 *
 * `context` is { subject, scopes, requestId, remoteAddress }.
 */

const TOOL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function validateTool(tool) {
  if (!tool || typeof tool !== "object") {
    throw new TypeError("tool must be an object");
  }
  if (typeof tool.name !== "string" || !TOOL_NAME_RE.test(tool.name)) {
    throw new TypeError(
      `tool.name must match ${TOOL_NAME_RE} (got ${JSON.stringify(tool.name)})`,
    );
  }
  const handler = tool.handler ?? tool.execute ?? tool.run;
  if (typeof handler !== "function") {
    throw new TypeError(`tool "${tool.name}" needs a handler function`);
  }
  if (
    tool.inputSchema != null &&
    (typeof tool.inputSchema !== "object" || Array.isArray(tool.inputSchema))
  ) {
    throw new TypeError(`tool "${tool.name}" inputSchema must be an object`);
  }
  // Throws on malformed scopes.
  normalizeScopes(requiredScopesOf(tool));
  return tool;
}

/** Public descriptor of a tool: everything except the handler. */
export function describeTool(tool) {
  const descriptor = {
    name: tool.name,
    description: tool.description ?? "",
    inputSchema: tool.inputSchema ?? { type: "object", properties: {} },
  };
  const requiredScopes = requiredScopesOf(tool);
  if (requiredScopes.length > 0) descriptor.requiredScopes = requiredScopes;
  if (isPublicTool(tool)) descriptor.public = true;
  // Pass through descriptive fields a foreign registry may carry
  // (../protocol definitions have namespace/version/outputSchema/metadata).
  for (const field of ["title", "namespace", "version", "outputSchema", "metadata"]) {
    if (tool[field] !== undefined) descriptor[field] = tool[field];
  }
  if (tool.annotations && typeof tool.annotations === "object") {
    descriptor.annotations = tool.annotations;
  }
  return descriptor;
}

export class ToolRegistry {
  #tools = new Map();

  constructor(tools = []) {
    for (const tool of tools) this.register(tool);
  }

  register(tool) {
    validateTool(tool);
    if (this.#tools.has(tool.name)) {
      throw new Error(`tool "${tool.name}" is already registered`);
    }
    this.#tools.set(tool.name, tool);
    return this;
  }

  has(name) {
    return this.#tools.has(name);
  }

  get(name) {
    const tool = this.#tools.get(name);
    return tool ? describeTool(tool) : undefined;
  }

  list() {
    return [...this.#tools.values()].map(describeTool);
  }

  async call(name, args = {}, context = {}) {
    const tool = this.#tools.get(name);
    if (!tool) {
      const error = new Error(`unknown tool: ${name}`);
      error.code = "UNKNOWN_TOOL";
      throw error;
    }
    const handler = tool.handler ?? tool.execute ?? tool.run;
    return handler(args ?? {}, context);
  }

  get size() {
    return this.#tools.size;
  }
}

/**
 * Adapt a foreign registry object (typically from `../protocol`) to the
 * canonical interface above. Common alias spellings are accepted so the
 * two packages can evolve independently:
 *
 *   register | registerTool | add | addTool
 *   list     | listTools    | tools (array or Map)
 *   get      | getTool      | has
 *   call     | callTool     | invoke | execute
 *
 * If the foreign object only exposes a `tools` array/Map of tool objects
 * with handlers, calls are dispatched locally from that collection.
 */
export function adaptRegistry(foreign, source = "external") {
  if (foreign instanceof ToolRegistry) return foreign;
  if (!foreign || (typeof foreign !== "object" && typeof foreign !== "function")) {
    throw new TypeError(`registry from ${source} is not an object`);
  }

  const pick = (...names) => {
    for (const name of names) {
      if (typeof foreign[name] === "function") return foreign[name].bind(foreign);
    }
    return null;
  };

  const registerFn = pick("register", "registerTool", "add", "addTool");
  const listFn = pick("list", "listTools", "getTools");
  const getFn = pick("get", "getTool");
  const callFn = pick("call", "callTool", "invoke", "execute");

  const localTools = () => {
    const raw = foreign.tools;
    if (Array.isArray(raw)) return raw;
    if (raw instanceof Map) return [...raw.values()];
    if (raw && typeof raw === "object") return Object.values(raw);
    return null;
  };

  if (!listFn && !localTools()) {
    throw new TypeError(
      `registry from ${source} exposes neither list()/listTools() nor a tools collection`,
    );
  }

  const listRaw = () => {
    const listed = listFn ? listFn() : localTools();
    if (listed instanceof Map) return [...listed.values()];
    if (!Array.isArray(listed)) {
      throw new TypeError(`registry from ${source}: list() must return an array`);
    }
    return listed;
  };

  return {
    source,
    register(tool) {
      validateTool(tool);
      if (registerFn && registerFn.length >= 2) {
        // ../protocol style: register(definition, handler). The definition
        // keeps only known fields, so scopes travel in metadata and a
        // non-empty description is synthesised when missing.
        const requiredScopes = requiredScopesOf(tool);
        const definition = {
          name: tool.name,
          description: tool.description?.trim() ? tool.description : tool.name,
          inputSchema: tool.inputSchema ?? { type: "object", properties: {} },
          metadata: {
            ...(tool.metadata ?? {}),
            ...(requiredScopes.length > 0 ? { requiredScopes } : {}),
            ...(isPublicTool(tool) ? { public: true } : {}),
          },
        };
        if (tool.version !== undefined) definition.version = tool.version;
        if (tool.outputSchema !== undefined) {
          definition.outputSchema = tool.outputSchema;
        }
        registerFn(definition, tool.handler ?? tool.execute ?? tool.run);
      } else if (registerFn) {
        registerFn(tool);
      } else if (Array.isArray(foreign.tools)) {
        foreign.tools.push(tool);
      } else if (foreign.tools instanceof Map) {
        foreign.tools.set(tool.name, tool);
      } else {
        throw new TypeError(`registry from ${source} is read-only (no register)`);
      }
      return this;
    },
    list() {
      return listRaw().map((tool) =>
        tool && typeof tool === "object" && "name" in tool
          ? describeTool(tool)
          : tool,
      );
    },
    get(name) {
      if (getFn) {
        let found;
        try {
          found = getFn(name);
        } catch {
          // ../protocol get() throws TOOL_NOT_FOUND / INVALID_TOOL_NAME
          // instead of returning undefined; that is simply a miss here.
          found = undefined;
        }
        if (found) return describeTool(found);
        // Fall through to the list lookup for registries whose get()
        // misses tools that list() knows about.
      }
      const found = listRaw().find((tool) => tool?.name === name);
      return found ? describeTool(found) : undefined;
    },
    async call(name, args = {}, context = {}) {
      if (callFn) return callFn(name, args ?? {}, context);
      const tool = (localTools() ?? []).find((entry) => entry?.name === name);
      if (!tool) {
        const error = new Error(`unknown tool: ${name}`);
        error.code = "UNKNOWN_TOOL";
        throw error;
      }
      const handler = tool.handler ?? tool.execute ?? tool.run;
      if (typeof handler !== "function") {
        throw new TypeError(`tool "${name}" from ${source} has no handler`);
      }
      return handler(args ?? {}, context);
    },
  };
}
