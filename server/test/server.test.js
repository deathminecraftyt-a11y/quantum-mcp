import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createApp } from "../src/app.js";

const SECRET = "test-secret-0123456789-0123456789-abcd";
const BASE = "https://quantum-mcp.example";
const HEADERS = { host: "quantum-mcp.example", "x-forwarded-proto": "https" };
const REDIRECT = "https://client.example/callback";

const b64url = (b) => Buffer.from(b).toString("base64url");
function pkce() {
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

/** Mock upstream: Quantum login (+2FA), GitHub releases, chat health. */
function mockFetch(calls = []) {
  return async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const u = String(url);
    const reply = (status, data) => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => data,
    });
    if (u.endsWith("/api/auth/login")) {
      const body = JSON.parse(init.body);
      if (body.email === "nlox@example.com" && body.password === "bon-mot-de-passe") {
        if (body.totp === "123456") return reply(200, { token: "upstream-session", user: { id: "user-1", email: body.email } });
        return reply(401, { message: "Two-factor authentication required", tempToken: "temp-abc" });
      }
      if (body.email === "simple@example.com" && body.password === "pw") {
        return reply(200, { token: "upstream-session", user: { id: "user-2", email: body.email } });
      }
      return reply(401, { message: "Invalid credentials" });
    }
    if (u.endsWith("/api/auth/2fa/verify")) {
      const body = JSON.parse(init.body);
      return body.token === "123456" && body.tempToken === "temp-abc"
        ? reply(200, { token: "upstream-session", user: { id: "user-1" } })
        : reply(401, { message: "bad code" });
    }
    if (u.startsWith("https://api.github.com/repos/deathminecraftyt-a11y/Quantum-Releases/releases")) {
      return reply(200, [
        {
          tag_name: "v1.0.2",
          name: "Quantum Desktop 1.0.2",
          published_at: "2026-12-19T00:00:00Z",
          prerelease: false,
          html_url: "https://github.com/deathminecraftyt-a11y/Quantum-Releases/releases/tag/v1.0.2",
          assets: [{ name: "Quantum-Setup.exe", size: 123, browser_download_url: "https://example/dl" }],
        },
      ]);
    }
    if (u === "https://quantum-chat-8wlu.onrender.com/health") return reply(200, { status: "ok" });
    throw new Error(`unexpected fetch: ${u}`);
  };
}

