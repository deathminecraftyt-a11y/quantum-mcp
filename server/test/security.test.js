// Security regression tests for the hardened OAuth/MCP server:
// persistent revocation (file + Upstash REST), single-use codes, refresh
// rotation with reuse detection and absolute session cap, bounded expiring
// DCR, strict resource/aud/scopes, rate limits, frame/CORS/Origin headers,
// and tool-argument schema validation.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.js";
import { sign } from "../src/tokens.js";

const SECRET = "test-secret-0123456789-0123456789-abcd";
const BRIDGE_SECRET = "bridge-secret-0123456789-0123456789-ef";
const BASE = "https://quantum-mcp.example";
const CHAT = "https://quantum-chat-8wlu.onrender.com";
const HEADERS = { host: "quantum-mcp.example", "x-forwarded-proto": "https" };
const REDIRECT = "https://client.example/callback";
const ALL_SCOPES = "quantum:hub:read quantum:releases:read quantum:chat:read";
const CATALOG_SCOPES =
  "quantum:hub:read quantum:releases:read quantum:chat:read quantum:wiki:read quantum:search:read quantum:ecosystem:read " +
  "quantum:hub:write quantum:releases:write quantum:chat:write quantum:wiki:write quantum:search:write " +
  "quantum:yourcut:read quantum:yourcut:write quantum:control:read quantum:control:write quantum:full";

const b64url = (b) => Buffer.from(b).toString("base64url");
const decodePayload = (token) => JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString());
function pkce() {
  const verifier = b64url(randomBytes(32));
  return { verifier, challenge: b64url(createHash("sha256").update(verifier).digest()) };
}
function signLikeChat(payload, secret = BRIDGE_SECRET) {
  const body = b64url(JSON.stringify(payload));
  return `${body}.${b64url(createHmac("sha256", secret).update(body).digest())}`;
}

function mockFetch(calls = []) {
  return async (url) => {
    calls.push(String(url));
    const reply = (status, data) => ({ ok: status < 300, status, json: async () => data });
    if (String(url).includes("api.github.com")) return reply(200, []);
    if (String(url) === `${CHAT}/health`) return reply(200, { status: "ok" });
    throw new Error(`unexpected fetch: ${url}`);
  };
}

function makeApp(extra = {}) {
  const calls = [];
  const app = createApp({
    secret: SECRET,
    bridgeSecret: BRIDGE_SECRET,
    baseUrl: BASE,
    storeMemory: true,
    fetchImpl: mockFetch(calls),
    skillsIndex: [{ name: "design-premium", description: "design", tags: ["design"] }],
    ...extra,
  });
  return { app, calls };
}

const get = (app, path, headers = {}) => app.handle({ method: "GET", url: path, headers: { ...HEADERS, ...headers } });
const postJson = (app, path, data, headers = {}) =>
  app.handle({ method: "POST", url: path, headers: { ...HEADERS, "content-type": "application/json", ...headers }, body: JSON.stringify(data) });
