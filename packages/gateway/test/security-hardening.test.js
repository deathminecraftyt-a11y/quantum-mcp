// Durcissement QA sécurité 2026-12-20 : fail-closed, Origin, erreurs génériques.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createGatewayServer } from "../src/index.js";

async function withGateway(options, fn) {
  const gw = createGatewayServer({ rateLimit: false, ...options });
  const addr = await gw.listen(0, "127.0.0.1");
  try { return await fn(`http://127.0.0.1:${addr.port}`); }
  finally { await gw.close(); }
}
const rpc = (base, body, headers = {}) => fetch(`${base}/mcp`, {
  method: "POST", headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
});
const call = (name) => ({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: {} } });

test("outil sans requiredScopes ni public:true : refusé et masqué (fail-closed)", async () => {
  await withGateway({ tools: [{ name: "x.danger", handler: () => "secret" }] }, async (base) => {
    const res = await rpc(base, call("x.danger"));
    assert.equal(res.status, 403);
    const list = await (await rpc(base, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })).json();
    assert.deepEqual(list.result.tools, []);
  });
});

test("outil public:true explicite : appelable en anonyme", async () => {
  await withGateway({ tools: [{ name: "x.ok", public: true, handler: () => "ok" }] }, async (base) => {
    const body = await (await rpc(base, call("x.ok"))).json();
    assert.equal(body.result.content[0].text, "ok");
  });
});

test("Origin étrangère refusée 403, loopback et absente acceptées", async () => {
  await withGateway({ tools: [] }, async (base) => {
    const ping = { jsonrpc: "2.0", id: 1, method: "ping", params: {} };
    assert.equal((await rpc(base, ping, { origin: "https://evil.example" })).status, 403);
    assert.equal((await rpc(base, ping, { origin: "null" })).status, 403);
    assert.equal((await rpc(base, ping, { origin: "http://localhost:3000" })).status, 200);
    assert.equal((await rpc(base, ping)).status, 200);
  });
});

test("erreur d'outil : détail interne jamais fuité, expose:true affiché", async () => {
  await withGateway({
    tools: [
      { name: "x.boom", public: true, handler: () => { throw new Error("postgres://u:p@db-interne/prod"); } },
      { name: "x.safe", public: true, handler: () => { const e = new Error("source indisponible"); e.expose = true; throw e; } },
    ],
  }, async (base) => {
    const boom = await (await rpc(base, call("x.boom"))).text();
    assert.ok(!boom.includes("db-interne"));
    const safe = await (await rpc(base, call("x.safe"))).json();
    assert.match(safe.result.content[0].text, /source indisponible/);
  });
});
