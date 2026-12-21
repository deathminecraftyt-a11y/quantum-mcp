// Bug MCP 1+8 (2026-12-21) : chat.models_list « échec source amont » x3 et
// incohérence modèles conversations vs catalogue.
// Cause racine prouvée en live : GET https://quantum-chat-8wlu.onrender.com
// /api/models sans auth -> 401 {"message":"No auth token"} (/health et
// /api/config -> 200 : ni panne Render ni mauvais chemin), et le serveur MCP
// n'injecte aucun fetcher authentifié. L'erreur AUTH_REQUIRED (expose=true,
// safe absent) était en plus masquée par app.js en message générique.
// Correctif : repli catalogue statique honnête + champs explicites
// model/upstream_model/model_kind, aucune correspondance inventée.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runTool, QUANTUM_MODELS } from "../src/tools.js";
import { describeUpstreamModel, QUANTUM_MODEL_IDS } from "../../packages/service-tools/src/chat-models.js";

const CHAT = "https://quantum-chat-8wlu.onrender.com";
const reply = (status, data, url) => ({
  ok: status >= 200 && status < 300, status, url,
  headers: { get: () => null },
  json: async () => data,
  text: async () => JSON.stringify(data),
  arrayBuffer: async () => Buffer.from(JSON.stringify(data)),
});
const ctxWith = (fetchImpl) => ({
  fetchImpl, skillsIndex: [], chatBase: CHAT, now: () => Date.now(),
  subject: "user-123", scopes: ["quantum:chat:read"],
  bridgeSecret: "test-bridge-secret-at-least-32-chars-long",
});

test("describeUpstreamModel: maison, fournisseur, inconnu — aucun alias inventé", () => {
  assert.deepEqual(describeUpstreamModel("zenith-4.2"),
    { model: "zenith-4.2", upstream_model: "zenith-4.2", model_kind: "quantum_catalogue" });
  assert.deepEqual(describeUpstreamModel("meta/muse-ember-1.1:free"),
    { model: null, upstream_model: "meta/muse-ember-1.1:free", model_kind: "upstream_provider" });
  assert.deepEqual(describeUpstreamModel("openrouter/free"),
    { model: null, upstream_model: "openrouter/free", model_kind: "upstream_provider" });
  assert.deepEqual(describeUpstreamModel(null),
    { model: null, upstream_model: null, model_kind: "unknown" });
  assert.deepEqual(describeUpstreamModel(42),
    { model: null, upstream_model: null, model_kind: "unknown" });
  assert.deepEqual([...QUANTUM_MODEL_IDS], QUANTUM_MODELS.map((m) => m.id));
});

test("chat.models_list: 401 amont -> repli catalogue statique honnête, pas d'erreur", async () => {
  const ctx = ctxWith(async (url) => reply(401, { message: "No auth token" }, String(url)));
  const r = await runTool("chat.models_list", {}, ctx);
  assert.equal(r.source, "static_catalogue_fallback");
  assert.equal(r.upstream_available, false);
  assert.deepEqual(r.upstream_error, { code: "AUTH_REQUIRED", http_status: 401 });
  assert.equal(r.bridge_error.code, "CHAT_BRIDGE_REJECTED");
  assert.equal(r.total, 5);
  assert.deepEqual(r.models.map((m) => m.model), ["nano", "zenith-4.2", "k3-pro", "ultra", "astra"]);
  assert.equal(r.models.find((m) => m.default).model, "zenith-4.2");
  assert.match(r.note, /pas la liste amont/);
});

test("chat.models_list: amont injoignable ou vide -> même repli signalé", async () => {
  const down = ctxWith(async () => { throw new Error("ECONNRESET"); });
  const r1 = await runTool("chat.models_list", {}, down);
  assert.equal(r1.source, "static_catalogue_fallback");
  assert.equal(r1.upstream_available, false);
  assert.equal(r1.total, 5);

  const empty = ctxWith(async (url) => reply(200, { openrouter: [] }, String(url)));
  const r2 = await runTool("chat.models_list", {}, empty);
  assert.equal(r2.source, "static_catalogue_fallback");
  assert.equal(r2.upstream_error.code, "UPSTREAM_EMPTY");
});

test("chat.models_list: réponse live pont annotée, fournisseur != catalogue", async () => {
  const ctx = ctxWith(async (url) =>
    reply(200, { openrouter: ["meta/muse-ember-1.1:free", "openrouter/free"], quantum: ["zenith-4.2"] }, String(url)));
  const r = await runTool("chat.models_list", {}, ctx);
  assert.equal(r.source, "quantum_chat_bridge");
  assert.equal(r.upstream_available, true);
  assert.equal(r.total, 3);
  const provider = r.models.find((m) => m.model === "openrouter/free");
  assert.equal(provider.quantum_model, null);
  assert.equal(provider.model_kind, "upstream_provider");
  const house = r.models.find((m) => m.model === "zenith-4.2");
  assert.equal(house.quantum_model, "zenith-4.2");
  assert.equal(house.model_kind, "quantum_catalogue");
});

test("conversations: modèle fournisseur explicite, jamais confondu au catalogue", async () => {
  const ctx = ctxWith(async (url) => reply(200, {
    conversations: [
      { conversationId: "c1", title: "A", model: "meta/muse-ember-1.1:free" },
      { conversationId: "c2", title: "B", model: "openrouter/free" },
      { conversationId: "c3", title: "C", model: "zenith-4.2" },
      { conversationId: "c4", title: "D" },
    ],
  }, String(url)));
  const list = await runTool("chat.conversations_list", {}, ctx);
  assert.deepEqual(
    list.conversations.map((c) => [c.model, c.upstream_model, c.model_kind]),
    [
      [null, "meta/muse-ember-1.1:free", "upstream_provider"],
      [null, "openrouter/free", "upstream_provider"],
      ["zenith-4.2", "zenith-4.2", "quantum_catalogue"],
      [null, null, "unknown"],
    ],
  );
});