const postForm = (app, path, data, headers = {}) =>
  app.handle({
    method: "POST", url: path,
    headers: { ...HEADERS, "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(data).toString(),
  });

async function register(app, body = { redirect_uris: [REDIRECT], client_name: "Client Test" }) {
  const res = await postJson(app, "/register", body);
  assert.equal(res.status, 201, res.body);
  return JSON.parse(res.body);
}

async function startAuthorize(app, { scope = ALL_SCOPES, clientId, extra = {} } = {}) {
  clientId ??= (await register(app)).client_id;
  const { verifier, challenge } = pkce();
  const params = {
    response_type: "code", client_id: clientId, redirect_uri: REDIRECT,
    code_challenge: challenge, code_challenge_method: "S256", state: "etat-123",
    ...(scope ? { scope } : {}), ...extra,
  };
  const res = await get(app, `/authorize?${new URLSearchParams(params)}`);
  return { res, clientId, verifier, challenge, params };
}

function chatAssertion(reqPayload, { decision = "allow", scopes, sub = "user-2", nowSec, overrides = {} } = {}) {
  const iat = nowSec ?? Math.floor(Date.now() / 1000);
  return signLikeChat({
    typ: "bridge_assertion", iss: "quantum-chat", aud: "quantum-mcp", sub, decision,
    scope: scopes ?? reqPayload.scope, client_id: reqPayload.client_id,
    redirect_uri: reqPayload.redirect_uri, state: reqPayload.state,
    code_challenge: reqPayload.code_challenge, code_challenge_method: "S256",
    resource: reqPayload.resource, callback: reqPayload.callback,
    req_jti: reqPayload.jti, iat, exp: iat + 120, jti: randomUUID(), ...overrides,
  });
}

async function flowToCode(app, options = {}) {
  const started = await startAuthorize(app, options);
  assert.equal(started.res.status, 302, started.res.body);
  const reqPayload = decodePayload(new URL(started.res.headers.location).searchParams.get("req"));
  const assertion = chatAssertion(reqPayload, options);
  const callbackRes = await postForm(app, "/bridge/callback", { assertion });
  assert.equal(callbackRes.status, 302, callbackRes.body);
  const code = new URL(callbackRes.headers.location).searchParams.get("code");
  assert.ok(code);
  return { ...started, reqPayload, assertion, code };
}

async function redeem(app, { code, clientId, verifier }, extra = {}) {
  return postForm(app, "/token", {
    grant_type: "authorization_code", code, client_id: clientId,
    redirect_uri: REDIRECT, code_verifier: verifier, ...extra,
  });
}

async function fullFlow(app, options = {}) {
  const flow = await flowToCode(app, options);
  const tokenRes = await redeem(app, flow);
  assert.equal(tokenRes.status, 200, tokenRes.body);
  return { ...flow, tokens: JSON.parse(tokenRes.body) };
}

const refresh = (app, tokens, clientId, extra = {}) =>
  postForm(app, "/token", { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: clientId, ...extra });
const mcpCall = (app, token, method, params, headers = {}) =>
  postJson(app, "/mcp", { jsonrpc: "2.0", id: 1, method, params }, { authorization: `Bearer ${token}`, ...headers });

// ---------------------------------------------------------------------------
test("code single-use: le rejeu révoque la famille émise", async () => {
  const { app } = makeApp();
  const flow = await fullFlow(app);
  assert.equal((await mcpCall(app, flow.tokens.access_token, "ping")).status, 200);
  const replay = await redeem(app, flow);
  assert.equal(replay.status, 400);
  assert.equal(JSON.parse(replay.body).error, "invalid_grant");
  assert.equal((await mcpCall(app, flow.tokens.access_token, "ping")).status, 401);
  assert.equal((await refresh(app, flow.tokens, flow.clientId)).status, 400);
});

test("refresh rotation: réutilisation de l'ancien révoque toute la session", async () => {
  const { app } = makeApp();
  const flow = await fullFlow(app);
  const rotated = await refresh(app, flow.tokens, flow.clientId);
  assert.equal(rotated.status, 200, rotated.body);
  const next = JSON.parse(rotated.body);
  assert.notEqual(next.refresh_token, flow.tokens.refresh_token);
  assert.equal((await mcpCall(app, next.access_token, "ping")).status, 200);
  const reuse = await refresh(app, flow.tokens, flow.clientId);
  assert.equal(reuse.status, 400);
  assert.match(JSON.parse(reuse.body).error_description, /réutilisation/);
  assert.equal((await mcpCall(app, next.access_token, "ping")).status, 401);
  assert.equal((await refresh(app, next, flow.clientId)).status, 400);
});

test("session absolue: le refresh ne prolonge jamais au-delà du plafond", async () => {
  let clock = Date.now();
  const t0 = Math.floor(clock / 1000);
  const { app } = makeApp({ now: () => clock, sessionTtlSec: 3600, refreshTtlSec: 1800, accessTtlSec: 900 });
  const flow = await fullFlow(app, { nowSec: t0 });
  assert.equal(decodePayload(flow.tokens.refresh_token).absolute_exp, t0 + 3600);
  clock += 1700_000;
  const r1 = JSON.parse((await refresh(app, flow.tokens, flow.clientId)).body);
  clock += 1700_000; // t0+3400, proche du plafond
  const r2res = await refresh(app, r1, flow.clientId);
  assert.equal(r2res.status, 200, r2res.body);
  const r2 = JSON.parse(r2res.body);
  assert.equal(decodePayload(r2.refresh_token).exp, t0 + 3600);
  assert.equal(decodePayload(r2.access_token).exp, t0 + 3600);
  clock += 201_000; // t0+3601: plafond dépassé
  assert.equal((await refresh(app, r2, flow.clientId)).status, 400);
  assert.equal((await mcpCall(app, r2.access_token, "ping")).status, 401);
});

test("révocation: access seul laisse le refresh, refresh tue la session", async () => {
  const { app } = makeApp();
  const flow = await fullFlow(app);
  assert.equal((await postForm(app, "/revoke", { token: flow.tokens.access_token })).status, 200);
  assert.equal((await mcpCall(app, flow.tokens.access_token, "ping")).status, 401);
  const rotated = await refresh(app, flow.tokens, flow.clientId);
  assert.equal(rotated.status, 200, rotated.body);
  const next = JSON.parse(rotated.body);
  assert.equal((await postForm(app, "/revoke", { token: next.refresh_token, client_id: flow.clientId })).status, 200);
  assert.equal((await mcpCall(app, next.access_token, "ping")).status, 401);
  assert.equal((await refresh(app, next, flow.clientId)).status, 400);
  // RFC 7009: jeton inconnu -> toujours 200.
  assert.equal((await postForm(app, "/revoke", { token: "inconnu.ici" })).status, 200);
});

test("store fichier: révocation et single-use persistent entre instances", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qmcp-store-"));
  const storeFile = join(dir, "oauth-store.json");
  const app1 = makeApp({ storeFile }).app;
  const app2 = makeApp({ storeFile }).app;
  const flow = await flowToCode(app1);
  const redeemed = await redeem(app2, flow); // code émis par app1, échangé sur app2
  assert.equal(redeemed.status, 200, redeemed.body);
  const tokens = JSON.parse(redeemed.body);
  assert.equal((await redeem(app1, flow)).status, 400); // rejeu cross-instance
  assert.equal((await mcpCall(app2, tokens.access_token, "ping")).status, 401); // famille révoquée

  const flow2 = await fullFlow(app1);
  await postForm(app2, "/revoke", { token: flow2.tokens.refresh_token });
  assert.equal((await mcpCall(app1, flow2.tokens.access_token, "ping")).status, 401);
  const onDisk = await readFile(storeFile, "utf8");
  assert.ok(!onDisk.includes(flow2.tokens.refresh_token), "jeton brut dans le store");
  assert.ok(!onDisk.includes("user-2"), "sub en clair dans le store");
});

