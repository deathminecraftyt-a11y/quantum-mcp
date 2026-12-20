import assert from "node:assert/strict";
import { test } from "node:test";

import { createGatewayServer, ErrorCodes } from "../src/index.js";

const echoTool = {
  name: "echo",
  public: true,
  description: "Echo a message",
  inputSchema: {
    type: "object",
    properties: { message: { type: "string" } },
    required: ["message"],
  },
  handler: ({ message }) => ({ echoed: message }),
};

const secretTool = {
  name: "vault.read",
  description: "Needs a scope",
  inputSchema: { type: "object", properties: {} },
  requiredScopes: ["vault:read"],
  handler: () => "secret-value",
};

const failingTool = {
  name: "boom",
  public: true,
  description: "Always fails",
  handler: () => {
    throw new Error("kaboom");
  },
};

async function start(t, options = {}) {
  const gateway = createGatewayServer({
    tools: [echoTool, secretTool, failingTool],
    rateLimit: false,
    ...options,
  });
  const address = await gateway.listen(0, "127.0.0.1");
  t.after(() => gateway.close());
  return { gateway, base: `http://127.0.0.1:${address.port}` };
}

async function rpc(base, body, headers = {}) {
  const response = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await response.text();
  return { response, json: text ? JSON.parse(text) : null };
}

const call = (method, params, id = 1) => ({ jsonrpc: "2.0", id, method, params });

test("GET /health and /version", async (t) => {
  const { base } = await start(t);

  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200);
  const healthBody = await health.json();
  assert.equal(healthBody.status, "ok");
  assert.equal(healthBody.name, "quantum-mcp-gateway");

  const version = await fetch(`${base}/version`);
  assert.equal(version.status, 200);
  const versionBody = await version.json();
  assert.equal(versionBody.version, "0.1.0");
  assert.ok(versionBody.protocolVersions.includes("2025-06-18"));
});

test("initialize negotiates the protocol version", async (t) => {
  const { base } = await start(t);

  const known = await rpc(base, call("initialize", { protocolVersion: "2024-11-05" }));
  assert.equal(known.response.status, 200);
  assert.equal(known.json.result.protocolVersion, "2024-11-05");
  assert.equal(known.json.result.serverInfo.name, "quantum-mcp-gateway");
  assert.deepEqual(known.json.result.capabilities, { tools: { listChanged: false } });

  const unknown = await rpc(base, call("initialize", { protocolVersion: "1999-01-01" }, "abc"));
  assert.equal(unknown.json.id, "abc");
  assert.equal(unknown.json.result.protocolVersion, "2025-06-18");
});

test("tools/list hides tools the caller has no scope for", async (t) => {
  const { base } = await start(t);
  const { json } = await rpc(base, call("tools/list", {}));
  const names = json.result.tools.map((tool) => tool.name);
  assert.deepEqual(names.sort(), ["boom", "echo"]);
  const echo = json.result.tools.find((tool) => tool.name === "echo");
  assert.equal(echo.inputSchema.required[0], "message");
  assert.equal(echo.handler, undefined);
});

test("tools/list shows scoped tools when the scope is granted", async (t) => {
  const { base } = await start(t, { defaultScopes: ["vault:read"] });
  const { json } = await rpc(base, call("tools/list", {}));
  assert.ok(json.result.tools.some((tool) => tool.name === "vault.read"));
});

test("tools/call returns structured content", async (t) => {
  const { base } = await start(t);
  const { json } = await rpc(
    base,
    call("tools/call", { name: "echo", arguments: { message: "bonjour" } }),
  );
  assert.equal(json.result.isError, false);
  assert.deepEqual(json.result.structuredContent, { echoed: "bonjour" });
  assert.equal(json.result.content[0].type, "text");
});

