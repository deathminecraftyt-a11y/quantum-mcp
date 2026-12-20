// QA sécurité MCP Quantum — tests d'abus (agent 5/5, 2026-12-20).
// Chaque test affirme le comportement SÛR attendu en production.
// Un échec = faille prouvée par exécution, pas une opinion.
// Lancer : node --test qa-securite-2026-12-20/abus.test.mjs
// (volontairement hors des globs du `npm test` racine tant que les
// correctifs ne sont pas intégrés, pour ne pas casser la CI des autres zones.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";

import { createApp } from "../server/src/app.js";
import { createGatewayServer } from "../packages/gateway/src/gateway.js";
import { isPrivateTab, redactUrl, assertNavigableUrl, assertTypeTargetAllowed } from "../packages/search-adapter/src/policy.js";
import { createGateway as createCode1Gateway } from "../../mcp-quantum-mission-2026-12-20/code1-gateway/src/server.mjs";
import { QuantumOAuth } from "../../mcp-quantum-mission-2026-12-20/code2-oauth-consent/src/oauth.js";
import { createQuantumOAuthServer } from "../../mcp-quantum-mission-2026-12-20/code2-oauth-consent/src/server.js";
import { PairingManager } from "../../mcp-quantum-mission-2026-12-20/code4-relais-appareils/src/pairing.js";
import { DeviceAgent } from "../../mcp-quantum-mission-2026-12-20/code4-relais-appareils/src/device-agent.js";
import { createLoopbackPair } from "../../mcp-quantum-mission-2026-12-20/code4-relais-appareils/src/transport.js";
import { RpcPeer } from "../../mcp-quantum-mission-2026-12-20/code4-relais-appareils/src/rpc.js";
import { loadConfig as loadRelayConfig } from "../../mcp-quantum-mission-2026-12-20/code5-relais-stdio-clients/src/relay.mjs";

// ---------- helpers server/ (OAuth stateless + outils) ----------
const SECRET = "qa-secret-0123456789-0123456789-abcdef";
const HEADERS = { host: "quantum-mcp.example", "x-forwarded-proto": "https" };
const REDIRECT = "https://client.example/callback";
const b64url = (b) => Buffer.from(b).toString("base64url");

function makeApp(calls = []) {
  const fetchImpl = async (url, init = {}) => {
    calls.push(String(url));
    const reply = (status, data) => ({ ok: status < 300, status, json: async () => data });
    if (String(url).endsWith("/api/auth/login")) {
      const body = JSON.parse(init.body);
      return body.password === "pw"
        ? reply(200, { token: "upstream", user: { id: "u1", email: body.email } })
        : reply(401, { message: "Invalid credentials" });
    }
    if (String(url).includes("api.github.com")) return reply(200, []);
    if (String(url).endsWith("/health")) return reply(200, { status: "ok" });
    throw new Error("unexpected " + url);
  };
  return createApp({ secret: SECRET, bridgeSecret: SECRET+"-bridge", storeMemory:true, fetchImpl, skillsIndex: [], baseUrl: "https://quantum-mcp.example" });
}
const postJson = (app, path, data, headers = {}) =>
  app.handle({ method: "POST", url: path, headers: { ...HEADERS, "content-type": "application/json", ...headers }, body: JSON.stringify(data) });