test("store Upstash REST: rotation/révocation partagées entre instances", async () => {
  const data = new Map();
  const commands = [];
  const upstashFetch = async (url, init) => {
    assert.ok(init.headers.authorization?.startsWith("Bearer ") && init.headers.authorization.length > 10);
    const [command, key, ...args] = JSON.parse(init.body);
    commands.push(command);
    let result = null;
    if (command === "GET") result = data.get(key) ?? null;
    else if (command === "MGET") result = [key, ...args].map((k) => data.get(k) ?? null);
    else if (command === "SET") {
      if (args.includes("NX") && data.has(key)) result = null;
      else { data.set(key, args[0]); result = "OK"; }
    } else if (command === "DEL") result = data.delete(key) ? 1 : 0;
    else if (command === "GETDEL") { result = data.get(key) ?? null; data.delete(key); }
    else if (command === "EVAL") {
      const script = key; // EVAL script numkeys key argv...
      const realKey = args[1];
      if (script.includes("INCR")) {
        const n = Number(data.get(realKey) ?? 0) + Number(args[3] ?? 1);
        data.set(realKey, String(n));
        result = n;
      } else {
        const raw = data.get(realKey);
        if (!raw) result = "missing";
        else {
          const fam = JSON.parse(raw);
          const [presented, next, atSec, scope] = args.slice(2);
          if (fam.revoked) result = "revoked";
          else if (fam.absoluteExp <= Number(atSec)) result = "expired";
          else if (fam.current !== presented) { fam.revoked = true; data.set(realKey, JSON.stringify(fam)); result = "reuse"; }
          else {
            fam.current = next; fam.generation = (fam.generation ?? 0) + 1;
            if (scope) fam.scope = scope;
            data.set(realKey, JSON.stringify(fam));
            result = "ok";
          }
        }
      }
    }
    return { ok: true, status: 200, json: async () => ({ result }) };
  };
  const upstash = { url: "https://upstash.example", token: "test-token", fetchImpl: upstashFetch };
  const app1 = makeApp({ upstash }).app;
  const app2 = makeApp({ upstash }).app;
  assert.equal(app1.storeKind, "upstash");
  const flow = await fullFlow(app1);
  const rotated = await refresh(app2, flow.tokens, flow.clientId);
  assert.equal(rotated.status, 200, rotated.body);
  assert.ok(commands.includes("EVAL"), "rotation atomique via Lua attendue");
  const next = JSON.parse(rotated.body);
  await postForm(app2, "/revoke", { token: next.refresh_token });
  assert.equal((await mcpCall(app1, next.access_token, "ping")).status, 401);
});

