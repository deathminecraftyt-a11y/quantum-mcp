// Store persistence guards: an ephemeral store in production must fail
// closed (never silently fall back to /tmp or memory, where revocation
// would hold per instance only), and revocation must survive a redeploy
// (a brand-new app instance on the same backend).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { createApp } from "../src/app.js";
import { createStore, MemoryStore, StoreError } from "../src/store.js";

const UPSTASH = { UPSTASH_REDIS_REST_URL: "https://upstash.example", UPSTASH_REDIS_REST_TOKEN: "test-token" };

test("createStore: Upstash à moitié configuré = erreur, jamais de repli /tmp", () => {
  // Le cas réel Vercel preview: URL posée, token seulement en production.
  assert.throws(() => createStore({}, { VERCEL: "1", VERCEL_ENV: "preview", UPSTASH_REDIS_REST_URL: UPSTASH.UPSTASH_REDIS_REST_URL }), StoreError);
  assert.throws(() => createStore({}, { UPSTASH_REDIS_REST_TOKEN: "x" }), StoreError);
  assert.throws(() => createStore({}, { KV_REST_API_URL: "https://kv.example" }), StoreError);
  assert.throws(() => createStore({}, { KV_REST_API_TOKEN: "x" }), StoreError);
  // Valeur vide = absente: URL + token vide reste à moitié configuré.
  assert.throws(() => createStore({}, { UPSTASH_REDIS_REST_URL: UPSTASH.UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN: "  " }), StoreError);
  // Mode explicite = choix de l'opérateur, variables Upstash ignorées.
  assert.equal(createStore({}, { QUANTUM_MCP_STORE: "memory", UPSTASH_REDIS_REST_URL: UPSTASH.UPSTASH_REDIS_REST_URL }).kind, "memory");
});

test("createStore: Vercel production sans Upstash = refusé (fail-closed)", () => {
  const prod = { VERCEL: "1", VERCEL_ENV: "production", NODE_ENV: "production" };
  assert.throws(() => createStore({}, prod), /Store éphémère refusé/);
  assert.throws(() => createStore({}, { ...prod, QUANTUM_MCP_STORE: "memory" }), StoreError);
  assert.throws(() => createStore({}, { ...prod, QUANTUM_MCP_STORE: "file" }), StoreError);
  assert.throws(() => createStore({}, { ...prod, QUANTUM_MCP_STORE_FILE: "/data/store.json" }), StoreError);
  // Avec Upstash complet: backend persistant, c'est la config prod réelle.
  assert.equal(createStore({}, { ...prod, ...UPSTASH }).kind, "upstash");
  assert.equal(createStore({}, { ...prod, KV_REST_API_URL: "https://kv.example", KV_REST_API_TOKEN: "x" }).kind, "upstash");
  // Échappatoire explicite uniquement.
  assert.equal(createStore({}, { ...prod, QUANTUM_MCP_ALLOW_EPHEMERAL_STORE: "1" }).kind, "file");
  // Preview sans Upstash: /tmp toléré (tokens isolés par iss), mais visible.
  const preview = createStore({}, { VERCEL: "1", VERCEL_ENV: "preview" });
  assert.equal(preview.kind, "file");
  assert.equal(preview.path, "/tmp/quantum-mcp-store.json");
});

test("createStore: memory et /tmp refusés en NODE_ENV=production, Render sans disque persistant refusé", () => {
  assert.throws(() => createStore({}, { NODE_ENV: "production", QUANTUM_MCP_STORE: "memory" }), StoreError);
  assert.equal(createStore({}, { NODE_ENV: "production", QUANTUM_MCP_STORE: "memory", QUANTUM_MCP_ALLOW_EPHEMERAL_STORE: "1" }).kind, "memory");
  assert.throws(() => createStore({}, { NODE_ENV: "production", QUANTUM_MCP_STORE_FILE: "/tmp/store.json" }), StoreError);
  // Mono-hôte avec disque persistant: fichier légitime en production.
  assert.equal(createStore({}, { NODE_ENV: "production", QUANTUM_MCP_STORE_FILE: "/var/lib/quantum/store.json" }).kind, "file");
  // Render: disque par défaut effacé au redéploiement.
  assert.throws(() => createStore({}, { RENDER: "true", NODE_ENV: "production" }), StoreError);
  assert.equal(createStore({}, { RENDER: "true", NODE_ENV: "production", ...UPSTASH }).kind, "upstash");
  assert.equal(createStore({}, { RENDER: "true", NODE_ENV: "production", QUANTUM_MCP_STORE_FILE: "/data/store.json" }).kind, "file");
  // Dev local inchangé.
  assert.equal(createStore({}, { QUANTUM_MCP_STORE: "memory" }).kind, "memory");
  assert.equal(createStore({}, {}).kind, "file");
});

