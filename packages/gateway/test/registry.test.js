import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  createGateway,
  hasAllScopes,
  loadProtocolRegistry,
  ToolRegistry,
} from "../src/index.js";

test("local registry: register, list, get, call, duplicates", async () => {
  const registry = new ToolRegistry();
  registry.register({
    name: "add",
    description: "Add two numbers",
    inputSchema: { type: "object" },
    requiredScopes: ["math:use"],
    handler: ({ a, b }) => a + b,
  });

  assert.equal(registry.size, 1);
  assert.deepEqual(registry.list(), [
    {
      name: "add",
      description: "Add two numbers",
      inputSchema: { type: "object" },
      requiredScopes: ["math:use"],
    },
  ]);
  assert.equal(registry.get("add").name, "add");
  assert.equal(registry.get("missing"), undefined);
  assert.equal(await registry.call("add", { a: 2, b: 3 }), 5);
  await assert.rejects(() => registry.call("missing"), /unknown tool/);
  assert.throws(
    () => registry.register({ name: "add", handler: () => 0 }),
    /already registered/,
  );
  assert.throws(() => registry.register({ name: "bad name!", handler: () => 0 }));
  assert.throws(() => registry.register({ name: "no-handler" }));
});

test("scope matching: exact, prefix wildcard, global wildcard", () => {
  assert.equal(hasAllScopes(["a:b"], ["a:b"]), true);
  assert.equal(hasAllScopes(["a:b"], ["a:c"]), false);
  assert.equal(hasAllScopes(["a:*"], ["a:b", "a:c"]), true);
  assert.equal(hasAllScopes(["*"], ["anything:at-all"]), true);
  assert.equal(hasAllScopes([], []), true);
  assert.equal(hasAllScopes([], ["a:b"]), false);
  // Quantum implication: write -> read of same service; full -> all quantum.
  assert.equal(hasAllScopes(["quantum:hub:write"], ["quantum:hub:read"]), true);
  assert.equal(hasAllScopes(["quantum:hub:write"], ["quantum:wiki:read"]), false);
  assert.equal(hasAllScopes(["quantum:hub:read"], ["quantum:hub:write"]), false);
  assert.equal(hasAllScopes(["quantum:full"], ["quantum:chat:write", "quantum:wiki:read"]), true);
  assert.equal(hasAllScopes(["quantum:full"], ["journal:read"]), false);
});

function fixtureProtocol(files) {
  const root = mkdtempSync(join(tmpdir(), "quantum-gateway-test-"));
  const protocolDir = join(root, "protocol");
  mkdirSync(protocolDir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    const path = join(protocolDir, name);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, content);
  }
  return protocolDir;
}

test("protocol loader: missing ../protocol falls back to local registry", async () => {
  const missing = join(tmpdir(), "quantum-gateway-definitely-missing-protocol");
  const { registry, source, entry } = await loadProtocolRegistry({
    protocolDir: missing,
  });
  assert.equal(source, "local");
  assert.equal(entry, null);
  assert.ok(registry instanceof ToolRegistry);
  registry.register({ name: "local-tool", handler: () => "ok" });
  assert.equal(await registry.call("local-tool"), "ok");
});

test("protocol loader: imports ../protocol by relative path when it exists", async () => {
  const protocolDir = fixtureProtocol({
    "index.js": `
      export function createRegistry() {
        const tools = new Map();
        return {
          register(tool) { tools.set(tool.name, tool); return this; },
          list() { return [...tools.values()]; },
          get(name) { return tools.get(name); },
          async call(name, args, ctx) {
            const tool = tools.get(name);
            if (!tool) throw new Error("unknown tool: " + name);
            return tool.handler(args, ctx);
          },
        };
      }
    `,
  });
  // Seed the foreign registry through a wrapper module that registers a tool.
  const seededDir = fixtureProtocol({
    "package.json": JSON.stringify({
      name: "fixture-protocol",
      type: "module",
      exports: { ".": "./src/entry.js" },
    }),
    "src/entry.js": `
      import { createRegistry } from "./registry.js";
      const registry = createRegistry();
      registry.register({
        name: "from-protocol",
        public: true,
        description: "Seeded by the protocol package",
        handler: () => "protocol-result",
      });
      export { registry };
    `,
    "src/registry.js": `
      export function createRegistry() {
        const tools = new Map();
        return {
          register(tool) { tools.set(tool.name, tool); return this; },
          list() { return [...tools.values()]; },
          get(name) { return tools.get(name); },
          async call(name, args, ctx) { return tools.get(name).handler(args, ctx); },
        };
      }
    `,
  });
  void protocolDir;

  const gateway = await createGateway({ protocolDir: seededDir, rateLimit: false });
  assert.equal(gateway.registrySource, "protocol");
  assert.ok(gateway.protocolEntry.endsWith(join("src", "entry.js")));
  assert.deepEqual(
    gateway.registry.list().map((tool) => tool.name),
    ["from-protocol"],
  );

  const address = await gateway.listen(0, "127.0.0.1");
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "from-protocol", arguments: {} },
      }),
    });
    const json = await response.json();
    assert.equal(json.result.content[0].text, "protocol-result");
  } finally {
    await gateway.close();
  }
});

test("protocol loader: a tools array export is adapted", async () => {
  const protocolDir = fixtureProtocol({
    "index.js": `
      export const tools = [
        { name: "listed", description: "from array", handler: () => 42 },
      ];
    `,
  });
  const { registry, source } = await loadProtocolRegistry({ protocolDir });
  assert.equal(source, "protocol");
  assert.equal(await registry.call("listed"), 42);
  assert.equal(registry.get("listed").description, "from array");
});

test("protocol loader: existing but broken protocol is a hard error", async () => {
  const noRegistry = fixtureProtocol({
    "index.js": `export const somethingElse = true;`,
  });
  await assert.rejects(
    () => loadProtocolRegistry({ protocolDir: noRegistry }),
    /exposes no registry/,
  );

  const noEntry = fixtureProtocol({ "README.md": "nothing here" });
  await assert.rejects(
    () => loadProtocolRegistry({ protocolDir: noEntry }),
    /no entry point/,
  );
});