test("store en panne: fail-closed 503, jamais de repli stateless", async () => {
  const broken = {
    kind: "memory",
    get: async () => { throw new Error("down"); },
    set: async () => { throw new Error("down"); },
    setIfAbsent: async () => { throw new Error("down"); },
    delete: async () => { throw new Error("down"); },
    consume: async () => { throw new Error("down"); },
    rotateFamily: async () => { throw new Error("down"); },
    incr: async () => { throw new Error("down"); },
  };
  const { app } = makeApp({ store: broken });
  const started = await startAuthorize(app);
  assert.equal(started.res.status, 503);
});

test("DCR borné et client expirant", async () => {
  let clock = Date.now();
  const { app } = makeApp({ now: () => clock, clientTtlSec: 60 });
  const many = Array.from({ length: 11 }, (_, i) => `https://c${i}.example/cb`);
  assert.equal((await postJson(app, "/register", { redirect_uris: many })).status, 400);
  assert.equal((await postJson(app, "/register", { redirect_uris: [REDIRECT, REDIRECT] })).status, 400);
  assert.equal((await postJson(app, "/register", { redirect_uris: [REDIRECT], grant_types: "authorization_code" })).status, 400);
  assert.equal((await postJson(app, "/register", { redirect_uris: [REDIRECT], response_types: "code" })).status, 400);
  assert.equal((await postJson(app, "/register", { redirect_uris: [REDIRECT], client_name: 42 })).status, 400);
  assert.equal((await postJson(app, "/register", { redirect_uris: [REDIRECT], client_name: "x".repeat(121) })).status, 400);
  assert.equal((await postJson(app, "/register", { redirect_uris: [REDIRECT], scope: "quantum:admin" })).status, 400);
  const writeClient = await postJson(app, "/register", { redirect_uris: [REDIRECT], scope: "quantum:hub:write quantum:full" });
  assert.equal(writeClient.status, 201, writeClient.body);
  assert.equal(JSON.parse(writeClient.body).scope, "quantum:hub:write quantum:full");
  assert.equal((await postJson(app, "/register", { redirect_uris: [REDIRECT], token_endpoint_auth_method: "client_secret_basic" })).status, 400);
  assert.equal((await postJson(app, "/register", { redirect_uris: ["https://user:pass@client.example/cb"] })).status, 400);
  assert.equal((await postJson(app, "/register", { redirect_uris: [`${REDIRECT}#fragment`] })).status, 400);
  const client = await register(app);
  assert.equal(client.client_id_expires_at - client.client_id_issued_at, 60);
  clock += 61_000;
  const expired = await startAuthorize(app, { clientId: client.client_id });
  assert.equal(expired.res.status, 400);
});