// --- Révocation vs redéploiement, au niveau app -----------------------------
const SECRET = "test-secret-0123456789-0123456789-abcd";
const BRIDGE_SECRET = "test-bridge-0123456789-0123456789-abcd";
const BASE = "https://quantum-mcp.example";
const HEADERS = { host: "quantum-mcp.example", "x-forwarded-proto": "https" };
const REDIRECT = "https://client.example/callback";
const b64url = (b) => Buffer.from(b).toString("base64url");
const decodePayload = (token) => JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString());

function makeApp(extra = {}) {
  return createApp({
    secret: SECRET, bridgeSecret: BRIDGE_SECRET, baseUrl: BASE,
    fetchImpl: async () => { throw new Error("unexpected fetch"); },
    skillsIndex: [], ...extra,
  });
}
const get = (app, path) => app.handle({ method: "GET", url: path, headers: HEADERS });
const postJson = (app, path, data, headers = {}) =>
  app.handle({ method: "POST", url: path, headers: { ...HEADERS, "content-type": "application/json", ...headers }, body: JSON.stringify(data) });
const postForm = (app, path, data) =>
  app.handle({ method: "POST", url: path, headers: { ...HEADERS, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(data).toString() });

async function fullFlow(app) {
  const reg = await postJson(app, "/register", { redirect_uris: [REDIRECT] });
  assert.equal(reg.status, 201, reg.body);
  const clientId = JSON.parse(reg.body).client_id;
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const authorize = await get(app, `/authorize?${new URLSearchParams({
    response_type: "code", client_id: clientId, redirect_uri: REDIRECT,
    code_challenge: challenge, code_challenge_method: "S256", scope: "quantum:hub:read",
  })}`);
  assert.equal(authorize.status, 302, authorize.body);
  const req = decodePayload(new URL(authorize.headers.location).searchParams.get("req"));
  const iat = Math.floor(Date.now() / 1000);
  const assertionBody = b64url(JSON.stringify({
    typ: "bridge_assertion", iss: "quantum-chat", aud: "quantum-mcp", sub: "user-2",
    decision: "allow", scope: "quantum:hub:read", client_id: clientId, redirect_uri: REDIRECT,
    state: req.state, code_challenge: challenge, code_challenge_method: "S256",
    resource: req.resource, callback: req.callback, req_jti: req.jti,
    iat, exp: iat + 120, jti: randomUUID(),
  }));
  const assertion = `${assertionBody}.${b64url(createHmac("sha256", BRIDGE_SECRET).update(assertionBody).digest())}`;
  const callback = await postForm(app, "/bridge/callback", { assertion });
  assert.equal(callback.status, 302, callback.body);
  const code = new URL(callback.headers.location).searchParams.get("code");
  const redeemed = await postForm(app, "/token", {
    grant_type: "authorization_code", code, client_id: clientId, redirect_uri: REDIRECT, code_verifier: verifier,
  });
  assert.equal(redeemed.status, 200, redeemed.body);
  return { clientId, tokens: JSON.parse(redeemed.body) };
}

test("révocation survit à un redéploiement (nouvelle instance, même backend)", async () => {
  const backend = new MemoryStore(); // joue le rôle d'Upstash: état hors processus
  const app1 = makeApp({ store: backend });
  const { clientId, tokens } = await fullFlow(app1);
  const ping = (app) => postJson(app, "/mcp", { jsonrpc: "2.0", id: 1, method: "ping" }, { authorization: `Bearer ${tokens.access_token}` });
  assert.equal((await ping(app1)).status, 200);
  // Redéploiement: nouvelle instance, même backend. Révocation là-bas…
  const app2 = makeApp({ store: backend });
  assert.equal((await postForm(app2, "/revoke", { token: tokens.refresh_token, client_id: clientId })).status, 200);
  // …puis encore un redéploiement: la révocation tient toujours.
  const app3 = makeApp({ store: backend });
  assert.equal((await ping(app3)).status, 401);
  const refreshed = await postForm(app3, "/token", { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: clientId });
  assert.equal(refreshed.status, 400);
});

test("health honnête: backend exposé, 503 si store refusé en production", async () => {
  const okApp = makeApp({ store: new MemoryStore() });
  const ok = await get(okApp, "/healthz");
  assert.equal(ok.status, 200);
  assert.equal(JSON.parse(ok.body).store, "memory");

  const brokenProd = makeApp({ env: { VERCEL: "1", VERCEL_ENV: "production", NODE_ENV: "production" } });
  const health = await get(brokenProd, "/healthz");
  assert.equal(health.status, 503);
  assert.deepEqual(
    (({ ok, store }) => ({ ok, store }))(JSON.parse(health.body)),
    { ok: false, store: null },
  );
  // Et les routes OAuth échouent fermées, pas de repli éphémère silencieux.
  assert.equal((await postJson(brokenProd, "/register", { redirect_uris: [REDIRECT] })).status, 500);
});
