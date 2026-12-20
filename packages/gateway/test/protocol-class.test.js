import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createGateway } from "../src/index.js";

/**
 * Fixture mirroring the real sibling ../protocol package interface:
 * a ToolRegistry class, register(definition, handler), namespaced tool
 * names, get() throwing on a miss, scopes carried in metadata.
 */
function classProtocolFixture() {
  const root = mkdtempSync(join(tmpdir(), "quantum-gateway-class-"));
  const protocolDir = join(root, "protocol");
  mkdirSync(join(protocolDir, "src"), { recursive: true });
  writeFileSync(
    join(protocolDir, "package.json"),
    JSON.stringify({
      name: "fixture-protocol",
      type: "module",
      exports: { ".": "./src/index.js" },
    }),
  );
  writeFileSync(
    join(protocolDir, "src", "index.js"),
    `
      export const PROTOCOL_VERSION = "2.0.0";
      export class ToolRegistry {
        #defs = new Map();
        #handlers = new Map();
        register(definition, handler) {
          if (!definition.name.includes(".")) {
            const error = new Error("name must be namespaced");
            error.code = "INVALID_TOOL_NAME";
            throw error;
          }
          if (!definition.description) throw new Error("description required");
          const def = Object.freeze({
            name: definition.name,
            namespace: definition.name.split(".").slice(0, -1).join("."),
            description: definition.description,
            version: definition.version ?? "1.0.0",
            inputSchema: definition.inputSchema,
            metadata: definition.metadata ?? {},
          });
          this.#defs.set(def.name, def);
          if (handler) this.#handlers.set(def.name, handler);
          return def;
        }
        get(name) {
          const def = this.#defs.get(name);
          if (!def) {
            const error = new Error("Tool not found: " + name);
            error.code = "TOOL_NOT_FOUND";
            throw error;
          }
          return def;
        }
        list() { return [...this.#defs.values()]; }
        async call(name, args, ctx) {
          const handler = this.#handlers.get(name);
          if (!handler) {
            const error = new Error("no handler");
            error.code = "TOOL_HANDLER_MISSING";
            throw error;
          }
          return handler(args, ctx);
        }
      }
    `,
  );
  return protocolDir;
}

test("class-style ../protocol: instantiate, register, scopes, call", async (t) => {
  const gateway = await createGateway({
    protocolDir: classProtocolFixture(),
    rateLimit: false,
    defaultScopes: ["vault:read"],
  });
  assert.equal(gateway.registrySource, "protocol");
  assert.equal(gateway.registryProtocolVersion, "2.0.0");

  gateway.registry.register({
    name: "vault.read_secret",
    // no description: the adapter synthesises one for ../protocol
    inputSchema: { type: "object", properties: {} },
    requiredScopes: ["vault:read"],
    handler: () => "classified",
  });

  const listed = gateway.registry.list();
  assert.equal(listed[0].name, "vault.read_secret");
  assert.equal(listed[0].namespace, "vault");
  assert.deepEqual(listed[0].requiredScopes, ["vault:read"]);
  assert.equal(gateway.registry.get("vault.missing"), undefined);

  const address = await gateway.listen(0, "127.0.0.1");
  t.after(() => gateway.close());
  const base = `http://127.0.0.1:${address.port}`;
  const rpc = async (body) => {
    const response = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, json: await response.json() };
  };

  const ok = await rpc({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "vault.read_secret", arguments: {} },
  });
  assert.equal(ok.json.result.content[0].text, "classified");

  const unknown = await rpc({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: "vault.nope", arguments: {} },
  });
  assert.equal(unknown.json.error.code, -32602);

  const version = await (await fetch(`${base}/version`)).json();
  assert.equal(version.registrySource, "protocol");
  assert.equal(version.registryProtocolVersion, "2.0.0");
});