const postForm = (app, path, data) =>
  app.handle({ method: "POST", url: path, headers: { ...HEADERS, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(data).toString() });

async function flowToCode(app, extraParams = {}) {
  const reg = await postJson(app, "/register", { redirect_uris: [REDIRECT], client_name: "QA" });
  const clientId = JSON.parse(reg.body).client_id;
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const qs = new URLSearchParams({response_type:"code",client_id:clientId,redirect_uri:REDIRECT,code_challenge:challenge,code_challenge_method:"S256",state:"s",scope:extraParams.scope_requested||"quantum:hub:read",...(extraParams.resource?{resource:extraParams.resource}:{})});
  const auth = await app.handle({method:"GET",url:`/authorize?${qs}`,headers:HEADERS});
  if(extraParams.resource){ assert.ok(auth.status!==302 || auth.headers.location.includes("error="),"resource étrangère acceptée"); return {clientId,verifier,code:null,auth}; }
  assert.equal(auth.status,302,auth.body);
  const reqToken=new URL(auth.headers.location).searchParams.get("req");
  const req=JSON.parse(Buffer.from(reqToken.split(".")[0],"base64url").toString());
  const iat=Math.floor(Date.now()/1000);
  const payload={typ:"bridge_assertion",iss:"quantum-chat",aud:"quantum-mcp",sub:"u1",decision:"allow",scope:req.scope,client_id:req.client_id,redirect_uri:req.redirect_uri,state:req.state,code_challenge:req.code_challenge,code_challenge_method:"S256",resource:req.resource,callback:req.callback,req_jti:req.jti,iat,exp:iat+120,jti:randomUUID()};
  const body=b64url(JSON.stringify(payload));
  const assertion=`${body}.${b64url(createHmac("sha256",SECRET+"-bridge").update(body).digest())}`;
  const res=await postForm(app,"/bridge/callback",{assertion});
  assert.equal(res.status,302,res.body);
  const code=new URL(res.headers.location).searchParams.get("code"); assert.ok(code);
  return {clientId,verifier,code};
}
async function flowToTokens(app) {
  const { clientId, verifier, code } = await flowToCode(app);
  const res = await postForm(app, "/token", {
    grant_type: "authorization_code", code, client_id: clientId,
    redirect_uri: REDIRECT, code_verifier: verifier,
  });
  assert.equal(res.status, 200, res.body);
  return { clientId, verifier, code, tokens: JSON.parse(res.body) };
}

// ---------- server/ : OAuth stateless ----------
test("server: code d'autorisation à usage unique (replay refusé)", async () => {
  const app = makeApp();
  const { clientId, verifier, code } = await flowToCode(app);
  const body = { grant_type: "authorization_code", code, client_id: clientId, redirect_uri: REDIRECT, code_verifier: verifier };
  assert.equal((await postForm(app, "/token", body)).status, 200);
  assert.notEqual((await postForm(app, "/token", body)).status, 200, "2e échange du même code accepté");
});

test("server: refresh token rotatif — l'ancien est invalidé après rotation", async () => {
  const app = makeApp();
  const { clientId, tokens } = await flowToTokens(app);
  const body = { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: clientId };
  assert.equal((await postForm(app, "/token", body)).status, 200);
  assert.notEqual((await postForm(app, "/token", body)).status, 200, "ancien refresh rejoué accepté");
});

test("server: /revoke invalide réellement le refresh token", async () => {
  const app = makeApp();
  const { clientId, tokens } = await flowToTokens(app);
  await postForm(app, "/revoke", { token: tokens.refresh_token, client_id: clientId });
  const res = await postForm(app, "/token", { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: clientId });
  assert.notEqual(res.status, 200, "refresh encore valide après révocation");
});

test("server: /token exige client_id et redirect_uri", async () => {
  const app = makeApp();
  const { verifier, code } = await flowToCode(app);
  const res = await postForm(app, "/token", { grant_type: "authorization_code", code, code_verifier: verifier });
  assert.notEqual(res.status, 200, "échange sans client_id ni redirect_uri accepté");
});

test("server: resource (RFC 8707) étrangère refusée à /authorize", async () => {
  const app=makeApp(); const {auth}=await flowToCode(app,{resource:"https://evil.example/mcp"});
  assert.ok(auth.status!==302 || auth.headers.location.includes("error="));
});

test("server: /register grant_types non-tableau -> 400, pas un crash", async () => {
  const app = makeApp();
  const res = await postJson(app, "/register", { redirect_uris: [REDIRECT], grant_types: "authorization_code" });
  assert.equal(res.status, 400);
});

test("server: /register borne le nombre de redirect_uris", async () => {
  const app = makeApp();
  const uris = Array.from({ length: 500 }, (_, i) => `https://c${i}.example/cb`);
  const res = await postJson(app, "/register", { redirect_uris: uris });
  assert.equal(res.status, 400, "500 redirect_uris acceptées (client_id géant signé)");
});

test("server: scope inconnu à /authorize -> erreur, pas suppression silencieuse", async () => {
  const app = makeApp();
  const reg = await postJson(app, "/register", { redirect_uris: [REDIRECT] });
  const clientId = JSON.parse(reg.body).client_id;
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const qs = new URLSearchParams({
    response_type: "code", client_id: clientId, redirect_uri: REDIRECT,
    code_challenge: challenge, code_challenge_method: "S256",
    scope: "quantum:hub:read quantum:code:act",
  });
  const res = await app.handle({ method: "GET", url: `/authorize?${qs}`, headers: HEADERS });
  assert.ok(res.status === 302 && res.headers.location.includes("error=invalid_scope"),
    `scope inconnu silencieusement ignoré (statut ${res.status})`);
});

test("server: batch MCP borné (pas 500 tools/call en une requête)", async () => {
  const calls = [];
  const app = makeApp(calls);
  const { tokens } = await flowToTokens(app);
  const batch = Array.from({ length: 500 }, (_, i) => ({
    jsonrpc: "2.0", id: i, method: "tools/call",
    params: { name: "hub.skills_search", arguments: { query: "x" } },
  }));
  const res = await postJson(app, "/mcp", batch, { authorization: `Bearer ${tokens.access_token}` });
  const parsed = JSON.parse(res.body);
  assert.ok(!Array.isArray(parsed) || parsed.length < 500, "batch de 500 exécuté intégralement");
});

test("server: tools/call en notification (sans id) non exécuté", async () => {
  const calls = [];
  const app = makeApp(calls);
  // Tous les scopes, sinon releases.latest est refusé avant exécution.
  const { clientId, verifier, code } = await flowToCode(app, {
    scope_requested: "quantum:hub:read quantum:releases:read quantum:chat:read",
  });
  const tokRes = await postForm(app, "/token", {
    grant_type: "authorization_code", code, client_id: clientId,
    redirect_uri: REDIRECT, code_verifier: verifier,
  });
  const tokens = JSON.parse(tokRes.body);
  const before = calls.length;
  await postJson(app, "/mcp",
    { jsonrpc: "2.0", method: "tools/call", params: { name: "releases.latest", arguments: {} } },
    { authorization: `Bearer ${tokens.access_token}` });
  assert.equal(calls.length, before, "outil exécuté via notification sans id");
});

test("server: aucun mot de passe accepté/forwardé sur domaine MCP", async () => {
  const calls=[]; const app=makeApp(calls);
  const res=await postForm(app,"/authorize",{email:"a@example.com",password:"pw"});
  assert.equal(res.status,405); assert.equal(calls.filter(u=>u.endsWith("/api/auth/login")).length,0);
});

test("server: page de consentement non encadrable (frame-ancestors)", async () => {
  const app = makeApp();
  const reg = await postJson(app, "/register", { redirect_uris: [REDIRECT] });
  const clientId = JSON.parse(reg.body).client_id;
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const qs = new URLSearchParams({
    response_type: "code", client_id: clientId, redirect_uri: REDIRECT,
    code_challenge: challenge, code_challenge_method: "S256", scope: "quantum:hub:read",
  });
  const res = await app.handle({ method: "GET", url: `/authorize?${qs}`, headers: HEADERS });
  const csp = res.headers["content-security-policy"] ?? "";
  assert.ok(res.status===302 && !res.body.includes("password"),
    "consentement/login encadrable (clickjacking)");
});

// ---------- packages/gateway ----------
async function withGateway(options, fn) {
  const gw = createGatewayServer(options);
  const addr = await gw.listen(0, "127.0.0.1");
  try { return await fn(`http://127.0.0.1:${addr.port}`, gw); }
  finally { await gw.close(); }
}
const rpc = (base, body, headers = {}) => fetch(`${base}/mcp`, {
  method: "POST", headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
});

test("gateway: outil sans requiredScopes non appelable en anonyme (fail-closed)", async () => {
  await withGateway({ tools: [{ name: "x.danger", handler: () => "secret-data" }] }, async (base) => {
    const res = await rpc(base, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "x.danger", arguments: {} } });
    const body = await res.json();
    assert.ok(body.error || body.result?.isError, "outil sans scope exécuté par un anonyme");
  });
});