test("scopes: consentement étendu au catalogue, inconnu rejeté, choix utilisateur respecté", async () => {
  const { app } = makeApp();
  // No client scope: consent still offered for the whole catalogue,
  // nothing granted by default (user chooses on the Chat page).
  const noScope = await startAuthorize(app, { scope: null });
  assert.equal(noScope.res.status, 302);
  const noScopeReq = decodePayload(new URL(noScope.res.headers.location).searchParams.get("req"));
  assert.equal(noScopeReq.scope, CATALOG_SCOPES);
  assert.equal(noScopeReq.requested_scope, "");
  assert.match(noScopeReq.scope_labels["quantum:releases:write"], /Écrire dans les releases/);
  // Unknown scope from the client: still invalid_scope.
  const mixed = await startAuthorize(app, { scope: "quantum:hub:read quantum:code:act" });
  assert.match(mixed.res.headers.location, /error=invalid_scope/);
  assert.match(mixed.res.headers.location, /iss=https%3A%2F%2Fquantum-mcp\.example/);
  // Assertion granting more than the client asked, but inside the
  // catalogue offered at consent: accepted (that is the user's choice).
  const started = await startAuthorize(app, { scope: "quantum:hub:read" });
  const reqPayload = decodePayload(new URL(started.res.headers.location).searchParams.get("req"));
  assert.equal(reqPayload.scope, CATALOG_SCOPES);
  assert.equal(reqPayload.requested_scope, "quantum:hub:read");
  const widened = await postForm(app, "/bridge/callback", {
    assertion: chatAssertion(reqPayload, { scopes: "quantum:hub:write quantum:full" }),
  });
  assert.equal(widened.status, 302, widened.body);
  assert.ok(new URL(widened.headers.location).searchParams.get("code"));
  // Assertion granting an unknown scope: rejected.
  const started2 = await startAuthorize(app, { scope: "quantum:hub:read" });
  const req2 = decodePayload(new URL(started2.res.headers.location).searchParams.get("req"));
  const unknown = await postForm(app, "/bridge/callback", {
    assertion: chatAssertion(req2, { scopes: "quantum:admin" }),
  });
  assert.equal(unknown.status, 400);
  // Refresh: réduction acceptée et appliquée, élargissement rejeté.
  const flow = await fullFlow(app);
  const reduced = await refresh(app, flow.tokens, flow.clientId, { scope: "quantum:hub:read" });
  assert.equal(reduced.status, 200, reduced.body);
  const reducedTokens = JSON.parse(reduced.body);
  assert.equal(reducedTokens.scope, "quantum:hub:read");
  const list = JSON.parse((await mcpCall(app, reducedTokens.access_token, "tools/list")).body);
  assert.deepEqual(list.result.tools.map((t) => t.name), ["hub.skills_search", "hub.skills_list", "hub.skills_read"]); // skills_install = hub:write (audit 2026-12-23)
});

test("resource/aud/iss stricts", async () => {
  const { app } = makeApp();
  const evil = await startAuthorize(app, { extra: { resource: "https://evil.example/mcp" } });
  assert.equal(evil.res.status, 302);
  assert.match(evil.res.headers.location, /error=invalid_target/);
  const good = await flowToCode(app, { extra: { resource: `${BASE}/mcp` } });
  const badResource = await redeem(app, good, { resource: "https://evil.example/mcp" });
  assert.equal(badResource.status, 400);
  const redeemed = await redeem(app, good); // le code n'a pas été brûlé
  assert.equal(redeemed.status, 200, redeemed.body);
  const tokens = JSON.parse(redeemed.body);
  const claims = decodePayload(tokens.access_token);
  assert.equal(claims.aud, `${BASE}/mcp`);
  assert.equal(claims.iss, BASE);
  for (const forged of [
    sign({ ...claims, aud: "https://evil.example/mcp" }, SECRET),
    sign({ ...claims, iss: "https://evil.example" }, SECRET),
    sign({ ...claims, exp: undefined }, SECRET),
  ]) {
    assert.equal((await mcpCall(app, forged, "ping")).status, 401);
  }
});

test("/token exige client_id, redirect_uri, code_verifier (sans brûler le code)", async () => {
  const { app } = makeApp();
  const flow = await flowToCode(app);
  for (const body of [
    { grant_type: "authorization_code", code: flow.code, code_verifier: flow.verifier },
    { grant_type: "authorization_code", code: flow.code, client_id: flow.clientId, code_verifier: flow.verifier },
    { grant_type: "authorization_code", code: flow.code, client_id: flow.clientId, redirect_uri: REDIRECT },
  ]) {
    assert.equal((await postForm(app, "/token", body)).status, 400);
  }
  assert.equal((await redeem(app, flow)).status, 200);
  const flow2 = await fullFlow(app);
  assert.equal((await postForm(app, "/token", { grant_type: "refresh_token", refresh_token: flow2.tokens.refresh_token })).status, 400);
});

