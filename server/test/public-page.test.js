// Page auth grand public (2026-12-20) : juste l'URL MCP, une page d'auth
// qui connecte tout. Navigateur -> page lisible ; machine -> JSON/OAuth.
// CIMD : l'app IA s'identifie par son document de métadonnées, sans
// client ID à copier.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { createApp } from "../src/app.js";
import { renderLandingPage, renderAuthorizeErrorPage } from "../src/public-page.js";

const SECRET = "test-secret-0123456789-0123456789-abcd";
const BRIDGE_SECRET = "test-bridge-0123456789-0123456789-abcd";
const BASE = "https://quantum-mcp.example";
const CHAT = "https://quantum-chat-8wlu.onrender.com";
const HEADERS = { host: "quantum-mcp.example", "x-forwarded-proto": "https" };
const HTML = { ...HEADERS, accept: "text/html,application/xhtml+xml" };
const CIMD_ID = "https://client.example/oauth/client.json";
const REDIRECT = "https://client.example/callback";

const b64url = (b) => Buffer.from(b).toString("base64url");
const decodePayload = (t) => JSON.parse(Buffer.from(t.split(".")[0], "base64url").toString());
function pkce() {
  const verifier = b64url(randomBytes(32));
  return { verifier, challenge: b64url(createHash("sha256").update(verifier).digest()) };
}
function signLikeChat(payload) {
  const body = b64url(JSON.stringify(payload));
  return `${body}.${b64url(createHmac("sha256", BRIDGE_SECRET).update(body).digest())}`;
}