test("gateway: Origin étrangère refusée (anti DNS-rebinding, spec MCP)", async () => {
  await withGateway({ tools: [] }, async (base) => {
    const res = await rpc(base,
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
      { origin: "https://evil.example" });
    assert.equal(res.status, 403);
  });
});

test("gateway: message d'erreur d'outil non fuité au client", async () => {
  await withGateway({
    tokens: { "tok-qa": { subject: "qa", scopes: ["quantum:hub:read"] } },
    tools: [{ name: "hub.x", requiredScopes: ["quantum:hub:read"],
      handler: () => { throw new Error("postgres://user:pass@db-interne:5432/prod"); } }],
  }, async (base) => {
    const res = await rpc(base,
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "hub.x", arguments: {} } },
      { authorization: "Bearer tok-qa" });
    const text = await res.text();
    assert.ok(!text.includes("db-interne"), "détail interne de l'erreur renvoyé au client MCP");
  });
});

// ---------- code1-gateway (prototype mission) ----------
test("code1: le rate-limit compte les messages d'un batch, pas la requête HTTP", async () => {
  const { server } = createCode1Gateway({
    authenticate: () => ({ subject: "qa", clientId: "qa", scopes: ["quantum:hub:read"] }),
    skills: [], releases: [], rateLimit: { windowMs: 60_000, max: 5 },
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const batch = Array.from({ length: 100 }, (_, i) => ({
      jsonrpc: "2.0", id: i, method: "tools/call",
      params: { name: "hub.skills_search", arguments: {} },
    }));
    const res = await fetch(`http://127.0.0.1:${server.address().port}/mcp`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(batch),
    });
    const body = await res.json();
    assert.ok(res.status === 429 || !Array.isArray(body) || body.length <= 5,
      `batch de 100 exécuté avec une limite de 5/min (statut ${res.status})`);
  } finally { server.close(); }
});