test("rate limits register/authorize/token/bridge-callback", async () => {
  const { app } = makeApp({
    rateLimits: {
      register: { limit: 3, windowSec: 3600 },
      authorizeGet: { limit: 2, windowSec: 600 },
      token: { limit: 2, windowSec: 600 },
      bridgeCallback: { limit: 2, windowSec: 600 },
    },
  });
  for (let i = 0; i < 3; i++) await register(app);
  const limited = await postJson(app, "/register", { redirect_uris: [REDIRECT] });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers["retry-after"]) > 0);

  const { app: app2 } = makeApp({ rateLimits: { authorizeGet: { limit: 2, windowSec: 600 } } });
  const clientId = (await register(app2)).client_id;
  assert.equal((await startAuthorize(app2, { clientId })).res.status, 302);
  assert.equal((await startAuthorize(app2, { clientId })).res.status, 302);
  assert.equal((await startAuthorize(app2, { clientId })).res.status, 429);

  const { app: app3 } = makeApp({ rateLimits: { token: { limit: 2, windowSec: 600 }, bridgeCallback: { limit: 2, windowSec: 600 } } });
  for (let i = 0; i < 2; i++) {
    assert.equal((await postForm(app3, "/token", { grant_type: "authorization_code", code: "x.y" })).status, 400);
    assert.equal((await postForm(app3, "/bridge/callback", { assertion: "x.y" })).status, 400);
  }
  assert.equal((await postForm(app3, "/token", { grant_type: "authorization_code", code: "x.y" })).status, 429);
  assert.equal((await postForm(app3, "/bridge/callback", { assertion: "x.y" })).status, 429);
});

test("MCP: batch borné, notifications sans exécution, limites par message", async () => {
  const { app, calls } = makeApp();
  const flow = await fullFlow(app);
  const auth = { authorization: `Bearer ${flow.tokens.access_token}` };
  const bigBatch = Array.from({ length: 500 }, (_, i) => ({
    jsonrpc: "2.0", id: i, method: "tools/call", params: { name: "releases.latest", arguments: {} },
  }));
  const before = calls.length;
  const big = await postJson(app, "/mcp", bigBatch, auth);
  assert.equal(big.status, 400);
  assert.equal(calls.length, before, "batch géant exécuté");
  const small = await postJson(app, "/mcp", [
    { jsonrpc: "2.0", id: 1, method: "ping" },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
  ], auth);
  assert.equal(small.status, 200);
  assert.equal(JSON.parse(small.body).length, 2);
  const notif = await postJson(app, "/mcp",
    { jsonrpc: "2.0", method: "tools/call", params: { name: "releases.latest", arguments: {} } }, auth);
  assert.equal(notif.status, 202);
  assert.equal(calls.length, before, "outil exécuté via notification");

  const { app: limitedApp } = makeApp({
    rateLimits: { mcp: { limit: 5, windowSec: 60 }, mcpNotification: { limit: 3, windowSec: 60 } },
  });
  const limitedFlow = await fullFlow(limitedApp);
  const limitedAuth = { authorization: `Bearer ${limitedFlow.tokens.access_token}` };
  const batch6 = Array.from({ length: 6 }, (_, i) => ({ jsonrpc: "2.0", id: i, method: "ping" }));
  assert.equal((await postJson(limitedApp, "/mcp", batch6, limitedAuth)).status, 429);

  const { app: notifApp } = makeApp({ rateLimits: { mcpNotification: { limit: 3, windowSec: 60 } } });
  const notifFlow = await fullFlow(notifApp);
  const notifAuth = { authorization: `Bearer ${notifFlow.tokens.access_token}` };
  for (let i = 0; i < 3; i++) {
    assert.equal((await postJson(notifApp, "/mcp", { jsonrpc: "2.0", method: "notifications/initialized" }, notifAuth)).status, 202);
  }
  assert.equal((await postJson(notifApp, "/mcp", { jsonrpc: "2.0", method: "notifications/initialized" }, notifAuth)).status, 429);
});

