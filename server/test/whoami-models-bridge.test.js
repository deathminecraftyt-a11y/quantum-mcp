// Rapport Claude 2026-12-21 : ecosystem.whoami + chat.models_list via
// pont Chat (account.whoami / models.list), replis honnêtes sans
// identité ni liste live inventées.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runTool, toolByName, hasScope } from "../src/tools.js";

const CHAT = "https://quantum-chat-8wlu.onrender.com";
const reply = (status, data) => ({
  ok: status >= 200 && status < 300, status,
  headers: { get: () => null },
  json: async () => data,
  text: async () => JSON.stringify(data),
  arrayBuffer: async () => Buffer.from(JSON.stringify(data)),
});
const ctxWith = (fetchImpl, extra = {}) => ({
  fetchImpl, skillsIndex: [], chatBase: CHAT, now: () => Date.now(),
  subject: "user-123", clientId: "client-abc",
  scopes: ["quantum:ecosystem:read", "quantum:chat:read"],
  bridgeSecret: "test-bridge-secret-at-least-32-chars-long",
  ...extra,
});
// Fetch pont : répond selon l'action du corps signé, enregistre les actions.
const bridgeFetch = (byAction, actions = []) => async (url, init = {}) => {
  if (String(url).endsWith("/api/mcp-bridge/action")) {
    const body = JSON.parse(init.body);
    actions.push(body.action);
    const handler = byAction[body.action];
    if (!handler) return reply(404, { error: "not found" });
    return handler(body);
  }
  return reply(401, { message: "No auth token" });
};

test("ecosystem.whoami: outil lecture scope ecosystem, identité pont assainie", async () => {
  const tool = toolByName("ecosystem.whoami");
  assert.equal(tool.scope, "quantum:ecosystem:read");
  assert.equal(tool.annotations.readOnlyHint, true);
  assert.ok(hasScope(["quantum:full"], tool.scope));
  const actions = [];
  const ctx = ctxWith(bridgeFetch({
    "account.whoami": () => reply(200, {
      account: {
        id: "user-123", name: "Nlox Official", username: "nlox",
        email: "nlox@example.org", role: "USER", roles: ["USER"],
        created_at: "2026-01-01T00:00:00Z",
        // Champs sensibles/arbitraires : ne doivent jamais passer.
        password_hash: "x", refresh_token: "y", api_key: "z", session: { cookie: "c" },
      },
    }),
  }, actions), {
    wikiOperatorAllowed: true,
    wikiWrite: { wikiLink: { status: async () => ({
      configured: true, disabled: false, linked: true, generation: 3,
      account_id: "wiki-acc", dedicated_email: "dedie@example.org",
    }) } },
    searchDevice: { deviceStatus: async () => ({
      device_linked: true, devices: [{ device_id: "d1", name: "Tel" }], session: { state: "running" },
    }) },
  });
  const r = await runTool("ecosystem.whoami", {}, ctx);
  assert.deepEqual(actions, ["account.whoami"]);
  assert.equal(r.authenticated, true);
  assert.equal(r.subject, "user-123");
  assert.equal(r.client_id, "client-abc");
  assert.deepEqual(r.scopes_granted, ["quantum:ecosystem:read", "quantum:chat:read"]);
  assert.ok(r.scopes_effective.includes("quantum:chat:read"));
  assert.equal(r.identity_source, "quantum_chat_bridge");
  assert.equal(r.account.name, "Nlox Official");
  assert.equal(r.account.email, "nlox@example.org");
  const raw = JSON.stringify(r);
  for (const leak of ["password_hash", "refresh_token", "api_key", "cookie", "dedie@example.org", "wiki-acc", "d1"])
    assert.ok(!raw.includes(leak), `fuite: ${leak}`);
  assert.deepEqual(r.bridge, { attempted: true, ok: true, action: "account.whoami", error_code: null });
  assert.deepEqual(r.linked_services.quantum_chat, { scope_granted: true, identity_verified: true });
  assert.equal(r.linked_services.wiki_ai.linked, true);
  assert.equal(r.linked_services.wiki_ai.generation, 3);
  assert.equal(r.linked_services.wiki_ai.link_scope, "server_dedicated_account");
  assert.deepEqual(r.linked_services.quantum_search,
    { linked: true, device_linked: true, devices_count: 1, status_known: true });
});

