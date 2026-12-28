// Activation YourCut phases A+B (feu vert Nlox 2026-12-22 19:54) —
// vecteurs d'acceptation YourCut-ai
// docs/connexion/spec-serveur-scopes-yourcut.md §7 : 1 découverte,
// 2 client officiel hors scopes, 3 scope inconnu, 4 consentement
// réduit, 5 tools/list sans scope, 8 refresh élargi, 9 ancien refresh
// rejoué, 10 whoami, 13 code rejoué, 14 DCR usurpateur + flux web
// yourcut-web (décision périmètre b), CORS PWA, kill-switch rollback.
// Actif par défaut ; QUANTUM_YOURCUT_ACCOUNT=0 coupe tout (0 yourcut.*
// même quantum:full, /whoami 404). Détail relais/CLI/outils phase B :
// yourcut-tools.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { createApp } from "../src/app.js";
import {
  YOURCUT_SCOPES, YOURCUT_WEB_REDIRECT_URIS, isReservedClientName,
  nativeRedirectOk, resolveOfficialClient,
} from "../src/yourcut-account.js";

const SECRET = "test-secret-0123456789-0123456789-abcd";
const BRIDGE_SECRET = "bridge-secret-0123456789-0123456789-ab";
const BASE = "https://quantum-mcp.example";
const CHAT = "https://quantum-chat-8wlu.onrender.com";
const HEADERS = { host: "quantum-mcp.example", "x-forwarded-proto": "https" };
const NATIVE_REDIRECT = "http://127.0.0.1:49152/oauth/callback";
const WEB_REDIRECT = "https://yourcut-web.vercel.app/";
const WEB_REDIRECT_2 = "https://yourcut-web-nlox.vercel.app/";
const WEB_ALLOWED = [
  "quantum:chat:read", "quantum:chat:write",
  "quantum:wiki:read", "quantum:wiki:write",
  "quantum:search:read", "quantum:search:write",
  "quantum:hub:read", "quantum:hub:write",
  "quantum:releases:read", "quantum:releases:write",
  "quantum:yourcut:read", "quantum:yourcut:write",
];
const WEB_DEFAULT = [
  "quantum:chat:read", "quantum:wiki:read", "quantum:search:read",
  "quantum:hub:read", "quantum:releases:read", "quantum:yourcut:read",
];

const b64url = (b) => Buffer.from(b).toString("base64url");
function pkce() {
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}
const decodePayload = (token) =>
  JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString());
function signLikeChat(payload) {
  const body = b64url(JSON.stringify(payload));
  return `${body}.${b64url(createHmac("sha256", BRIDGE_SECRET).update(body).digest())}`;
}

function makeApp(extra = {}) {
  return createApp({
    secret: SECRET,
    bridgeSecret: BRIDGE_SECRET,
    storeMemory: true,
    fetchImpl: async () => { throw new Error("aucun réseau dans ces tests"); },
    skillsIndex: [],
    ...extra,
  });
}
const get = (app, path, headers = {}) =>
  app.handle({ method: "GET", url: path, headers: { ...HEADERS, ...headers } });
const postJson = (app, path, data, headers = {}) =>
  app.handle({ method: "POST", url: path,
    headers: { ...HEADERS, "content-type": "application/json", ...headers },
    body: JSON.stringify(data) });