function makeApp({ cimdDoc, cimdStatus = 200, fetchCalls = [] } = {}) {
  const fetchImpl = async (url) => {
    fetchCalls.push(String(url));
    if (String(url) === CIMD_ID) {
      const data = cimdDoc ?? {
        client_id: CIMD_ID, client_name: "IA Test",
        redirect_uris: [REDIRECT], token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
      };
      return {
        ok: cimdStatus < 300, status: cimdStatus,
        headers: { get: () => null },
        text: async () => JSON.stringify(data),
        json: async () => data,
      };
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
  return createApp({
    secret: SECRET, bridgeSecret: BRIDGE_SECRET, storeMemory: true,
    fetchImpl, skillsIndex: [],
  });
}
const get = (app, path, headers = HEADERS) => app.handle({ method: "GET", url: path, headers });
const postForm = (app, path, data) => app.handle({
  method: "POST", url: path,
  headers: { ...HEADERS, "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(data).toString(),
});

test("grand public: /, /auth et /mcp ouverts dans un navigateur = page unique", async () => {
  const app = makeApp();
  for (const path of ["/", "/auth", "/mcp"]) {
    const res = await get(app, path, HTML);
    assert.equal(res.status, 200, path);
    assert.match(res.headers["content-type"], /text\/html/);
    assert.ok(res.body.includes(`${BASE}/mcp`), "URL MCP unique affichée");
    assert.ok(res.body.includes("Tout accepter"));
    assert.ok(res.body.includes(`${CHAT}/login`), "connexion compte");
    assert.ok(res.body.includes(`${CHAT}/register`), "création compte");
    assert.ok(!res.body.includes("<script"), "zéro JavaScript");
    assert.ok(!res.body.includes('type="password"'), "aucun mot de passe ici");
    assert.match(res.headers["content-security-policy"], /default-src 'none'/);
  }
});

test("machine: / sans Accept html et /healthz restent du JSON santé", async () => {
  const app = makeApp();
  for (const path of ["/", "/healthz"]) {
    const res = await get(app, path);
    assert.equal(res.status, 200, path);
    const body = JSON.parse(res.body);
    assert.equal(body.ok, true);
    assert.equal(body.mcp, `${BASE}/mcp`);
  }
  const healthHtml = await get(app, "/healthz", HTML);
  assert.equal(JSON.parse(healthHtml.body).ok, true, "healthz JSON même en navigateur");
});

test("authorize sans client: page lisible en navigateur, JSON en machine", async () => {
  const app = makeApp();
  const html = await get(app, "/authorize", HTML);
  assert.equal(html.status, 400);
  assert.match(html.headers["content-type"], /text\/html/);
  assert.ok(html.body.includes(`${BASE}/mcp`));
  assert.ok(!html.body.includes("invalid_request"), "pas de JSON brut pour l'humain");
  const json = await get(app, "/authorize");
  assert.equal(json.status, 400);
  assert.equal(JSON.parse(json.body).error, "invalid_request");
});

test("404 navigateur: page lisible avec l'URL MCP, pas du JSON", async () => {
  const app = makeApp();
  const res = await get(app, "/nimporte-quoi", HTML);
  assert.equal(res.status, 404);
  assert.ok(res.body.includes(`${BASE}/mcp`));
  const json = await get(app, "/nimporte-quoi");
  assert.equal(JSON.parse(json.body).error, "not_found");
});

test("métadonnées AS: CIMD annoncé (enregistrement automatique)", async () => {
  const app = makeApp();
  const as = JSON.parse((await get(app, "/.well-known/oauth-authorization-server")).body);
  assert.equal(as.client_id_metadata_document_supported, true);
  assert.equal(as.registration_endpoint, `${BASE}/register`, "DCR conservé en repli");
});

test("CIMD: flux complet sans client ID copié (authorize -> consent -> token)", async () => {
  const fetchCalls = [];
  const app = makeApp({ fetchCalls });
  const { verifier, challenge } = pkce();
  const qs = new URLSearchParams({
    response_type: "code", client_id: CIMD_ID, redirect_uri: REDIRECT,
    code_challenge: challenge, code_challenge_method: "S256", state: "etat-cimd",
  }).toString();
  const auth = await get(app, `/authorize?${qs}`, HTML);
  assert.equal(auth.status, 302, auth.body);
  const loc = new URL(auth.headers.location);
  assert.equal(`${loc.origin}${loc.pathname}`, `${CHAT}/api/mcp-bridge/consent`);
  const req = decodePayload(loc.searchParams.get("req"));
  assert.equal(req.client_id, CIMD_ID);
  assert.equal(req.client_name, "IA Test");
  const iat = Math.floor(Date.now() / 1000);
  const assertion = signLikeChat({
    typ: "bridge_assertion", iss: "quantum-chat", aud: "quantum-mcp",
    sub: "user-cimd", decision: "allow", scope: req.scope,
    client_id: req.client_id, redirect_uri: req.redirect_uri, state: req.state,
    code_challenge: req.code_challenge, code_challenge_method: "S256",
    resource: req.resource, callback: req.callback, req_jti: req.jti,
    iat, exp: iat + 120, jti: randomUUID(),
  });
  const cb = await postForm(app, "/bridge/callback", { assertion });
  assert.equal(cb.status, 302, cb.body);
  const code = new URL(cb.headers.location).searchParams.get("code");
  assert.ok(code);
  const token = await postForm(app, "/token", {
    grant_type: "authorization_code", code, client_id: CIMD_ID,
    redirect_uri: REDIRECT, code_verifier: verifier,
  });
  assert.equal(token.status, 200, token.body);
  assert.ok(JSON.parse(token.body).access_token);
  // Cache: le document n'est récupéré qu'une fois pour tout le flux.
  assert.equal(fetchCalls.filter((u) => u === CIMD_ID).length, 1);
});

test("CIMD Claude réel: grant jwt-bearer supplémentaire ignoré, pas rejeté", async () => {
  // Document réel https://claude.ai/oauth/mcp-oauth-client-metadata
  // (récupéré le 2026-12-21) : grant_types inclut jwt-bearer en plus
  // d'authorization_code/refresh_token. L'ancienne validation exigeait
  // que chaque grant soit supporté ici -> authorize 400 « client_id
  // inconnu » pour Claude. Régression du bug signalé par Nlox.
  const app = makeApp({
    cimdDoc: {
      client_id: CIMD_ID, client_name: "Claude", client_uri: "https://claude.ai",
      redirect_uris: [REDIRECT],
      grant_types: ["authorization_code", "refresh_token",
        "urn:ietf:params:oauth:grant-type:jwt-bearer"],
      response_types: ["code"], token_endpoint_auth_method: "none",
    },
  });
  const { challenge } = pkce();
  const qs = new URLSearchParams({
    response_type: "code", client_id: CIMD_ID, redirect_uri: REDIRECT,
    code_challenge: challenge, code_challenge_method: "S256",
    resource: `${BASE}/mcp`,
  }).toString();
  const auth = await get(app, `/authorize?${qs}`, HTML);
  assert.equal(auth.status, 302, auth.body);
  assert.match(auth.headers.location, /\/api\/mcp-bridge\/consent\?req=/);
  // Sans authorization_code déclaré, le document reste refusé.
  const noCode = makeApp({
    cimdDoc: {
      client_id: CIMD_ID, redirect_uris: [REDIRECT],
      grant_types: ["urn:ietf:params:oauth:grant-type:jwt-bearer"],
      response_types: ["code"], token_endpoint_auth_method: "none",
    },
  });
  assert.equal((await get(noCode, `/authorize?${qs}`, HTML)).status, 400);
});

test("CIMD refusé: client_id du document différent, redirect non déclarée, SSRF", async () => {
  const { challenge } = pkce();
  const attempt = async (app, clientId, redirect = REDIRECT) => {
    const qs = new URLSearchParams({
      response_type: "code", client_id: clientId, redirect_uri: redirect,
      code_challenge: challenge, code_challenge_method: "S256",
    }).toString();
    return get(app, `/authorize?${qs}`, HTML);
  };
  // Document qui déclare un autre client_id : refus.
  let app = makeApp({ cimdDoc: { client_id: "https://autre.example/x.json", redirect_uris: [REDIRECT] } });
  assert.equal((await attempt(app, CIMD_ID)).status, 400);
  // Redirect_uri hors document : refus.
  app = makeApp();
  assert.equal((await attempt(app, CIMD_ID, "https://evil.example/cb")).status, 400);
  // Anti-SSRF : aucun fetch pour IP littérale / localhost / http / sans chemin.
  const fetchCalls = [];
  app = makeApp({ fetchCalls });
  for (const bad of [
    "https://127.0.0.1/client.json", "https://169.254.169.254/latest/meta-data",
    "https://localhost/client.json", "http://client.example/client.json",
    "https://client.example/", "https://client.example:8443/client.json",
    "https://interne.local/client.json",
  ]) {
    assert.equal((await attempt(app, bad)).status, 400, bad);
  }
  assert.deepEqual(fetchCalls, [], "aucun fetch SSRF");
});

test("pages: échappement HTML et mobile (viewport, cibles tactiles)", () => {
  const landing = renderLandingPage({ base: BASE, chatBase: CHAT });
  assert.ok(landing.includes('name="viewport"'));
  assert.ok(landing.includes("min-height:54px"));
  assert.ok(landing.includes("transition:transform"));
  const err = renderAuthorizeErrorPage({
    base: BASE, chatBase: CHAT, message: '<script>alert(1)</script>',
  });
  assert.ok(!err.includes("<script>alert"), "message échappé");
  assert.ok(err.includes("&lt;script&gt;"));
});
