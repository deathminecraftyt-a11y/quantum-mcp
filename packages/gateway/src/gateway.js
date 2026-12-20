import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

import { Journal } from "./journal.js";
import { loadProtocolRegistry } from "./protocol-loader.js";
import { RateLimiter } from "./rate-limit.js";
import { ToolRegistry, adaptRegistry } from "./registry.js";
import { hasAllScopes, isPublicTool, normalizeScopes, requiredScopesOf } from "./scopes.js";

export const GATEWAY_NAME = "quantum-mcp-gateway";
export const GATEWAY_VERSION = "0.1.0";
export const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze([
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
]);

/** JSON-RPC error codes (standard range plus gateway-specific -320xx). */
export const ErrorCodes = Object.freeze({
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  UNAUTHORIZED: -32001,
  FORBIDDEN_SCOPE: -32003,
  RATE_LIMITED: -32029,
});

class RpcError extends Error {
  constructor(code, message, httpStatus = 200, data = undefined) {
    super(message);
    this.code = code;
    this.httpStatus = httpStatus;
    this.data = data;
  }
}

function isPlainObject(value) {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest();
}

/**
 * Normalise the `tokens` option into [{digest, subject, scopes}].
 * Accepted shapes:
 *   { "<token>": ["scope", ...] }
 *   { "<token>": { subject: "alice", scopes: ["scope"] } }
 *   Map with the same values
 *   [{ token: "<token>", subject: "alice", scopes: ["scope"] }]
 * Raw tokens are hashed immediately and never stored or journalled.
 */
function normalizeTokens(tokens) {
  if (tokens == null) return [];
  let entries;
  if (Array.isArray(tokens)) {
    entries = tokens.map((entry) => {
      if (!isPlainObject(entry) || typeof entry.token !== "string") {
        throw new TypeError("tokens array entries need a string `token`");
      }
      return [entry.token, entry];
    });
  } else if (tokens instanceof Map) {
    entries = [...tokens.entries()];
  } else if (isPlainObject(tokens)) {
    entries = Object.entries(tokens);
  } else {
    throw new TypeError("tokens must be an object, a Map or an array");
  }
  return entries.map(([token, value]) => {
    if (typeof token !== "string" || token.length === 0) {
      throw new TypeError("every token must be a non-empty string");
    }
    const identity = Array.isArray(value) || typeof value === "string"
      ? { scopes: value }
      : value;
    if (!isPlainObject(identity)) {
      throw new TypeError("token identity must be scopes or {subject, scopes}");
    }
    return {
      digest: sha256(token),
      subject:
        typeof identity.subject === "string" && identity.subject
          ? identity.subject
          : "authenticated",
      scopes: normalizeScopes(identity.scopes ?? []),
    };
  });
}

function authenticate(req, { tokenIdentities, defaultScopes, trustScopeHeader }) {
  const headerScopes = trustScopeHeader
    ? normalizeScopes(req.headers["x-quantum-scopes"] ?? [])
    : [];

  if (tokenIdentities.length === 0) {
    return {
      authenticated: false,
      subject: "anonymous",
      scopes: [...new Set([...defaultScopes, ...headerScopes])],
    };
  }

  const header = req.headers.authorization ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) return null;
  const digest = sha256(match[1].trim());
  let identity = null;
  for (const candidate of tokenIdentities) {
    if (timingSafeEqual(digest, candidate.digest)) identity = candidate;
  }
  if (!identity) return null;
  return {
    authenticated: true,
    subject: identity.subject,
    scopes: [...new Set([...identity.scopes, ...headerScopes])],
  };
}