test("headers frame/HSTS/nosniff, CORS restreint, Origin validée", async () => {
  const { app } = makeApp({ corsOrigins: ["https://app.example"] });
  const flow = await fullFlow(app);
  const started = await startAuthorize(app, { clientId: flow.clientId });
  assert.equal(started.res.headers["x-frame-options"], "DENY");
  assert.match(started.res.headers["content-security-policy"], /frame-ancestors 'none'/);
  assert.match(started.res.headers["strict-transport-security"], /max-age=/);
  assert.equal(started.res.headers["x-content-type-options"], "nosniff");

  const evilPreflight = await app.handle({
    method: "OPTIONS", url: "/mcp", headers: { ...HEADERS, origin: "https://evil.example" },
  });
  assert.equal(evilPreflight.status, 403);
  assert.equal(evilPreflight.headers["access-control-allow-origin"], undefined);
  const loopbackPreflight = await app.handle({
    method: "OPTIONS", url: "/mcp", headers: { ...HEADERS, origin: "http://localhost:6274" },
  });
  assert.equal(loopbackPreflight.status, 204);
  assert.equal(loopbackPreflight.headers["access-control-allow-origin"], "http://localhost:6274");

  assert.equal((await mcpCall(app, flow.tokens.access_token, "ping", undefined, { origin: "https://evil.example" })).status, 403);
  const allowed = await mcpCall(app, flow.tokens.access_token, "ping", undefined, { origin: "https://app.example" });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers["access-control-allow-origin"], "https://app.example");
  assert.equal((await postJson(app, "/register", { redirect_uris: [REDIRECT] }, { origin: "https://evil.example" })).status, 403);
  assert.equal((await postForm(app, "/token", { grant_type: "refresh_token" }, { origin: "https://evil.example" })).status, 403);
  assert.equal((await postForm(app, "/bridge/callback", { assertion: "x.y" }, { origin: "https://evil.example" })).status, 403);
  // Mobile in-app browser: Origin null on the HMAC-signed bridge callback
  // must reach assertion validation (400), not Origin rejection (403).
  assert.equal((await postForm(app, "/bridge/callback", { assertion: "x.y" }, { origin: "null" })).status, 400);
  // Muse client origin is allowlisted exactly for OAuth/MCP endpoints.
  const muse = await mcpCall(app, flow.tokens.access_token, "ping", undefined, { origin: "https://agent.meta.ai" });
  assert.equal(muse.status, 200);
  assert.equal(muse.headers["access-control-allow-origin"], "https://agent.meta.ai");
  // Quantum Search Android (WebViewAssetLoader) : preflight + réponse
  // d'appairage doivent porter ACAO, sinon fetch = "Failed to fetch"
  // (bug APK104). Le code invalide reste refusé, juste lisible par l'app.
  const androidOrigin = "https://appassets.androidplatform.net";
  const androidPreflight = await app.handle({
    method: "OPTIONS", url: "/search/pair/claim",
    headers: { ...HEADERS, origin: androidOrigin },
  });
  assert.equal(androidPreflight.status, 204);
  assert.equal(androidPreflight.headers["access-control-allow-origin"], androidOrigin);
  const androidClaim = await postJson(app, "/search/pair/claim", { code: "XXXX-XXXX" }, { origin: androidOrigin });
  assert.equal(androidClaim.status, 400);
  assert.equal(androidClaim.headers["access-control-allow-origin"], androidOrigin);
});

test("arguments d'outils validés contre le schéma", async () => {
  const { app } = makeApp();
  const flow = await fullFlow(app);
  const call = async (name, args) =>
    JSON.parse((await mcpCall(app, flow.tokens.access_token, "tools/call", { name, arguments: args })).body);
  for (const [name, args] of [
    ["hub.skills_search", { limit: "3" }],
    ["hub.skills_search", { limit: 0 }],
    ["hub.skills_search", { limit: 51 }],
    ["hub.skills_search", { limit: 1.5 }],
    ["hub.skills_search", { query: 42 }],
    ["hub.skills_search", { query: "x".repeat(501) }],
    ["hub.skills_search", { inconnu: true }],
    ["releases.latest", { limit: 21 }],
    ["chat.status", { verbose: true }],
  ]) {
    const res = await call(name, args);
    assert.equal(res.error?.code, -32602, `${name} ${JSON.stringify(args)}`);
  }
  const arrayArgs = JSON.parse((await mcpCall(app, flow.tokens.access_token, "tools/call",
    { name: "hub.skills_search", arguments: ["design"] })).body);
  assert.equal(arrayArgs.error?.code, -32602);
  const ok = await call("hub.skills_search", { query: "design", limit: 5 });
  assert.equal(ok.result.structuredContent.total, 1);
});

test("content-types stricts et corps borné", async () => {
  const { app } = makeApp();
  const flow = await fullFlow(app);
  const plain = await app.handle({
    method: "POST", url: "/mcp",
    headers: { ...HEADERS, "content-type": "text/plain", authorization: `Bearer ${flow.tokens.access_token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  });
  assert.equal(plain.status, 415);
  const formRegister = await postForm(app, "/register", { redirect_uris: REDIRECT });
  assert.equal(formRegister.status, 415);
  const huge = await postJson(app, "/register", { redirect_uris: [REDIRECT], client_name: "x".repeat(300_000) });
  assert.equal(huge.status, 413);
});
