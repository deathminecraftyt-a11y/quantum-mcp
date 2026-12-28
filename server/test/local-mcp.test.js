// Mode local stdio : preuves sans Upstash, sans réseau obligatoire.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, statSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalMcp, parseLocalScopes, LOCAL_DEFAULT_SCOPES } from "../src/local-mcp.js";

const freshDir = () => mkdtempSync(join(tmpdir(), "quantum-mcp-local-"));
const call = (local, id, method, params) =>
  local.handleMessage({ jsonrpc: "2.0", id, method, params });

test("local: initialize + tools/list sans Upstash ni secret fourni", async () => {
  const dataDir = freshDir();
  const local = createLocalMcp({ dataDir, env: { UPSTASH_REDIS_REST_URL: "https://example.invalid", UPSTASH_REDIS_REST_TOKEN: "x" } });
  assert.equal(local.storeKind, "file");
  const init = await call(local, 1, "initialize", { protocolVersion: "2025-06-18" });
  assert.equal(init.result.serverInfo.name, "quantum-mcp-local");
  const list = await call(local, 2, "tools/list");
  assert.ok(list.result.tools.length > 100, `outils: ${list.result.tools.length}`);
  const names = list.result.tools.map((t) => t.name);
  assert.ok(names.includes("hub.skills_list"));
  assert.ok(names.some((n) => n.startsWith("yourcut.")));
  assert.ok(names.some((n) => n.startsWith("search.")));
  // Secrets générés sur l'appareil, jamais exposés, fichier 0600.
  const secretsPath = join(dataDir, "secrets.json");
  assert.ok(existsSync(secretsPath));
  assert.equal(statSync(secretsPath).mode & 0o777, 0o600);
});

test("local: appels réels hub + search.capabilities", async () => {
  const local = createLocalMcp({ dataDir: freshDir(), env: {} });
  const hub = await call(local, 1, "tools/call", { name: "hub.skills_list", arguments: { limit: 1 } });
  assert.equal(hub.result.isError, false);
  assert.ok(hub.result.structuredContent.total > 100);
  const search = await call(local, 2, "tools/call", { name: "search.capabilities", arguments: {} });
  assert.equal(search.result.isError, false);
});

test("local: scopes restreints refusent l'écriture, défaut documenté", async () => {
  assert.deepEqual(parseLocalScopes({}), LOCAL_DEFAULT_SCOPES);
  assert.throws(() => parseLocalScopes({ QUANTUM_MCP_LOCAL_SCOPES: "quantum:inconnu" }), /inconnu/);
  const local = createLocalMcp({
    dataDir: freshDir(),
    env: { QUANTUM_MCP_LOCAL_SCOPES: "quantum:hub:read" },
  });
  const list = await call(local, 1, "tools/list");
  assert.ok(list.result.tools.every((t) => t.name.startsWith("hub.")));
  const denied = await call(local, 2, "tools/call", { name: "wiki.status", arguments: {} });
  assert.equal(denied.error.code, -32003);
});

test("local: notification jamais exécutée, méthode inconnue typée", async () => {
  const local = createLocalMcp({ dataDir: freshDir(), env: {} });
  assert.equal(await local.handleMessage({ jsonrpc: "2.0", method: "tools/call", params: { name: "hub.skills_list" } }), null);
  const unknown = await call(local, 9, "nope/nope");
  assert.equal(unknown.error.code, -32601);
});
