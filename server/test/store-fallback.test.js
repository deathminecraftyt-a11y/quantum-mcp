// Resilient store fallback: OAuth must keep working when Upstash is down
// (quota/outage), without weakening authentication. The primary below
// simulates a dead Upstash (transport/quota error on every operation).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { createApp } from "../src/app.js";
import { createStore, MemoryStore, ResilientStore, StoreError } from "../src/store.js";

const SECRET = "test-secret-0123456789-0123456789-abcd";
const BRIDGE_SECRET = "bridge-secret-0123456789-0123456789-ab";
const HEADERS = { host: "quantum-mcp.example", "x-forwarded-proto": "https" };
const REDIRECT = "https://client.example/callback";
const CHAT = "https://quantum-chat-8wlu.onrender.com";

class DeadUpstash {
  kind = "upstash";
  durability = "shared";
  calls = 0;
  #fail() {
    this.calls += 1;
    throw new StoreError("Upstash REST erreur (HTTP 400)", { code: "store_unavailable" });
  }
  async get() { this.#fail(); }
  async getMany() { this.#fail(); }
  async set() { this.#fail(); }
  async setIfAbsent() { this.#fail(); }
  async delete() { this.#fail(); }
  async consume() { this.#fail(); }
  async cas() { this.#fail(); }
  async casGeneration() { this.#fail(); }
  async acquireLock() { this.#fail(); }
  async releaseLock() { this.#fail(); }
  async rotateFamily() { this.#fail(); }
  async incr() { this.#fail(); }
  async health() { this.#fail(); }
}

const b64url = (b) => Buffer.from(b).toString("base64url");
const decodePayload = (token) => JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString());

function makeApp(store) {
  return createApp({
    secret: SECRET,
    bridgeSecret: BRIDGE_SECRET,
    store,
    fetchImpl: async () => { throw new Error("unexpected fetch"); },
    skillsIndex: [],
  });
}
const get = (app, path) => app.handle({ method: "GET", url: path, headers: HEADERS });
const postJson = (app, path, data, headers = {}) =>
  app.handle({ method: "POST", url: path, headers: { ...HEADERS, "content-type": "application/json", ...headers }, body: JSON.stringify(data) });
const postForm = (app, path, data) =>
  app.handle({
    method: "POST",
    url: path,
    headers: { ...HEADERS, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(data).toString(),
  });

async function fullFlow(app) {
  const reg = await postJson(app, "/register", { redirect_uris: [REDIRECT], client_name: "Client Test" });
  assert.equal(reg.status, 201, reg.body);
  const clientId = JSON.parse(reg.body).client_id;
  assert.ok(clientId.startsWith("qmcp_client_"));
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const qs = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "etat-123",
    scope: "quantum:hub:read quantum:yourcut:read quantum:yourcut:write",
  }).toString();
  const auth = await get(app, `/authorize?${qs}`);
  assert.equal(auth.status, 302, auth.body);
  const location = new URL(auth.headers.location);
  assert.equal(`${location.origin}${location.pathname}`, `${CHAT}/api/mcp-bridge/consent`);
  const reqPayload = decodePayload(location.searchParams.get("req"));
  const iat = Math.floor(Date.now() / 1000);
  const body = b64url(JSON.stringify({
    typ: "bridge_assertion",
    iss: "quantum-chat",
    aud: "quantum-mcp",
    sub: "user-2",
    decision: "allow",
    scope: "quantum:hub:read quantum:yourcut:read quantum:yourcut:write",
    client_id: reqPayload.client_id,
    redirect_uri: reqPayload.redirect_uri,
    state: reqPayload.state,
    code_challenge: reqPayload.code_challenge,
    code_challenge_method: "S256",
    resource: reqPayload.resource,
    callback: reqPayload.callback,
    req_jti: reqPayload.jti,
    iat,
    exp: iat + 120,
    jti: randomUUID(),
  }));
  const assertion = `${body}.${b64url(createHmac("sha256", BRIDGE_SECRET).update(body).digest())}`;
  const callback = await postForm(app, "/bridge/callback", { assertion });
  assert.equal(callback.status, 302, callback.body);
  const code = new URL(callback.headers.location).searchParams.get("code");
  assert.ok(code);
  const tokenRes = await postForm(app, "/token", {
    grant_type: "authorization_code",
    code,
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_verifier: verifier,
  });
  assert.equal(tokenRes.status, 200, tokenRes.body);
  return { clientId, code, verifier, tokens: JSON.parse(tokenRes.body) };
}

test("flux OAuth complet + MCP + refresh avec Upstash en panne (fallback mémoire)", async () => {
  const dead = new DeadUpstash();
  const store = new ResilientStore(dead, { breakerMs: 60_000 });
  const app = makeApp(store);
  const { clientId, code, verifier, tokens } = await fullFlow(app);
  assert.ok(tokens.access_token && tokens.refresh_token);
  assert.ok(!tokens.scope.includes("quantum:full"), "jamais quantum:full par le fallback");
  assert.equal(store.fallbackActive, true);
  assert.equal(store.kind, "upstash+memory-fallback");
  assert.equal(store.durability, "degraded");

  // Appel MCP réel avec le jeton émis pendant la panne.
  const init = await postJson(app, "/mcp",
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
    { authorization: `Bearer ${tokens.access_token}` });
  assert.equal(init.status, 200, init.body);
  assert.equal(JSON.parse(init.body).result.serverInfo.name, "quantum-mcp");

  // Rotation refresh OK, puis réutilisation de l'ancien refresh refusée.
  const refreshed = await postForm(app, "/token", {
    grant_type: "refresh_token",
    refresh_token: tokens.refresh_token,
    client_id: clientId,
  });
  assert.equal(refreshed.status, 200, refreshed.body);
  const reuse = await postForm(app, "/token", {
    grant_type: "refresh_token",
    refresh_token: tokens.refresh_token,
    client_id: clientId,
  });
  assert.notEqual(reuse.status, 200, "la réutilisation du refresh doit être refusée");

  // Rejeu du code d'autorisation: refusé (usage unique tenu en mémoire).
  const replay = await postForm(app, "/token", {
    grant_type: "authorization_code",
    code,
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_verifier: verifier,
  });
  assert.notEqual(replay.status, 200, "le rejeu de code doit être refusé");

  // Le disjoncteur évite de retenter Upstash à chaque opération.
  assert.ok(dead.calls <= 3, `disjoncteur: ${dead.calls} appels primaire seulement`);
});

test("valeur corrompue du primaire: fail-closed, aucun fallback", async () => {
  const corrupt = new DeadUpstash();
  corrupt.get = async () => { throw new StoreError("Upstash: valeur illisible"); };
  const store = new ResilientStore(corrupt, { breakerMs: 60_000 });
  await assert.rejects(() => store.get("k"), /valeur illisible/);
  assert.equal(store.fallbackActive, false);
});

test("disjoncteur: après expiration, le primaire guéri reprend la main", async () => {
  let at = 1_000_000;
  const primary = new MemoryStore(() => at);
  primary.kind = "upstash";
  primary.durability = "shared";
  const realGet = primary.get.bind(primary);
  let down = true;
  primary.get = async (key) => {
    if (down) throw new StoreError("Upstash REST injoignable", { code: "store_unavailable" });
    return realGet(key);
  };
  const store = new ResilientStore(primary, { breakerMs: 60_000, now: () => at });
  await store.set("a", { v: 1 }, 3600); // set passe par le primaire (pas en panne sur set)
  assert.equal(await store.get("a"), null, "lecture servie par le fallback vide pendant la panne");
  assert.equal(store.fallbackActive, true);
  down = false;
  at += 61_000;
  assert.deepEqual(await store.get("a"), { v: 1 }, "primaire guéri: relecture partagée");
  assert.equal(store.fallbackActive, false);
  assert.equal(store.kind, "upstash");
});

test("createStore: fallback activé par défaut, coupé par QUANTUM_MCP_STORE_FALLBACK=0", () => {
  const env = {
    UPSTASH_REDIS_REST_URL: "https://example.upstash.io",
    UPSTASH_REDIS_REST_TOKEN: "token-test",
    VERCEL_ENV: "production",
  };
  const resilient = createStore({ env });
  assert.ok(resilient instanceof ResilientStore);
  const strict = createStore({ env: { ...env, QUANTUM_MCP_STORE_FALLBACK: "0" } });
  assert.equal(strict.kind, "upstash");
  assert.ok(!(strict instanceof ResilientStore));
});