const postForm = (app, path, data) =>
  app.handle({ method: "POST", url: path,
    headers: { ...HEADERS, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(data).toString() });
const whoami = (app, token) =>
  get(app, "/whoami", token ? { authorization: `Bearer ${token}` } : {});

function chatAssertion(reqPayload, { scopes, sub = "user-yc", overrides = {} } = {}) {
  const iat = Math.floor(Date.now() / 1000);
  return signLikeChat({
    typ: "bridge_assertion", iss: "quantum-chat", aud: "quantum-mcp",
    sub, decision: "allow", scope: scopes ?? reqPayload.scope,
    client_id: reqPayload.client_id, redirect_uri: reqPayload.redirect_uri,
    state: reqPayload.state, code_challenge: reqPayload.code_challenge,
    code_challenge_method: "S256", resource: reqPayload.resource,
    callback: reqPayload.callback, req_jti: reqPayload.jti,
    iat, exp: iat + 120, jti: randomUUID(), ...overrides,
  });
}

async function startNative(app, { scope = "quantum:yourcut:read",
  redirect = NATIVE_REDIRECT, clientId = "yourcut-natif" } = {}) {
  const { verifier, challenge } = pkce();
  const qs = new URLSearchParams({
    response_type: "code", client_id: clientId, redirect_uri: redirect,
    code_challenge: challenge, code_challenge_method: "S256",
    state: "etat-yc", ...(scope ? { scope } : {}),
  }).toString();
  const res = await get(app, `/authorize?${qs}`);
  return { res, verifier };
}

async function nativeFlow(app, { scope, granted, overrides } = {}) {
  const { res, verifier } = await startNative(app, { scope });
  assert.equal(res.status, 302, res.body);
  const reqPayload = decodePayload(new URL(res.headers.location).searchParams.get("req"));
  // L'assertion porte le choix de l'utilisateur au consentement :
  // par défaut exactement ce que le client a demandé, pas tout le proposé.
  const assertion = chatAssertion(reqPayload, {
    scopes: granted ?? scope ?? "quantum:yourcut:read", overrides });
  const callbackRes = await postForm(app, "/bridge/callback", { assertion });
  assert.equal(callbackRes.status, 302, callbackRes.body);
  const location = new URL(callbackRes.headers.location);
  const code = location.searchParams.get("code");
  assert.ok(code, location.toString());
  const tokenRes = await postForm(app, "/token", {
    grant_type: "authorization_code", code, client_id: "yourcut-natif",
    redirect_uri: NATIVE_REDIRECT, code_verifier: verifier,
    resource: `${BASE}/mcp`,
  });
  assert.equal(tokenRes.status, 200, tokenRes.body);
  return { tokens: JSON.parse(tokenRes.body), code, verifier, reqPayload };
}

async function officialFlow(app, { clientId, redirect, scope, granted, overrides, origin } = {}) {
  const { res, verifier } = await startNative(app, { scope, redirect, clientId });
  assert.equal(res.status, 302, res.body);
  const reqPayload = decodePayload(new URL(res.headers.location).searchParams.get("req"));
  const assertion = chatAssertion(reqPayload, {
    scopes: granted ?? reqPayload.requested_scope, overrides });
  const callbackRes = await postForm(app, "/bridge/callback", { assertion });
  assert.equal(callbackRes.status, 302, callbackRes.body);
  const location = new URL(callbackRes.headers.location);
  assert.equal(location.origin + location.pathname, redirect);
  const code = location.searchParams.get("code");
  assert.ok(code, location.toString());
  const tokenRes = await app.handle({ method: "POST", url: "/token",
    headers: { ...HEADERS, "content-type": "application/x-www-form-urlencoded",
      ...(origin ? { origin } : {}) },
    body: new URLSearchParams({
      grant_type: "authorization_code", code, client_id: clientId,
      redirect_uri: redirect, code_verifier: verifier,
      resource: `${BASE}/mcp`,
    }).toString() });
  assert.equal(tokenRes.status, 200, tokenRes.body);
  return { tokens: JSON.parse(tokenRes.body), code, verifier, reqPayload, tokenRes };
}

test("actif par défaut : découverte yourcut, /whoami 401 (pas 404), health true", async () => {
  const app = makeApp();
  const as = JSON.parse((await get(app, "/.well-known/oauth-authorization-server")).body);
  assert.deepEqual(as.scopes_supported.filter((s) => s.includes("yourcut")), YOURCUT_SCOPES);
  assert.equal((await whoami(app, null)).status, 401);
  const { res } = await startNative(app);
  assert.equal(res.status, 302, res.body);
  const health = JSON.parse((await get(app, "/healthz")).body);
  assert.equal(health.yourcut_account, true);
});

test("kill-switch QUANTUM_YOURCUT_ACCOUNT=0 : aucun scope yourcut, /whoami 404, clients inconnus", async () => {
  const app = makeApp({ env: { QUANTUM_YOURCUT_ACCOUNT: "0" } });
  const as = JSON.parse((await get(app, "/.well-known/oauth-authorization-server")).body);
  assert.ok(!as.scopes_supported.some((s) => s.includes("yourcut")));
  assert.equal((await whoami(app, null)).status, 404);
  const { res } = await startNative(app);
  assert.equal(res.status, 400);
  const health = JSON.parse((await get(app, "/healthz")).body);
  assert.equal(health.yourcut_account, false);
  const web = await startNative(app, {
    clientId: "yourcut-web", redirect: WEB_REDIRECT, scope: "quantum:yourcut:read" });
  assert.equal(web.res.status, 400);
});

test("vecteur 1 : découverte = exactement read+write yourcut, libellés FR exacts", async () => {
  const app = makeApp({ yourcutAccount: true });
  for (const path of ["/.well-known/oauth-authorization-server",
                      "/.well-known/oauth-protected-resource"]) {
    const doc = JSON.parse((await get(app, path)).body);
    assert.deepEqual(
      doc.scopes_supported.filter((s) => s.includes("yourcut")), YOURCUT_SCOPES);
    assert.equal(doc.scope_labels["quantum:yourcut:read"],
      "YourCut AI — lire vos projets de montage");
    assert.match(doc.scope_labels["quantum:yourcut:write"], /modifier et rendre/);
    assert.match(doc.scope_labels["quantum:full"], /YourCut AI/);
  }
});

test("flux natif complet : consentement limité yourcut, token read, whoami exact", async () => {
  const app = makeApp({ yourcutAccount: true });
  const { tokens, reqPayload } = await nativeFlow(app, {
    overrides: { email: "Compte@Exemple.fr", role: "user" },
  });
  assert.deepEqual(reqPayload.consent_scopes, YOURCUT_SCOPES);
  assert.equal(reqPayload.client_name, "YourCut AI");
  assert.equal(tokens.scope, "quantum:yourcut:read");
  assert.equal(tokens.token_type, "Bearer");
  const res = await whoami(app, tokens.access_token);
  assert.equal(res.status, 200, res.body);
  assert.deepEqual(JSON.parse(res.body), {
    authenticated: true, email: "compte@exemple.fr", role: "user",
    scopes: ["quantum:yourcut:read"],
  });
});

test("vecteur 4 : write demandé, read seul accordé au consentement", async () => {
  const app = makeApp({ yourcutAccount: true });
  const { tokens } = await nativeFlow(app, {
    scope: "quantum:yourcut:read quantum:yourcut:write",
    granted: "quantum:yourcut:read",
  });
  assert.equal(tokens.scope, "quantum:yourcut:read");
  const body = JSON.parse((await whoami(app, tokens.access_token)).body);
  assert.deepEqual(body.scopes, ["quantum:yourcut:read"]);
  assert.equal(body.role, "user"); // aucun rôle émis par Chat = moindre privilège
  assert.ok(!("email" in body)); // jamais inventé
});

test("vecteurs 2+3 : client officiel full/autre service/admin/joker/casse = invalid_scope", async () => {
  const app = makeApp({ yourcutAccount: true });
  for (const scope of ["quantum:full", "quantum:chat:read",
                       "quantum:yourcut:admin", "quantum:yourcut:*",
                       "quantum:YourCut:read",
                       "quantum:yourcut:read quantum:full"]) {
    const { res } = await startNative(app, { scope });
    assert.equal(res.status, 302, scope);
    const location = new URL(res.headers.location);
    assert.equal(location.origin + location.pathname,
      "http://127.0.0.1:49152/oauth/callback", scope);
    assert.equal(location.searchParams.get("error"), "invalid_scope", scope);
    assert.ok(!location.searchParams.get("code"), scope);
  }
});

test("redirect natif : seul 127.0.0.1 port éphémère chemin exact passe", async () => {
  const app = makeApp({ yourcutAccount: true });
  for (const redirect of [
    "http://localhost:49152/oauth/callback",
    "http://127.0.0.1:49152/autre",
    "http://127.0.0.1/oauth/callback",
    "http://127.0.0.1:49152/oauth/callback?x=1",
    "https://127.0.0.1:49152/oauth/callback",
    "http://127.0.0.1:49152/oauth/callback#fragment",
  ]) {
    const { res } = await startNative(app, { redirect });
    assert.equal(res.status, 400, redirect);
  }
  // Autre port éphémère : accepté (RFC 8252, seul le port varie).
  const { res } = await startNative(app, { redirect: "http://127.0.0.1:52341/oauth/callback" });
  assert.equal(res.status, 302, res.body);
  assert.ok(nativeRedirectOk(NATIVE_REDIRECT));
  assert.ok(!nativeRedirectOk("http://127.0.0.1:49152/oauth/callback/"));
});

test("yourcut-web : flux complet 2 origines exactes, défaut lecture (b), whoami + CORS", async () => {
  const app = makeApp();
  const resolved = resolveOfficialClient("yourcut-web");
  assert.deepEqual(resolved.redirect_uris, YOURCUT_WEB_REDIRECT_URIS);
  assert.deepEqual(resolved.allowedScopes, WEB_ALLOWED);
  assert.deepEqual(resolved.defaultScopes, WEB_DEFAULT);
  for (const redirect of [WEB_REDIRECT, WEB_REDIRECT_2]) {
    const origin = new URL(redirect).origin;
    // Aucun scope demandé -> défaut lecture pré-coché, yourcut inclus.
    const { tokens, reqPayload, tokenRes } = await officialFlow(app, {
      clientId: "yourcut-web", redirect, scope: "", origin,
      overrides: { email: "web@exemple.fr", role: "user" },
    });
    assert.deepEqual(reqPayload.consent_scopes, WEB_ALLOWED);
    assert.equal(reqPayload.requested_scope, WEB_DEFAULT.join(" "));
    assert.equal(reqPayload.client_name, "YourCut AI");
    assert.equal(reqPayload.scope_labels["quantum:yourcut:read"],
      "YourCut AI — lire vos projets de montage");
    assert.ok(!("quantum:full" in reqPayload.scope_labels));
    assert.equal(tokenRes.headers["access-control-allow-origin"], origin);
    // Ordre catalogue du token : lectures écosystème puis yourcut.
    assert.deepEqual(tokens.scope.split(" ").sort(), [...WEB_DEFAULT].sort());
    const res = await get(app, "/whoami",
      { authorization: `Bearer ${tokens.access_token}`, origin });
    assert.equal(res.status, 200, res.body);
    assert.equal(res.headers["access-control-allow-origin"], origin);
    const body = JSON.parse(res.body);
    assert.equal(body.email, "web@exemple.fr");
    assert.deepEqual([...body.scopes].sort(), [...WEB_DEFAULT].sort());
  }
  // Preflight CORS PWA exact, origine étrangère refusée.
  const pre = await app.handle({ method: "OPTIONS", url: "/token",
    headers: { ...HEADERS, origin: "https://yourcut-web.vercel.app" } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers["access-control-allow-origin"], "https://yourcut-web.vercel.app");
  const foreign = await app.handle({ method: "OPTIONS", url: "/token",
    headers: { ...HEADERS, origin: "https://evil.example" } });
  assert.equal(foreign.status, 403);
});

test("yourcut-web : redirect non exact refusé, full/ecosystem = invalid_scope", async () => {
  const app = makeApp();
  for (const redirect of [
    "https://yourcut-web.vercel.app", // sans le / exact du client
    "https://yourcut-web.vercel.app/callback",
    "https://yourcut-web.vercel.app/?x=1",
    "http://yourcut-web.vercel.app/",
    "https://evil-yourcut-web.vercel.app/",
    "https://yourcut-web.vercel.app.evil.example/",
  ]) {
    const { res } = await startNative(app, {
      clientId: "yourcut-web", redirect, scope: "quantum:yourcut:read" });
    assert.equal(res.status, 400, redirect);
  }
  for (const scope of ["quantum:full", "quantum:ecosystem:read",
                       "quantum:yourcut:read quantum:full"]) {
    const { res } = await startNative(app, {
      clientId: "yourcut-web", redirect: WEB_REDIRECT, scope });
    assert.equal(res.status, 302, scope);
    const location = new URL(res.headers.location);
    assert.equal(location.origin + location.pathname, "https://yourcut-web.vercel.app/");
    assert.equal(location.searchParams.get("error"), "invalid_scope", scope);
    assert.ok(!location.searchParams.get("code"), scope);
  }
});

test("yourcut-web write opt-in : write accordé inclut read, jamais full", async () => {
  const app = makeApp();
  const { tokens } = await officialFlow(app, {
    clientId: "yourcut-web", redirect: WEB_REDIRECT,
    scope: "quantum:yourcut:write", granted: "quantum:yourcut:write",
  });
  assert.equal(tokens.scope, "quantum:yourcut:read quantum:yourcut:write");
  const body = JSON.parse((await whoami(app, tokens.access_token)).body);
  assert.deepEqual(body.scopes, YOURCUT_SCOPES);
});

test("vecteur 10 : whoami token autre service / absent / révoqué = 401 générique", async () => {
  const app = makeApp({ yourcutAccount: true });
  assert.deepEqual(JSON.parse((await whoami(app, null)).body),
    { authenticated: false });
  // Token chat:read via DCR : authentifié MCP mais pas YourCut -> 401.
  const reg = await postJson(app, "/register", {
    redirect_uris: ["https://client.example/callback"], client_name: "Client Test",
  });
  const clientId = JSON.parse(reg.body).client_id;
  const { verifier, challenge } = pkce();
  const qs = new URLSearchParams({
    response_type: "code", client_id: clientId,
    redirect_uri: "https://client.example/callback",
    code_challenge: challenge, code_challenge_method: "S256",
    state: "s", scope: "quantum:chat:read",
  }).toString();
  const authRes = await get(app, `/authorize?${qs}`);
  const reqPayload = decodePayload(new URL(authRes.headers.location).searchParams.get("req"));
  const cb = await postForm(app, "/bridge/callback",
    { assertion: chatAssertion(reqPayload, { scopes: "quantum:chat:read" }) });
  const code = new URL(cb.headers.location).searchParams.get("code");
  const tok = JSON.parse((await postForm(app, "/token", {
    grant_type: "authorization_code", code, client_id: clientId,
    redirect_uri: "https://client.example/callback", code_verifier: verifier,
  })).body);
  const res = await whoami(app, tok.access_token);
  assert.equal(res.status, 401);
  assert.deepEqual(JSON.parse(res.body), { authenticated: false });
  // Révocation du refresh natif -> whoami 401.
  const { tokens } = await nativeFlow(app);
  assert.equal((await whoami(app, tokens.access_token)).status, 200);
  await postForm(app, "/revoke", {
    token: tokens.refresh_token, token_type_hint: "refresh_token",
    client_id: "yourcut-natif",
  });
  assert.equal((await whoami(app, tokens.access_token)).status, 401);
});

test("vecteur 8 : refresh élargi refusé, rotation normale conserve whoami", async () => {
  const app = makeApp({ yourcutAccount: true });
  const { tokens } = await nativeFlow(app);
  const widened = await postForm(app, "/token", {
    grant_type: "refresh_token", refresh_token: tokens.refresh_token,
    client_id: "yourcut-natif", scope: "quantum:yourcut:write",
  });
  assert.equal(widened.status, 400);
  assert.equal(JSON.parse(widened.body).error, "invalid_scope");
  const rotated = await postForm(app, "/token", {
    grant_type: "refresh_token", refresh_token: tokens.refresh_token,
    client_id: "yourcut-natif", scope: "quantum:yourcut:read",
  });
  assert.equal(rotated.status, 200, rotated.body);
  const next = JSON.parse(rotated.body);
  assert.equal((await whoami(app, next.access_token)).status, 200);
});

test("vecteur 13 : code rejoué = refus + famille révoquée (whoami 401)", async () => {
  const app = makeApp({ yourcutAccount: true });
  const { tokens, code, verifier } = await nativeFlow(app);
  assert.equal((await whoami(app, tokens.access_token)).status, 200);
  const replay = await postForm(app, "/token", {
    grant_type: "authorization_code", code, client_id: "yourcut-natif",
    redirect_uri: NATIVE_REDIRECT, code_verifier: verifier,
  });
  assert.equal(replay.status, 400);
  assert.equal((await whoami(app, tokens.access_token)).status, 401);
});

test("vecteur 14 : DCR nommé YourCut AI libellé non vérifié", async () => {
  const app = makeApp({ yourcutAccount: true });
  for (const name of ["YourCut AI", " yourcut  ai ", "YourCut", "YourCut AI!", "yourcut-ai", "YourCutAI"]) {
    const reg = await postJson(app, "/register", {
      redirect_uris: ["https://client.example/callback"], client_name: name,
    });
    assert.equal(reg.status, 201, name);
    const body = JSON.parse(reg.body);
    assert.match(body.client_name, /application non vérifiée$/, name);
    assert.equal(body.client_name_unverified, true);
  }
  const normal = await postJson(app, "/register", {
    redirect_uris: ["https://client.example/callback"], client_name: "Mon App",
  });
  assert.equal(JSON.parse(normal.body).client_name, "Mon App");
  assert.ok(isReservedClientName("YourCut AI by Quantum"));
  assert.ok(!isReservedClientName("YourCut Studio"));
});

test("phase B surface activée : tools/list yourcut filtré par scope, exclus absents", async () => {
  const listTools = async (app, token) => {
    const res = await postJson(app, "/mcp",
      { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
      { authorization: `Bearer ${token}` });
    assert.equal(res.status, 200, res.body.slice(0, 200));
    return JSON.parse(res.body).result.tools.map((t) => t.name);
  };
  const app = makeApp({ yourcutAccount: true });
  const write = await nativeFlow(app, {
    scope: "quantum:yourcut:read quantum:yourcut:write",
    granted: "quantum:yourcut:read quantum:yourcut:write",
  });
  const writeTools = await listTools(app, write.tokens.access_token);
  assert.equal(writeTools.filter((n) => n.startsWith("yourcut.")).length, 134);
  for (const present of ["yourcut.voice_generate", "yourcut.render_create",
                        "yourcut.export_interchange", "yourcut.audio_session_update"])
    assert.ok(writeTools.includes(present), present);
  assert.ok(!writeTools.includes("yourcut.community_catalog"));
  const read = await nativeFlow(app, {
    scope: "quantum:yourcut:read", granted: "quantum:yourcut:read",
  });
  const readTools = await listTools(app, read.tokens.access_token);
  assert.ok(readTools.includes("yourcut.project_list"));
  assert.ok(!readTools.includes("yourcut.clip_split"), "écriture invisible en lecture seule");
  assert.ok(!readTools.includes("yourcut.pairing_start"), "appairage = écriture");
});

test("vecteur 9 : ancien refresh rejoué après rotation = famille révoquée", async () => {
  const app = makeApp();
  const { tokens } = await nativeFlow(app);
  const rotated = await postForm(app, "/token", {
    grant_type: "refresh_token", refresh_token: tokens.refresh_token,
    client_id: "yourcut-natif",
  });
  assert.equal(rotated.status, 200, rotated.body);
  const next = JSON.parse(rotated.body);
  assert.equal((await whoami(app, next.access_token)).status, 200);
  const replay = await postForm(app, "/token", {
    grant_type: "refresh_token", refresh_token: tokens.refresh_token,
    client_id: "yourcut-natif",
  });
  assert.equal(replay.status, 400);
  assert.equal((await whoami(app, next.access_token)).status, 401);
});

test("réduction write->read par refresh : immédiate, ré-élargissement refusé", async () => {
  const app = makeApp();
  const { tokens } = await nativeFlow(app, {
    scope: "quantum:yourcut:read quantum:yourcut:write",
    granted: "quantum:yourcut:read quantum:yourcut:write",
  });
  const reduced = await postForm(app, "/token", {
    grant_type: "refresh_token", refresh_token: tokens.refresh_token,
    client_id: "yourcut-natif", scope: "quantum:yourcut:read",
  });
  assert.equal(reduced.status, 200, reduced.body);
  const next = JSON.parse(reduced.body);
  assert.equal(next.scope, "quantum:yourcut:read");
  assert.deepEqual(JSON.parse((await whoami(app, next.access_token)).body).scopes,
    ["quantum:yourcut:read"]);
  const widen = await postForm(app, "/token", {
    grant_type: "refresh_token", refresh_token: next.refresh_token,
    client_id: "yourcut-natif", scope: "quantum:yourcut:write",
  });
  assert.equal(widen.status, 400);
  assert.equal(JSON.parse(widen.body).error, "invalid_scope");
});

test("write seul accordé au natif = read+write émis (write inclut read)", async () => {
  const app = makeApp();
  const { tokens } = await nativeFlow(app, {
    scope: "quantum:yourcut:write", granted: "quantum:yourcut:write",
  });
  assert.equal(tokens.scope, "quantum:yourcut:read quantum:yourcut:write");
});

test("PKCE plain/absent et response_type!=code refusés (natif + web)", async () => {
  const app = makeApp();
  for (const [clientId, redirect] of [
    ["yourcut-natif", NATIVE_REDIRECT], ["yourcut-web", WEB_REDIRECT]]) {
    for (const extra of [
      { code_challenge_method: "plain" },
      { code_challenge: "", code_challenge_method: "S256" },
      { response_type: "token" },
    ]) {
      const { challenge } = pkce();
      const qs = new URLSearchParams({
        response_type: "code", client_id: clientId, redirect_uri: redirect,
        code_challenge: challenge, code_challenge_method: "S256",
        state: "s", scope: "quantum:yourcut:read", ...extra,
      }).toString();
      const res = await get(app, `/authorize?${qs}`);
      assert.equal(res.status, 302, `${clientId} ${JSON.stringify(extra)}`);
      const location = new URL(res.headers.location);
      assert.ok(location.searchParams.get("error"), location.toString());
      assert.ok(!location.searchParams.get("code"));
    }
  }
});

test("révocation access seul puis refresh web : whoami 401", async () => {
  const app = makeApp();
  const { tokens } = await officialFlow(app, {
    clientId: "yourcut-web", redirect: WEB_REDIRECT, scope: "quantum:yourcut:read",
  });
  assert.equal((await whoami(app, tokens.access_token)).status, 200);
  await postForm(app, "/revoke", {
    token: tokens.access_token, token_type_hint: "access_token",
    client_id: "yourcut-web",
  });
  assert.equal((await whoami(app, tokens.access_token)).status, 401);
  const rotated = await postForm(app, "/token", {
    grant_type: "refresh_token", refresh_token: tokens.refresh_token,
    client_id: "yourcut-web",
  });
  assert.equal(rotated.status, 200, rotated.body);
  const next = JSON.parse(rotated.body);
  await postForm(app, "/revoke", {
    token: next.refresh_token, token_type_hint: "refresh_token",
    client_id: "yourcut-web",
  });
  assert.equal((await whoami(app, next.access_token)).status, 401);
});

test("full (client IA) inclut yourcut en effectif + 134 outils yourcut (activation A+B)", async () => {
  const app = makeApp();
  const reg = await postJson(app, "/register", {
    redirect_uris: ["https://client.example/callback"], client_name: "Client IA",
  });
  const clientId = JSON.parse(reg.body).client_id;
  const { tokens, reqPayload } = await officialFlow(app, {
    clientId, redirect: "https://client.example/callback",
    scope: "quantum:full", granted: "quantum:full",
  });
  assert.ok(reqPayload.consent_scopes.includes("quantum:yourcut:write"));
  assert.equal(tokens.scope, "quantum:full");
  const call = async (method, params) => JSON.parse((await postJson(app, "/mcp",
    { jsonrpc: "2.0", id: 1, method, params },
    { authorization: `Bearer ${tokens.access_token}` })).body);
  const who = await call("tools/call", { name: "ecosystem.whoami", arguments: {} });
  const effective = who.result.structuredContent.scopes_effective;
  assert.ok(effective.includes("quantum:yourcut:read"), JSON.stringify(effective));
  assert.ok(effective.includes("quantum:yourcut:write"), JSON.stringify(effective));
  const list = await call("tools/list", {});
  assert.equal(list.result.tools.filter((t) => t.name.startsWith("yourcut.")).length, 134);
  assert.equal(list.result.tools.length, 248); // 241 + 7 control.* (Quantum Control 2026-12-28)
  // GET /whoami : scopes exacts du token (full), le client natif le refuse.
  assert.deepEqual(JSON.parse((await whoami(app, tokens.access_token)).body).scopes,
    ["quantum:full"]);
});

test("vecteur 5 : tools/list sans scope yourcut = 0 yourcut, catalogue inchangé", async () => {
  const app = makeApp();
  const { tokens } = await officialFlow(app, {
    clientId: "yourcut-web", redirect: WEB_REDIRECT, scope: "quantum:chat:read",
    granted: "quantum:chat:read",
  });
  const res = await postJson(app, "/mcp",
    { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
    { authorization: `Bearer ${tokens.access_token}` });
  const tools = JSON.parse(res.body).result.tools;
  assert.ok(tools.length > 0);
  assert.ok(!tools.some((t) => t.name.startsWith("yourcut.")));
  // Sans scope yourcut, /whoami reste 401 générique (spec §4).
  assert.equal((await whoami(app, tokens.access_token)).status, 401);
});

test("révocation compte (événement Chat subject_client yourcut-natif) : whoami + refresh coupés", async () => {
  const app = makeApp();
  const { tokens } = await nativeFlow(app);
  assert.equal((await whoami(app, tokens.access_token)).status, 200);
  const iat = Math.floor(Date.now() / 1000);
  const event = signLikeChat({
    typ: "quantum_revocation_event", iss: "quantum-chat", aud: "quantum-mcp",
    sub: "user-yc", kind: "subject_client", client_id: "yourcut-natif",
    event_id: randomUUID(), jti: randomUUID(), iat, exp: iat + 3600,
  });
  const res = await postJson(app, "/bridge/revocation", { event });
  assert.equal(res.status, 200, res.body);
  assert.equal((await whoami(app, tokens.access_token)).status, 401);
  const refresh = await postForm(app, "/token", {
    grant_type: "refresh_token", refresh_token: tokens.refresh_token,
    client_id: "yourcut-natif",
  });
  assert.equal(refresh.status, 400);
});