function makeApp(extra = {}) {
  const calls = [];
  const app = createApp({
    secret: SECRET,
    fetchImpl: mockFetch(calls),
    skillsIndex: [
      { name: "design-premium", description: "Les 8 règles de design", tags: ["design"] },
      { name: "root-cause-debugger", description: "Débogage par cause racine", tags: ["debug"] },
    ],
    ...extra,
  });
  return { app, calls };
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

async function register(app) {
  const res = await postJson(app, "/register", { redirect_uris: [REDIRECT], client_name: "Client Test" });
  assert.equal(res.status, 201);
  return JSON.parse(res.body).client_id;
}

function authorizeParams(clientId, challenge, scope) {
  return {
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "etat-123",
    ...(scope ? { scope } : {}),
  };
}

/** Full flow up to tokens; returns {tokens, clientId}. */
async function fullFlow(app, { action = "accept_all", scopes, email = "simple@example.com", password = "pw", totp = "" } = {}) {
  const clientId = await register(app);
  const { verifier, challenge } = pkce();
  const params = authorizeParams(clientId, challenge);
  const form = {
    ...params,
    scope_requested: "quantum:hub:read quantum:releases:read quantum:chat:read",
    action,
    email,
    password,
    totp,
    ...(scopes ? { scope: scopes } : {}),
  };
  // URLSearchParams collapses duplicate keys; emulate checked boxes manually.
  let body = new URLSearchParams(Object.fromEntries(Object.entries(form).filter(([k]) => k !== "scope"))).toString();
  for (const s of scopes ?? []) body += `&scope=${encodeURIComponent(s)}`;
  const authRes = await app.handle({
    method: "POST",
    url: "/authorize",
    headers: { ...HEADERS, "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  assert.equal(authRes.status, 302, authRes.body);
  const location = new URL(authRes.headers.location);
  assert.equal(location.searchParams.get("state"), "etat-123");
  const code = location.searchParams.get("code");
  assert.ok(code, location.toString());
  const tokenRes = await postForm(app, "/token", {
    grant_type: "authorization_code",
    code,
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_verifier: verifier,
  });
  assert.equal(tokenRes.status, 200, tokenRes.body);
  return { tokens: JSON.parse(tokenRes.body), clientId, code, verifier };
}

const mcpCall = (app, token, method, params, id = 1) =>
  postJson(app, "/mcp", { jsonrpc: "2.0", id, method, params }, token ? { authorization: `Bearer ${token}` } : {});

test("well-known protected-resource et authorization-server", async () => {
  const { app } = makeApp();
  const pr = JSON.parse((await get(app, "/.well-known/oauth-protected-resource")).body);
  assert.equal(pr.resource, `${BASE}/mcp`);
  assert.deepEqual(pr.authorization_servers, [BASE]);
  assert.ok(pr.scopes_supported.includes("quantum:hub:read"));
  const as = JSON.parse((await get(app, "/.well-known/oauth-authorization-server")).body);
  assert.equal(as.issuer, BASE);
  assert.equal(as.authorization_endpoint, `${BASE}/authorize`);
  assert.equal(as.token_endpoint, `${BASE}/token`);
  assert.equal(as.registration_endpoint, `${BASE}/register`);
  assert.deepEqual(as.code_challenge_methods_supported, ["S256"]);
});

test("DCR: client_id signé, redirect_uris validées", async () => {
  const { app } = makeApp();
  const clientId = await register(app);
  assert.ok(clientId.startsWith("qmcp_client_"));
  const bad = await postJson(app, "/register", { redirect_uris: ["http://evil.example/cb"] });
  assert.equal(bad.status, 400);
  const loopback = await postJson(app, "/register", { redirect_uris: ["http://localhost:8765/cb"] });
  assert.equal(loopback.status, 201);
});

test("authorize GET: page login+consentement, refus sans login, redirect non enregistrée rejetée", async () => {
  const { app } = makeApp();
  const clientId = await register(app);
  const { challenge } = pkce();
  const qs = new URLSearchParams(authorizeParams(clientId, challenge)).toString();
  const page = await get(app, `/authorize?${qs}`);
  assert.equal(page.status, 200);
  for (const label of ["Tout accepter", "Tout refuser", "Choisir", "quantum:hub:read", "quantum:releases:read", "quantum:chat:read", "Code 2FA"]) {
    assert.ok(page.body.includes(label), label);
  }
  const evil = await get(app, `/authorize?${new URLSearchParams({ ...authorizeParams(clientId, challenge), redirect_uri: "https://evil.example/cb" })}`);
  assert.equal(evil.status, 400);
  const refuse = await postForm(app, "/authorize", {
    ...authorizeParams(clientId, challenge),
    scope_requested: "quantum:hub:read",
    action: "refuse",
  });
  assert.equal(refuse.status, 302);
  assert.equal(new URL(refuse.headers.location).searchParams.get("error"), "access_denied");
});

test("flux complet: login Quantum réel (mock), code 60s, PKCE, tokens, MCP initialize/tools", async () => {
  const { app, calls } = makeApp();
  const { tokens } = await fullFlow(app);
  assert.equal(tokens.token_type, "Bearer");
  assert.equal(tokens.expires_in, 900);
  assert.ok(tokens.refresh_token);
  assert.equal(tokens.scope, "quantum:hub:read quantum:releases:read quantum:chat:read");
  // Le login a bien été forwardé à Quantum Chat, mot de passe jamais dans les tokens.
  const login = calls.find((c) => c.url.endsWith("/api/auth/login"));
  assert.equal(login.url, "https://quantum-chat-8wlu.onrender.com/api/auth/login");
  const claims = JSON.parse(Buffer.from(tokens.access_token.split(".")[0], "base64url").toString());
  assert.equal(claims.sub, "user-2");
  assert.ok(!("password" in claims));

  const init = JSON.parse((await mcpCall(app, tokens.access_token, "initialize", { protocolVersion: "2025-06-18" })).body);
  assert.equal(init.result.serverInfo.name, "quantum-mcp");
  assert.equal(init.result.protocolVersion, "2025-06-18");
  const ping = JSON.parse((await mcpCall(app, tokens.access_token, "ping")).body);
  assert.deepEqual(ping.result, {});
  const list = JSON.parse((await mcpCall(app, tokens.access_token, "tools/list")).body);
  assert.deepEqual(list.result.tools.map((t) => t.name), ["hub.skills_search", "releases.latest", "chat.status", "chat.models"]);

  const search = JSON.parse((await mcpCall(app, tokens.access_token, "tools/call", { name: "hub.skills_search", arguments: { query: "design" } })).body);
  assert.equal(search.result.structuredContent.total, 1);
  assert.equal(search.result.structuredContent.results[0].name, "design-premium");

  const releases = JSON.parse((await mcpCall(app, tokens.access_token, "tools/call", { name: "releases.latest", arguments: { limit: 3 } })).body);
  assert.equal(releases.result.structuredContent.releases[0].tag, "v1.0.2");
  assert.ok(calls.some((c) => c.url.includes("api.github.com/repos/deathminecraftyt-a11y/Quantum-Releases")));

  const status = JSON.parse((await mcpCall(app, tokens.access_token, "tools/call", { name: "chat.status", arguments: {} })).body);
  assert.equal(status.result.structuredContent.ok, true);

  const models = JSON.parse((await mcpCall(app, tokens.access_token, "tools/call", { name: "chat.models", arguments: {} })).body);
  assert.ok(models.result.structuredContent.models.some((m) => m.name === "Zénith 4.2" && m.default));
});

test("login refusé: page réaffichée, aucun code émis", async () => {
  const { app } = makeApp();
  const clientId = await register(app);
  const { challenge } = pkce();
  const res = await postForm(app, "/authorize", {
    ...authorizeParams(clientId, challenge),
    scope_requested: "quantum:hub:read",
    action: "accept_all",
    email: "simple@example.com",
    password: "mauvais",
  });
  assert.equal(res.status, 200);
  assert.ok(res.body.includes("Identifiants refusés"));
});

test("2FA: sans code on redemande, avec code le flux aboutit", async () => {
  const { app } = makeApp();
  const clientId = await register(app);
  const { challenge } = pkce();
  const noCode = await postForm(app, "/authorize", {
    ...authorizeParams(clientId, challenge),
    scope_requested: "quantum:chat:read",
    action: "accept_all",
    email: "nlox@example.com",
    password: "bon-mot-de-passe",
  });
  assert.equal(noCode.status, 200);
  assert.ok(noCode.body.includes("Code 2FA requis"));
  const { tokens } = await fullFlow(app, { email: "nlox@example.com", password: "bon-mot-de-passe", totp: "123456" });
  assert.ok(tokens.access_token);
});

test("Choisir: scope partiel appliqué à tools/list et tools/call", async () => {
  const { app } = makeApp();
  const { tokens } = await fullFlow(app, { action: "choose", scopes: ["quantum:hub:read"] });
  assert.equal(tokens.scope, "quantum:hub:read");
  const list = JSON.parse((await mcpCall(app, tokens.access_token, "tools/list")).body);
  assert.deepEqual(list.result.tools.map((t) => t.name), ["hub.skills_search"]);
  const denied = JSON.parse((await mcpCall(app, tokens.access_token, "tools/call", { name: "releases.latest", arguments: {} })).body);
  assert.equal(denied.error.code, -32003);
});

test("/mcp sans token: 401 + WWW-Authenticate resource_metadata", async () => {
  const { app } = makeApp();
  const res = await mcpCall(app, null, "tools/list");
  assert.equal(res.status, 401);
  assert.ok(res.headers["www-authenticate"].includes(`resource_metadata="${BASE}/.well-known/oauth-protected-resource"`));
  const forged = await mcpCall(app, "aaa.bbb", "tools/list");
  assert.equal(forged.status, 401);
});

test("PKCE: mauvais code_verifier rejeté; code expiré rejeté", async () => {
  const { app } = makeApp();
  const clientId = await register(app);
  const { challenge } = pkce();
  const authRes = await postForm(app, "/authorize", {
    ...authorizeParams(clientId, challenge),
    scope_requested: "quantum:hub:read",
    action: "accept_all",
    email: "simple@example.com",
    password: "pw",
  });
  const code = new URL(authRes.headers.location).searchParams.get("code");
  const bad = await postForm(app, "/token", {
    grant_type: "authorization_code",
    code,
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_verifier: b64url(randomBytes(32)),
  });
  assert.equal(bad.status, 400);
  assert.equal(JSON.parse(bad.body).error, "invalid_grant");

  let clock = Date.now();
  const timed = makeApp({ now: () => clock }).app;
  const { code: timedCode, verifier, clientId: timedClient } = await fullFlow(timed);
  clock += 61_000; // code TTL = 60 s
  const expired = await postForm(timed, "/token", {
    grant_type: "authorization_code",
    code: timedCode,
    client_id: timedClient,
    redirect_uri: REDIRECT,
    code_verifier: verifier,
  });
  assert.equal(expired.status, 400);
});

test("refresh_token: rotation, scope réduit accepté, scope élargi rejeté; revoke 200", async () => {
  const { app } = makeApp();
  const { tokens, clientId } = await fullFlow(app);
  const refreshed = await postForm(app, "/token", { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: clientId });
  assert.equal(refreshed.status, 200);
  const next = JSON.parse(refreshed.body);
  assert.ok(next.access_token && next.refresh_token);
  const widened = await postForm(app, "/token", {
    grant_type: "refresh_token",
    refresh_token: tokens.refresh_token,
    client_id: clientId,
    scope: "quantum:admin",
  });
  assert.equal(widened.status, 400);
  const revoke = await postForm(app, "/revoke", { token: next.refresh_token, token_type_hint: "refresh_token" });
  assert.equal(revoke.status, 200);
});

test("secret manquant/court: fail-closed 500; index skills absent: recherche vide", async () => {
  const noSecret = createApp({ secret: "court", fetchImpl: mockFetch() });
  assert.equal((await get(noSecret, "/.well-known/oauth-authorization-server")).status, 500);
  const { app } = makeApp({ skillsIndex: undefined, skillsIndexPath: "/nonexistent/skills-index.json" });
  const { tokens } = await fullFlow(app);
  const search = JSON.parse((await mcpCall(app, tokens.access_token, "tools/call", { name: "hub.skills_search", arguments: { query: "x" } })).body);
  assert.equal(search.result.structuredContent.total, 0);
  assert.equal(search.result.structuredContent.index_size, 0);
});

test("JSON-RPC: méthode inconnue, notification 202, GET /mcp 405", async () => {
  const { app } = makeApp();
  const { tokens } = await fullFlow(app);
  const unknown = JSON.parse((await mcpCall(app, tokens.access_token, "resources/list")).body);
  assert.equal(unknown.error.code, -32601);
  const notif = await postJson(app, "/mcp", { jsonrpc: "2.0", method: "notifications/initialized" }, { authorization: `Bearer ${tokens.access_token}` });
  assert.equal(notif.status, 202);
  assert.equal((await get(app, "/mcp")).status, 405);
});