/** Minimal JSON-Schema check: object type, required fields, primitive types. */
function validateArguments(tool, args) {
  const schema = tool.inputSchema;
  if (!isPlainObject(schema)) return;
  if (!isPlainObject(args)) {
    throw new RpcError(
      ErrorCodes.INVALID_PARAMS,
      `tool "${tool.name}" arguments must be an object`,
    );
  }
  const problems = [];
  for (const field of schema.required ?? []) {
    if (!(field in args)) problems.push(`missing required argument "${field}"`);
  }
  const typeChecks = {
    string: (v) => typeof v === "string",
    number: (v) => typeof v === "number" && Number.isFinite(v),
    integer: (v) => Number.isInteger(v),
    boolean: (v) => typeof v === "boolean",
    array: (v) => Array.isArray(v),
    object: (v) => isPlainObject(v),
  };
  for (const [field, property] of Object.entries(schema.properties ?? {})) {
    if (!(field in args) || !isPlainObject(property)) continue;
    const check = typeChecks[property.type];
    if (check && !check(args[field])) {
      problems.push(`argument "${field}" must be of type ${property.type}`);
    }
    if (Array.isArray(property.enum) && !property.enum.includes(args[field])) {
      problems.push(`argument "${field}" must be one of ${JSON.stringify(property.enum)}`);
    }
  }
  if (problems.length > 0) {
    throw new RpcError(
      ErrorCodes.INVALID_PARAMS,
      `invalid arguments for tool "${tool.name}": ${problems.join("; ")}`,
    );
  }
}

function normalizeToolResult(result) {
  if (isPlainObject(result) && Array.isArray(result.content)) {
    return result;
  }
  if (typeof result === "string") {
    return { content: [{ type: "text", text: result }], isError: false };
  }
  if (result === undefined) {
    return { content: [], isError: false };
  }
  return {
    content: [{ type: "text", text: JSON.stringify(result) }],
    structuredContent: result,
    isError: false,
  };
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...extraHeaders,
  });
  res.end(body);
}

function sendRpcResult(res, id, result, extraHeaders) {
  sendJson(res, 200, { jsonrpc: "2.0", id, result }, extraHeaders);
}

function sendRpcError(res, id, error, extraHeaders = {}) {
  const rpcError =
    error instanceof RpcError
      ? error
      : new RpcError(ErrorCodes.INTERNAL_ERROR, "internal error", 500);
  const payload = {
    jsonrpc: "2.0",
    id: id ?? null,
    error: { code: rpcError.code, message: rpcError.message },
  };
  if (rpcError.data !== undefined) payload.error.data = rpcError.data;
  sendJson(res, rpcError.httpStatus, payload, extraHeaders);
}