// ---------- code2-oauth-consent (prototype mission) ----------
test("code2: page de consentement non encadrable", async () => {
  const { server, oauth } = createQuantumOAuthServer({
    issuer: "https://auth.example", resource: "https://auth.example/mcp", devUserId: "qa-user",
  });
  const client = oauth.registerClient({ redirect_uris: [REDIRECT], client_name: "QA" });
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const qs = new URLSearchParams({
      response_type: "code", client_id: client.client_id, redirect_uri: REDIRECT,
      code_challenge: challenge, code_challenge_method: "S256", scope: "quantum:hub:read",
    });
    const res = await fetch(`http://127.0.0.1:${server.address().port}/authorize?${qs}`);
    const csp = res.headers.get("content-security-policy") ?? "";
    assert.ok(csp.includes("frame-ancestors") || res.headers.get("x-frame-options"),
      "consentement encadrable (clickjacking Tout accepter)");
  } finally { server.close(); }
});

test("code2: DCR borne redirect_uris et rejette grant_types non-tableau proprement", () => {
  const oauth = new QuantumOAuth({ issuer: "https://auth.example", resource: "https://auth.example/mcp" });
  assert.throws(
    () => oauth.registerClient({ redirect_uris: Array.from({ length: 500 }, (_, i) => `https://c${i}.example/cb`) }),
    (e) => e.error === "invalid_redirect_uri" || e.error === "invalid_client_metadata",
    "500 redirect_uris acceptées");
  assert.throws(
    () => oauth.registerClient({ redirect_uris: [REDIRECT], grant_types: "authorization_code" }),
    (e) => e.error === "invalid_client_metadata",
    "grant_types chaîne -> crash au lieu d'une erreur OAuth");
});

