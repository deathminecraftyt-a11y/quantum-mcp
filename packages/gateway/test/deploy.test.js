import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { parseGatewayEnv } from "../src/config.js";

const MAIN = fileURLToPath(new URL("../src/main.js", import.meta.url));
const TEST_TOKEN = "test-operator-token-0123456789";

test("config: local dev defaults stay on loopback, anonymous allowed", () => {
  const config = parseGatewayEnv({});
  assert.equal(config.host, "127.0.0.1");
  assert.equal(config.port, 8787);
  assert.equal(config.token, null);
  assert.equal(config.production, false);
});

test("config: Render binds 0.0.0.0 and uses the injected PORT", () => {
  const config = parseGatewayEnv({
    RENDER: "true",
    PORT: "10000",
    QUANTUM_GATEWAY_TOKEN: TEST_TOKEN,
    QUANTUM_GATEWAY_SCOPES: "journal:read, quantum:hub:read ,",
  });
  assert.equal(config.host, "0.0.0.0");
  assert.equal(config.port, 10000);
  assert.equal(config.production, true);
  assert.deepEqual(config.scopes, ["journal:read", "quantum:hub:read"]);
});

test("config: production without a token fails closed", () => {
  assert.throws(() => parseGatewayEnv({ NODE_ENV: "production" }), /required in production/);
  assert.throws(() => parseGatewayEnv({ RENDER: "true" }), /required in production/);
  assert.throws(
    () => parseGatewayEnv({ NODE_ENV: "production", QUANTUM_GATEWAY_TOKEN: "   " }),
    /required in production/,
  );
});

test("config: short production token rejected, error never echoes it", () => {
  assert.throws(
    () => parseGatewayEnv({ NODE_ENV: "production", QUANTUM_GATEWAY_TOKEN: "abc123" }),
    (error) => /too short/.test(error.message) && !error.message.includes("abc123"),
  );
});

test("config: invalid PORT / rate rejected without echoing values", () => {
  assert.throws(() => parseGatewayEnv({ PORT: "not-a-port" }), /invalid PORT/);
  assert.throws(() => parseGatewayEnv({ PORT: "70000" }), /invalid PORT/);
  assert.throws(
    () => parseGatewayEnv({ QUANTUM_GATEWAY_RATE_MAX: "0" }),
    /invalid QUANTUM_GATEWAY_RATE_MAX/,
  );
});

function runMain(env) {
  const child = spawn(process.execPath, [MAIN], {
    env: { PATH: process.env.PATH, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stderr += chunk));
  return { child, output: () => ({ stdout, stderr }) };
}

async function waitForListening(run, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const match = /listening on http:\/\/[^:]+:(\d+)/.exec(run.output().stdout);
    if (match) return Number(match[1]);
    if (run.child.exitCode != null) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`gateway did not start: ${JSON.stringify(run.output())}`);
}

test("deploy smoke: production process refuses to start without a token", async () => {
  const run = runMain({ NODE_ENV: "production", PORT: "0" });
  const exitCode = await new Promise((resolve) => run.child.once("exit", resolve));
  assert.equal(exitCode, 2);
  assert.match(run.output().stderr, /required in production/);
});

test("deploy smoke: Render-like env serves /health and guards /mcp", async (t) => {
  const run = runMain({
    RENDER: "true",
    NODE_ENV: "production",
    PORT: "0",
    HOST: "127.0.0.1", // explicit in test; blueprint sets 0.0.0.0
    QUANTUM_GATEWAY_TOKEN: TEST_TOKEN,
    QUANTUM_GATEWAY_SCOPES: "journal:read",
  });
  t.after(() => run.child.kill("SIGTERM"));
  const port = await waitForListening(run);
  const base = `http://127.0.0.1:${port}`;

  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).status, "ok");

  const rpc = (headers = {}) =>
    fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18" },
      }),
    });

  assert.equal((await rpc()).status, 401, "anonymous /mcp must be refused");
  assert.equal(
    (await rpc({ authorization: "Bearer wrong-token-value-000" })).status,
    401,
    "wrong token must be refused",
  );
  const ok = await rpc({ authorization: `Bearer ${TEST_TOKEN}` });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.result.protocolVersion, "2025-06-18");
  assert.equal(body.result.serverInfo.name, "quantum-mcp-gateway");

  const tools = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${TEST_TOKEN}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
  });
  assert.equal(tools.status, 200);
  const listed = (await tools.json()).result.tools;
  assert.ok(
    listed.some((tool) => tool.name === "gateway.status"),
    "gateway.status must be listed so a fresh deploy is provable end to end",
  );

  const statusCall = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${TEST_TOKEN}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "gateway.status", arguments: {} },
    }),
  });
  assert.equal(statusCall.status, 200);
  const statusBody = await statusCall.json();
  assert.equal(statusBody.result.isError, false);
  assert.equal(statusBody.result.structuredContent.status, "ok");
  assert.equal(statusBody.result.structuredContent.name, "quantum-mcp-gateway");
});