test("tools/call validates required arguments and types", async (t) => {
  const { base } = await start(t);
  const missing = await rpc(base, call("tools/call", { name: "echo", arguments: {} }));
  assert.equal(missing.json.error.code, ErrorCodes.INVALID_PARAMS);
  assert.match(missing.json.error.message, /missing required argument "message"/);

  const wrongType = await rpc(
    base,
    call("tools/call", { name: "echo", arguments: { message: 42 } }),
  );
  assert.equal(wrongType.json.error.code, ErrorCodes.INVALID_PARAMS);
});

test("tools/call on an unknown tool is invalid params", async (t) => {
  const { base } = await start(t);
  const { json } = await rpc(base, call("tools/call", { name: "nope", arguments: {} }));
  assert.equal(json.error.code, ErrorCodes.INVALID_PARAMS);
  assert.match(json.error.message, /unknown tool: nope/);
});

test("a failing tool is an isError result, not a protocol error", async (t) => {
  const { base } = await start(t);
  const { response, json } = await rpc(
    base,
    call("tools/call", { name: "boom", arguments: {} }),
  );
  assert.equal(response.status, 200);
  assert.equal(json.error, undefined);
  assert.equal(json.result.isError, true);
  assert.ok(!json.result.content[0].text.includes("kaboom"), "détail interne fuité");
  assert.match(json.result.content[0].text, /failed/);
});

test("scope enforcement: denied without, allowed with (incl. wildcard)", async (t) => {
  const denied = await start(t);
  const deniedCall = await rpc(
    denied.base,
    call("tools/call", { name: "vault.read", arguments: {} }),
  );
  assert.equal(deniedCall.response.status, 403);
  assert.equal(deniedCall.json.error.code, ErrorCodes.FORBIDDEN_SCOPE);
  assert.deepEqual(deniedCall.json.error.data.requiredScopes, ["vault:read"]);

  const allowed = await start(t, { defaultScopes: ["vault:*"] });
  const allowedCall = await rpc(
    allowed.base,
    call("tools/call", { name: "vault.read", arguments: {} }),
  );
  assert.equal(allowedCall.json.result.content[0].text, "secret-value");
});

test("bearer tokens: 401 without/with wrong token, scopes from token", async (t) => {
  const { base } = await start(t, {
    tokens: { "s3cret-token": { subject: "alice", scopes: ["vault:read"] } },
  });

  const noToken = await rpc(base, call("tools/list", {}));
  assert.equal(noToken.response.status, 401);
  assert.equal(noToken.json.error.code, ErrorCodes.UNAUTHORIZED);
  assert.match(noToken.response.headers.get("www-authenticate"), /Bearer/);

  const wrong = await rpc(base, call("tools/list", {}), {
    authorization: "Bearer wrong",
  });
  assert.equal(wrong.response.status, 401);

  const ok = await rpc(
    base,
    call("tools/call", { name: "vault.read", arguments: {} }),
    { authorization: "Bearer s3cret-token" },
  );
  assert.equal(ok.response.status, 200);
  assert.equal(ok.json.result.content[0].text, "secret-value");

  // Health stays public for monitoring.
  assert.equal((await fetch(`${base}/health`)).status, 200);
});

test("rate limit returns 429 with Retry-After", async (t) => {
  const { base } = await start(t, { rateLimit: { windowMs: 60_000, max: 2 } });
  assert.equal((await rpc(base, call("ping", {}))).response.status, 200);
  assert.equal((await rpc(base, call("ping", {}))).response.status, 200);
  const third = await rpc(base, call("ping", {}));
  assert.equal(third.response.status, 429);
  assert.equal(third.json.error.code, ErrorCodes.RATE_LIMITED);
  assert.ok(Number(third.response.headers.get("retry-after")) >= 1);
  assert.equal(third.response.headers.get("x-ratelimit-limit"), "2");
  // Health is exempt from the rate limit.
  assert.equal((await fetch(`${base}/health`)).status, 200);
});