async function readBody(req, maxBodyBytes) {
  const chunks = [];
  let size = 0;
  let tooLarge = false;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBodyBytes) {
      tooLarge = true; // keep draining, stop storing
    } else {
      chunks.push(chunk);
    }
  }
  if (tooLarge) {
    throw new RpcError(
      ErrorCodes.INVALID_REQUEST,
      `request body exceeds ${maxBodyBytes} bytes`,
      413,
    );
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Create the gateway around an already-resolved registry (synchronous).
 * Prefer createGateway() unless you supply `registry`/`tools` yourself.
 *
 * Options:
 *   registry                 canonical or foreign registry object
 *   tools                    array of tools for a fresh local registry
 *   tokens                   bearer tokens -> identity/scopes (see above);
 *                            when set, /mcp requires a valid token
 *   defaultScopes            scopes for anonymous callers (no tokens set)
 *   trustScopeHeader         honour `x-quantum-scopes` (local dev only!)
 *   exposeUnauthorizedTools  list tools the caller may not call (default no)
 *   rateLimit                {windowMs, max} | false to disable
 *   journal                  Journal instance | {maxEntries, onEntry} | false
 *   maxBodyBytes             default 1 MiB
 *   pageSize                 tools/list page size, default 100
 *   instructions             optional string returned by initialize
 *   serverInfo               {name, version} override for initialize/version
 */
export function createGatewayServer(options = {}) {
  if (!isPlainObject(options)) throw new TypeError("options must be an object");

  const registry = options.registry
    ? adaptRegistry(options.registry, "options.registry")
    : new ToolRegistry(options.tools ?? []);
  const registrySource =
    options.registrySource ?? (options.registry ? "provided" : "local");

  const tokenIdentities = normalizeTokens(options.tokens);
  const defaultScopes = normalizeScopes(options.defaultScopes ?? []);
  const trustScopeHeader = options.trustScopeHeader === true;
  const exposeUnauthorizedTools = options.exposeUnauthorizedTools === true;
  const allowedOrigins = new Set(
    (Array.isArray(options.allowedOrigins) ? options.allowedOrigins : [])
      .filter((o) => typeof o === "string")
      .map((o) => o.replace(/\/+$/, "")),
  );
  // MCP Streamable HTTP: validate Origin when present (anti DNS-rebinding).
  // Absent Origin (non-browser clients) is allowed; loopback browser origins
  // and explicitly configured origins are allowed; everything else 403.
  function originAllowed(origin) {
    if (origin == null || origin === "") return true;
    if (allowedOrigins.has(String(origin).replace(/\/+$/, ""))) return true;
    try {
      const u = new URL(origin);
      return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(u.hostname);
    } catch { return false; }
  }
  const maxBodyBytes = options.maxBodyBytes ?? 1024 * 1024;
  if (!Number.isInteger(maxBodyBytes) || maxBodyBytes < 1) {
    throw new TypeError("maxBodyBytes must be a positive integer");
  }
  const pageSize = options.pageSize ?? 100;
  if (!Number.isInteger(pageSize) || pageSize < 1) {
    throw new TypeError("pageSize must be a positive integer");
  }
  const serverInfo = {
    name: options.serverInfo?.name ?? GATEWAY_NAME,
    version: options.serverInfo?.version ?? GATEWAY_VERSION,
  };

  const journal =
    options.journal === false
      ? null
      : options.journal instanceof Journal
        ? options.journal
        : new Journal(options.journal ?? {});
  const rateLimiter =
    options.rateLimit === false ? null : new RateLimiter(options.rateLimit ?? {});
  const startedAt = Date.now();

  const record = (entry) => journal?.record(entry);

  function rateLimitHeaders(result) {
    if (!result) return {};
    return {
      "x-ratelimit-limit": String(result.limit),
      "x-ratelimit-remaining": String(result.remaining),
      "x-ratelimit-reset": String(Math.ceil(result.resetAt / 1000)),
    };
  }

  async function dispatch(message, caller, remoteAddress) {
    const { method, params, id } = message;

    switch (method) {
      case "initialize": {
        if (params != null && !isPlainObject(params)) {
          throw new RpcError(ErrorCodes.INVALID_PARAMS, "initialize params must be an object");
        }
        const requested = params?.protocolVersion;
        const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
          ? requested
          : SUPPORTED_PROTOCOL_VERSIONS[0];
        const result = {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo,
        };
        if (options.instructions) result.instructions = options.instructions;
        return result;
      }

      case "ping":
        return {};

      case "tools/list": {
        if (params != null && !isPlainObject(params)) {
          throw new RpcError(ErrorCodes.INVALID_PARAMS, "tools/list params must be an object");
        }
        let offset = 0;
        if (params?.cursor != null) {
          try {
            offset = JSON.parse(
              Buffer.from(String(params.cursor), "base64url").toString("utf8"),
            ).offset;
          } catch {
            throw new RpcError(ErrorCodes.INVALID_PARAMS, "invalid cursor");
          }
          if (!Number.isInteger(offset) || offset < 0) {
            throw new RpcError(ErrorCodes.INVALID_PARAMS, "invalid cursor");
          }
        }
        const visible = registry
          .list()
          .filter(
            (tool) =>
              exposeUnauthorizedTools ||
              isPublicTool(tool) ||
              (requiredScopesOf(tool).length > 0 &&
                hasAllScopes(caller.scopes, requiredScopesOf(tool))),
          );
        const page = visible.slice(offset, offset + pageSize);
        const result = { tools: page };
        if (offset + pageSize < visible.length) {
          result.nextCursor = Buffer.from(
            JSON.stringify({ offset: offset + pageSize }),
            "utf8",
          ).toString("base64url");
        }
        return result;
      }

      case "tools/call": {
        if (!isPlainObject(params) || typeof params.name !== "string" || !params.name) {
          throw new RpcError(
            ErrorCodes.INVALID_PARAMS,
            "tools/call params need a string `name`",
          );
        }
        const args = params.arguments ?? {};
        if (!isPlainObject(args)) {
          throw new RpcError(
            ErrorCodes.INVALID_PARAMS,
            "tools/call `arguments` must be an object",
          );
        }
        const tool = registry.get(params.name);
        if (!tool) {
          throw new RpcError(
            ErrorCodes.INVALID_PARAMS,
            `unknown tool: ${params.name}`,
          );
        }
        const required = requiredScopesOf(tool);
        if (!isPublicTool(tool) && required.length === 0) {
          // Fail-closed: a tool that declares neither scopes nor an
          // explicit `public: true` opt-in is never callable.
          throw new RpcError(
            ErrorCodes.FORBIDDEN_SCOPE,
            `tool "${params.name}" declares no requiredScopes and is not public: refused (fail-closed)`,
            403,
            { requiredScopes: [] },
          );
        }
        if (!hasAllScopes(caller.scopes, required)) {
          throw new RpcError(
            ErrorCodes.FORBIDDEN_SCOPE,
            `missing required scope(s) for tool "${params.name}": ${required.join(", ")}`,
            403,
            { requiredScopes: required },
          );
        }
        validateArguments(tool, args);
        try {
          const result = await registry.call(params.name, args, {
            subject: caller.subject,
            scopes: [...caller.scopes],
            requestId: id,
            remoteAddress,
          });
          return normalizeToolResult(result);
        } catch (error) {
          if (
            error?.code === "UNKNOWN_TOOL" ||
            error?.code === "TOOL_NOT_FOUND" ||
            error?.code === "INVALID_TOOL_NAME"
          ) {
            throw new RpcError(
              ErrorCodes.INVALID_PARAMS,
              `unknown tool: ${params.name}`,
            );
          }
          if (error?.code === "VALIDATION_FAILED") {
            // ../protocol validates arguments more strictly than the
            // gateway's minimal check; surface it as invalid params.
            throw new RpcError(
              ErrorCodes.INVALID_PARAMS,
              error instanceof Error ? error.message : "invalid arguments",
            );
          }
          // Per MCP convention a failing tool is a result with isError,
          // not a JSON-RPC protocol error.
          // Never leak internal error details (hosts, DSNs, paths) to the
          // client. Only errors explicitly marked `expose: true` by a
          // tool (safe, user-facing message) are surfaced verbatim.
          const safeText =
            error && typeof error === "object" && error.expose === true &&
            typeof error.message === "string" && error.message.length <= 500
              ? error.message
              : `tool "${params.name}" failed`;
          console.error(`[quantum-mcp-gateway] tool ${params.name} failed:`, error);
          return {
            content: [{ type: "text", text: safeText }],
            isError: true,
          };
        }
      }

      default:
        throw new RpcError(
          ErrorCodes.METHOD_NOT_FOUND,
          `method not found: ${method}`,
        );
    }
  }

  async function handleMcp(req, res, caller, headers) {
    const started = performance.now();
    let id = null;
    let method = null;
    let toolName = null;
    const finish = (outcome, errorCode = null) =>
      record({
        kind: "mcp",
        method,
        tool: toolName,
        subject: caller.subject,
        remoteAddress: req.socket.remoteAddress ?? null,
        outcome,
        errorCode,
        durationMs: Math.round((performance.now() - started) * 1000) / 1000,
      });

    try {
      const contentType = (req.headers["content-type"] ?? "")
        .split(";")[0]
        .trim()
        .toLowerCase();
      if (contentType !== "application/json") {
        throw new RpcError(
          ErrorCodes.INVALID_REQUEST,
          "content-type must be application/json",
          415,
        );
      }
      const raw = await readBody(req, maxBodyBytes);
      let message;
      try {
        message = JSON.parse(raw);
      } catch {
        throw new RpcError(ErrorCodes.PARSE_ERROR, "parse error: invalid JSON", 400);
      }
      if (!isPlainObject(message) || message.jsonrpc !== "2.0") {
        throw new RpcError(
          ErrorCodes.INVALID_REQUEST,
          'invalid request: expected a JSON-RPC 2.0 object (batching is not supported)',
          400,
        );
      }
      if (typeof message.method !== "string" || !message.method) {
        throw new RpcError(
          ErrorCodes.INVALID_REQUEST,
          "invalid request: `method` must be a non-empty string",
          400,
        );
      }
      method = message.method;
      if (method === "tools/call" && isPlainObject(message.params)) {
        toolName = typeof message.params.name === "string" ? message.params.name : null;
      }

      const isNotification = !("id" in message);
      if (isNotification) {
        if (!method.startsWith("notifications/")) {
          throw new RpcError(
            ErrorCodes.INVALID_REQUEST,
            "invalid request: only notifications/* may omit `id`",
            400,
          );
        }
        res.writeHead(202, { "cache-control": "no-store", ...headers });
        res.end();
        finish("notification");
        return;
      }
      id = message.id;
      if (typeof id !== "string" && typeof id !== "number" && id !== null) {
        throw new RpcError(
          ErrorCodes.INVALID_REQUEST,
          "invalid request: `id` must be a string, number or null",
          400,
        );
      }

      const result = await dispatch(message, caller, req.socket.remoteAddress ?? null);
      sendRpcResult(res, id, result, headers);
      finish(result?.isError ? "tool_error" : "ok");
    } catch (error) {
      const rpcError =
        error instanceof RpcError
          ? error
          : new RpcError(ErrorCodes.INTERNAL_ERROR, "internal error", 500);
      if (!(error instanceof RpcError)) {
        // Keep the real cause visible to the operator, never to the client.
        console.error("[quantum-mcp-gateway] unhandled error:", error);
      }
      sendRpcError(res, id, rpcError, headers);
      finish("error", rpcError.code);
    }
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const path = url.pathname;

      if (path === "/health" || path === "/version") {
        if (req.method !== "GET") {
          return sendJson(
            res,
            405,
            { error: "method not allowed" },
            { allow: "GET" },
          );
        }
        if (path === "/health") {
          return sendJson(res, 200, {
            status: "ok",
            name: serverInfo.name,
            version: serverInfo.version,
            uptimeMs: Date.now() - startedAt,
            registrySource,
          });
        }
        return sendJson(res, 200, {
          name: serverInfo.name,
          version: serverInfo.version,
          protocolVersions: [...SUPPORTED_PROTOCOL_VERSIONS],
          registrySource,
          ...(options.registryProtocolVersion
            ? { registryProtocolVersion: options.registryProtocolVersion }
            : {}),
        });
      }

      if (path !== "/mcp" && path !== "/journal") {
        return sendJson(res, 404, { error: "not found" });
      }
      if (path === "/mcp" && req.method !== "POST") {
        return sendJson(
          res,
          405,
          {
            jsonrpc: "2.0",
            id: null,
            error: {
              code: ErrorCodes.INVALID_REQUEST,
              message: "method not allowed: /mcp only accepts POST (no SSE stream)",
            },
          },
          { allow: "POST" },
        );
      }
      if (path === "/journal" && req.method !== "GET") {
        return sendJson(res, 405, { error: "method not allowed" }, { allow: "GET" });
      }

      if (!originAllowed(req.headers.origin)) {
        record({
          kind: path === "/mcp" ? "mcp" : "journal",
          method: null, tool: null, subject: "unauthenticated",
          remoteAddress: req.socket.remoteAddress ?? null,
          outcome: "origin_rejected", errorCode: ErrorCodes.FORBIDDEN_SCOPE, durationMs: 0,
        });
        return sendRpcError(res, null,
          new RpcError(ErrorCodes.FORBIDDEN_SCOPE, "origin not allowed", 403));
      }
      const caller = authenticate(req, {
        tokenIdentities,
        defaultScopes,
        trustScopeHeader,
      });
      const rateKey = caller
        ? `subject:${caller.subject}`
        : `ip:${req.socket.remoteAddress ?? "unknown"}`;
      const rate = rateLimiter?.check(rateKey) ?? null;
      const headers = rateLimitHeaders(rate);
      if (rate && !rate.allowed) {
        record({
          kind: path === "/mcp" ? "mcp" : "journal",
          method: null,
          tool: null,
          subject: caller?.subject ?? "unauthenticated",
          remoteAddress: req.socket.remoteAddress ?? null,
          outcome: "rate_limited",
          errorCode: ErrorCodes.RATE_LIMITED,
          durationMs: 0,
        });
        return sendRpcError(
          res,
          null,
          new RpcError(ErrorCodes.RATE_LIMITED, "rate limit exceeded", 429),
          { ...headers, "retry-after": String(Math.ceil(rate.retryAfterMs / 1000)) },
        );
      }
      if (!caller) {
        record({
          kind: path === "/mcp" ? "mcp" : "journal",
          method: null,
          tool: null,
          subject: "unauthenticated",
          remoteAddress: req.socket.remoteAddress ?? null,
          outcome: "unauthorized",
          errorCode: ErrorCodes.UNAUTHORIZED,
          durationMs: 0,
        });
        return sendRpcError(
          res,
          null,
          new RpcError(ErrorCodes.UNAUTHORIZED, "unauthorized", 401),
          { ...headers, "www-authenticate": 'Bearer realm="quantum-mcp"' },
        );
      }

      if (path === "/journal") {
        if (!hasAllScopes(caller.scopes, ["journal:read"])) {
          return sendRpcError(
            res,
            null,
            new RpcError(
              ErrorCodes.FORBIDDEN_SCOPE,
              "missing required scope: journal:read",
              403,
              { requiredScopes: ["journal:read"] },
            ),
            headers,
          );
        }
        return sendJson(
          res,
          200,
          { entries: journal ? journal.entries() : [] },
          headers,
        );
      }

      return await handleMcp(req, res, caller, headers);
    } catch (error) {
      console.error("[quantum-mcp-gateway] unhandled error:", error);
      if (!res.headersSent) {
        sendRpcError(
          res,
          null,
          new RpcError(ErrorCodes.INTERNAL_ERROR, "internal error", 500),
        );
      } else {
        res.destroy();
      }
    }
  });

  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;

  let listening = false;
  return {
    server,
    registry,
    registrySource,
    journal,
    rateLimiter,
    serverInfo,
    listen(port = 0, host = "127.0.0.1") {
      return new Promise((resolvePromise, reject) => {
        const onError = (error) => reject(error);
        server.once("error", onError);
        server.listen(port, host, () => {
          server.removeListener("error", onError);
          listening = true;
          resolvePromise(server.address());
        });
      });
    },
    address() {
      return server.address();
    },
    close() {
      if (!listening) return Promise.resolve();
      listening = false;
      return new Promise((resolvePromise, reject) => {
        server.close((error) => (error ? reject(error) : resolvePromise()));
        server.closeAllConnections?.();
      });
    },
  };
}

/**
 * Create the gateway, dynamically importing the sibling `../protocol`
 * package when it exists and falling back to the local minimal registry
 * when it does not. Pass `registry`/`tools` to skip the dynamic import,
 * or `loadProtocol: false` to force the empty local registry.
 */
export async function createGateway(options = {}) {
  if (options.registry || options.tools || options.loadProtocol === false) {
    return createGatewayServer(options);
  }
  const { registry, source, entry, protocolVersion } =
    await loadProtocolRegistry({ protocolDir: options.protocolDir });
  const gateway = createGatewayServer({
    ...options,
    registry,
    registrySource: source,
    registryProtocolVersion: protocolVersion,
  });
  gateway.protocolEntry = entry;
  gateway.registryProtocolVersion = protocolVersion;
  return gateway;
}