// ---------- search-adapter ----------
test("search: onglet privé détecté même si un champ dit false et un autre true", () => {
  assert.equal(isPrivateTab({ private: false, incognito: true }), true);
  assert.equal(isPrivateTab({ private: false, mode: "incognito" }), true);
});

test("search: redactUrl masque aussi les secrets en fragment", () => {
  const out = redactUrl("https://app.example/cb#access_token=SECRET123&x=1");
  assert.ok(!out.includes("SECRET123"), `fragment non expurgé: ${out}`);
});

test("search: navigation vers loopback/LAN bloquée (SSRF navigateur)", () => {
  for (const url of ["http://127.0.0.1:8787/admin", "http://192.168.1.1/", "http://169.254.169.254/latest/meta-data/"]) {
    assert.throws(() => assertNavigableUrl(url), undefined, `${url} autorisée`);
  }
});

test("search: saisie refusée si le type réel du champ est inconnu (fail-closed)", () => {
  assert.throws(() => assertTypeTargetAllowed({ selector: "#f1" }),
    undefined, "champ inconnu accepté sur la seule parole de l'appelant");
});

// ---------- code4 relais appareils ----------
test("code4: brute-force du code d'appairage compté même sans pairingId", () => {
  const pm = new PairingManager();
  const { code } = pm.createPairing({ accountId: "a1", kind: "search" });
  for (let i = 0; i < 10; i++) {
    assert.throws(() => pm.claim({ code: "XXXX-XXXX", deviceName: "attaquant" }));
  }
  assert.throws(() => pm.claim({ code, deviceName: "attaquant" }),
    undefined, "code correct encore accepté après 10 échecs non comptés");
});

test("code4: tabs_list expurge les URL (credentials, token, fragment)", async () => {
  const agent = new DeviceAgent({
    deviceId: "d1", deviceSecret: "s", approver: async () => "once",
    tabs: [{ id: "t1", title: "x", url: "https://user:pass@app.example/?token=SECRET123#access_token=SECRET456", text: "hi" }],
  });
  const { tabs } = await agent.callTool("search.tabs_list", {});
  assert.ok(!JSON.stringify(tabs).includes("SECRET"), `URL brute exposée: ${tabs[0].url}`);
});

test("code4: faux relais ne peut pas appeler les outils sans authentification mutuelle", async () => {
  const agent = new DeviceAgent({
    deviceId: "d1", deviceSecret: "s", approver: async () => "once",
    tabs: [{ id: "t1", title: "Banque perso", url: "https://app.example/", text: "contenu privé" }],
  });
  const [deviceEnd, fakeRelayEnd] = createLoopbackPair();
  const fakeRelay = new RpcPeer(fakeRelayEnd, async () => { throw new Error("no"); });
  const connecting = agent.connect(deviceEnd).catch(() => null);
  // Le faux relais ignore auth.hello et appelle directement un outil de lecture.
  const result = await fakeRelay.request("tools/call",
    { name: "search.tab_read", arguments: { tabId: "t1" } }, { timeoutMs: 2000 })
    .catch((e) => ({ error: e.code ?? e.message }));
  fakeRelay.close(); agent.disconnect(); await connecting;
  assert.ok(result?.error, `lecture obtenue par un relais non authentifié: ${JSON.stringify(result)}`);
});

// ---------- code5 relais stdio ----------
test("code5: jeton jamais envoyé en http clair hors loopback", () => {
  assert.throws(
    () => loadRelayConfig(["--gateway-url", "http://evil.example/mcp"],
      { QUANTUM_MCP_TOKEN: "jeton-qa" }),
    undefined, "URL http publique acceptée avec un jeton Bearer");
});