test("JSON-RPC protocol errors", async (t) => {
  const { base } = await start(t);

  const parse = await rpc(base, "{not json");
  assert.equal(parse.response.status, 400);
  assert.equal(parse.json.error.code, ErrorCodes.PARSE_ERROR);
  assert.equal(parse.json.id, null);

  const invalid = await rpc(base, { id: 1, method: "ping" });
  assert.equal(invalid.json.error.code, ErrorCodes.INVALID_REQUEST);

  const batch = await rpc(base, [call("ping", {})]);
  assert.equal(batch.json.error.code, ErrorCodes.INVALID_REQUEST);

  const unknownMethod = await rpc(base, call("resources/list", {}));
  assert.equal(unknownMethod.json.error.code, ErrorCodes.METHOD_NOT_FOUND);
});

test("notifications get 202 and no body; other no-id requests are invalid", async (t) => {
  const { base } = await start(t);
  const notification = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
  });
  assert.equal(notification.status, 202);
  assert.equal(await notification.text(), "");

  const noId = await rpc(base, { jsonrpc: "2.0", method: "ping" });
  assert.equal(noId.json.error.code, ErrorCodes.INVALID_REQUEST);
});

test("HTTP surface: 404, 405 on GET /mcp, 415, 413", async (t) => {
  const { base } = await start(t, { maxBodyBytes: 64 });

  assert.equal((await fetch(`${base}/nope`)).status, 404);

  const get = await fetch(`${base}/mcp`);
  assert.equal(get.status, 405);
  assert.equal(get.headers.get("allow"), "POST");

  const wrongType = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "content-type": "text/plain" },
    body: "{}",
  });
  assert.equal(wrongType.status, 415);

  const tooLarge = await rpc(base, call("ping", { padding: "x".repeat(200) }));
  assert.equal(tooLarge.response.status, 413);
});

test("journal records outcomes without arguments or tokens", async (t) => {
  const { gateway, base } = await start(t, {
    tokens: { "s3cret-token": { subject: "alice", scopes: ["journal:read"] } },
  });
  const auth = { authorization: "Bearer s3cret-token" };
  await rpc(
    base,
    call("tools/call", { name: "echo", arguments: { message: "private-value" } }),
    auth,
  );
  await rpc(base, call("tools/call", { name: "nope", arguments: {} }), auth);

  const entries = gateway.journal.entries();
  assert.equal(entries.length, 2);
  assert.equal(entries[0].tool, "echo");
  assert.equal(entries[0].subject, "alice");
  assert.equal(entries[0].outcome, "ok");
  assert.equal(entries[1].outcome, "error");
  const serialized = JSON.stringify(entries);
  assert.ok(!serialized.includes("private-value"));
  assert.ok(!serialized.includes("s3cret-token"));

  const journalResponse = await fetch(`${base}/journal`, { headers: auth });
  assert.equal(journalResponse.status, 200);
  assert.equal((await journalResponse.json()).entries.length, 2);
});

test("GET /journal requires the journal:read scope", async (t) => {
  const { base } = await start(t);
  const response = await fetch(`${base}/journal`);
  assert.equal(response.status, 403);
});

test("tools/list pagination via cursor", async (t) => {
  const tools = Array.from({ length: 5 }, (_, i) => ({
    name: `tool-${i}`,
    public: true,
    handler: () => i,
  }));
  const { base } = await start(t, { tools, pageSize: 2 });

  const first = await rpc(base, call("tools/list", {}));
  assert.equal(first.json.result.tools.length, 2);
  assert.ok(first.json.result.nextCursor);

  const second = await rpc(
    base,
    call("tools/list", { cursor: first.json.result.nextCursor }),
  );
  assert.equal(second.json.result.tools[0].name, "tool-2");

  const bad = await rpc(base, call("tools/list", { cursor: "!!!" }));
  assert.equal(bad.json.error.code, ErrorCodes.INVALID_PARAMS);
});