test("ecosystem.whoami: sans scope chat, aucun appel pont, identité jeton seul", async () => {
  let calls = 0;
  const ctx = ctxWith(async () => { calls += 1; return reply(200, {}); },
    { scopes: ["quantum:ecosystem:read"] });
  const r = await runTool("ecosystem.whoami", {}, ctx);
  assert.equal(calls, 0);
  assert.equal(r.identity_source, "mcp_token_only");
  assert.equal(r.account, null);
  assert.equal(r.bridge.attempted, false);
  assert.equal(r.linked_services.quantum_chat.scope_granted, false);
  assert.match(r.note, /aucun nom ni e-mail/);
  // Wiki/Search non branchés : inconnu honnête, pas un faux « non lié ».
  assert.equal(r.linked_services.wiki_ai.linked, null);
  assert.equal(r.linked_services.wiki_ai.status_known, false);
  assert.equal(r.linked_services.quantum_search.linked, null);
});

test("ecosystem.whoami: pont non déployé -> repli honnête, scopes write/full impliquent chat", async () => {
  const actions = [];
  const ctx = ctxWith(bridgeFetch({}, actions),
    { scopes: ["quantum:ecosystem:read", "quantum:chat:write"] });
  const r = await runTool("ecosystem.whoami", {}, ctx);
  assert.deepEqual(actions, ["account.whoami"]);
  assert.equal(r.identity_source, "mcp_token_only");
  assert.equal(r.account, null);
  assert.equal(r.bridge.error_code, "CHAT_BRIDGE_NOT_DEPLOYED");
  assert.match(r.note, /aucun nom ni e-mail inventé/);
  assert.ok(r.scopes_effective.includes("quantum:chat:read"));
});

test("chat.models_list: pont models.list prioritaire, source quantum_chat_bridge", async () => {
  const actions = [];
  const ctx = ctxWith(bridgeFetch({
    "models.list": () => reply(200, { models: [
      { id: "zenith-4.2", name: "Zénith 4.2", default: true },
      "openrouter/free",
      { id: "meta/muse-ember-1.1:free", endpoint: "openrouter", secret: "ne-doit-pas-passer" },
      { id: "id avec espaces" }, 42, null,
    ] }),
  }, actions));
  const r = await runTool("chat.models_list", {}, ctx);
  assert.deepEqual(actions, ["models.list"]);
  assert.equal(r.source, "quantum_chat_bridge");
  assert.equal(r.upstream_available, true);
  assert.equal(r.total, 3);
  assert.equal(r.models[0].quantum_model, "zenith-4.2");
  assert.equal(r.models[0].default, true);
  assert.equal(r.models[1].quantum_model, null);
  assert.equal(r.models[1].model_kind, "upstream_provider");
  assert.ok(!JSON.stringify(r).includes("ne-doit-pas-passer"));
});

test("chat.models_list: pont en échec -> repli catalogue + bridge_error explicite", async () => {
  const ctx = ctxWith(bridgeFetch({})); // pont 404, /api/models 401
  const r = await runTool("chat.models_list", {}, ctx);
  assert.equal(r.source, "static_catalogue_fallback");
  assert.equal(r.upstream_available, false);
  assert.deepEqual(r.bridge_error, { code: "CHAT_BRIDGE_NOT_DEPLOYED", http_status: null });
  assert.deepEqual(r.upstream_error, { code: "AUTH_REQUIRED", http_status: 401 });
  assert.equal(r.total, 5);
  assert.match(r.note, /models\.list en échec/);
});

test("chat.models_list: sans sujet/scope chat, pas d'appel pont", async () => {
  let bridgeCalls = 0;
  const fetchImpl = async (url) => {
    if (String(url).includes("mcp-bridge")) bridgeCalls += 1;
    return reply(401, { message: "No auth token" });
  };
  const r = await runTool("chat.models_list", {},
    ctxWith(fetchImpl, { subject: null, scopes: ["quantum:chat:read"] }));
  assert.equal(bridgeCalls, 0);
  assert.equal(r.source, "static_catalogue_fallback");
  assert.ok(!("bridge_error" in r));
});
