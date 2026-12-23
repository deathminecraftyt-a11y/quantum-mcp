// Intégration app.js de la liaison Wiki dédiée : wiki.link_start approuvé
// -> lien signé usage unique -> cookie HttpOnly -> page /wiki/link.
// Aucun réseau réel, aucun secret réel.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { createApp } from "../src/app.js";
import { MemoryStore } from "../src/store.js";

const SECRET = "test-secret-0123456789-0123456789-abcd";
const BRIDGE_SECRET = "bridge-secret-0123456789-0123456789";
const BASE = "https://quantum-mcp.example";
const HEADERS = { host: "quantum-mcp.example", "x-forwarded-proto": "https" };
const REDIRECT = "https://client.example/callback";
const ACCOUNT = "11111111-2222-4333-8444-555555555555";
const EMAIL = "quantum-mcp-ia@example.test";
const PASSWORD = "mot-de-passe-dedie-de-test-tres-long";

class FakeUpstashStore extends MemoryStore {
  kind = "upstash";
  durability = "shared";
}

const b64url = (b) => Buffer.from(b).toString("base64url");
const decodePayload = (token) => JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString());
function signLikeChat(payload) {
  const body = b64url(JSON.stringify(payload));
  return `${body}.${b64url(createHmac("sha256", BRIDGE_SECRET).update(body).digest())}`;
}

function makeApp({ role = "user", allowedRoles = "", rateLimits = undefined } = {}) {
  const store = new FakeUpstashStore();
  const calls = [];
  let seq = 0;
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, init });
    const reply = (status, data) => ({
      ok: status >= 200 && status < 300, status,
      headers: { get: () => null },
      json: async () => data,
      text: async () => JSON.stringify(data),
    });
    if (u.includes("/auth/v1/token?grant_type=password")) {
      const body = JSON.parse(init.body);
      if (body.email !== EMAIL || body.password !== PASSWORD) return reply(400, { error: "invalid_grant" });
      seq += 1;
      return reply(200, {
        access_token: `access-test-${seq}`, refresh_token: `refresh-test-${seq}`,
        expires_in: 3600, user: { id: ACCOUNT, email: EMAIL, app_metadata: {} },
      });
    }
    if (u.includes("/rest/v1/user_roles")) return reply(200, [{ role }]);
    if (u.includes("/auth/v1/logout")) return reply(204, null);
    if (u.includes("/auth/v1/token?grant_type=refresh_token")) {
      seq += 1;
      return reply(200, {
        access_token: `access-test-${seq}`, refresh_token: `refresh-test-${seq}`,
        expires_in: 3600, user: { id: ACCOUNT, email: EMAIL, app_metadata: {} },
      });
    }
    throw new Error(`unexpected fetch: ${u}`);
  };
  const app = createApp({
    secret: SECRET,
    bridgeSecret: BRIDGE_SECRET,
    store,
    fetchImpl,
    skillsIndex: [],
    rateLimits,
    wikiOperatorSubjects: ["user-2"],
    wikiLinkConfig: {
      supabaseUrl: "https://wiki-test.supabase.co",
      publishableKey: "sb_publishable_test",
      encryptionKey: randomBytes(32).toString("base64url"),
      keyId: "v1", previousKeys: {},
      dedicatedAccountId: "", dedicatedEmail: EMAIL, disabled: "", allowedRoles,
    },
  });
  return { app, store, calls };
}

const get = (app, path, headers = {}) =>
  app.handle({ method: "GET", url: path, headers: { ...HEADERS, ...headers } });
const postJson = (app, path, data, headers = {}) =>
  app.handle({ method: "POST", url: path, headers: { ...HEADERS, "content-type": "application/json", ...headers }, body: JSON.stringify(data) });
const postForm = (app, path, data, headers = {}) =>
  app.handle({
    method: "POST", url: path,
    headers: { ...HEADERS, "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(data).toString(),
  });

async function tokenFor(app) {
  const reg = await postJson(app, "/register", { redirect_uris: [REDIRECT], client_name: "Test" });
  assert.equal(reg.status, 201, reg.body);
  const clientId = JSON.parse(reg.body).client_id;
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const qs = new URLSearchParams({
    response_type: "code", client_id: clientId, redirect_uri: REDIRECT,
    code_challenge: challenge, code_challenge_method: "S256", state: "etat-123",
    scope: "quantum:wiki:write",
  }).toString();
  const auth = await get(app, `/authorize?${qs}`);
  assert.equal(auth.status, 302, auth.body);
  const reqPayload = decodePayload(new URL(auth.headers.location).searchParams.get("req"));
  const iat = Math.floor(Date.now() / 1000);
  const assertion = signLikeChat({
    typ: "bridge_assertion", iss: "quantum-chat", aud: "quantum-mcp", sub: "user-2",
    decision: "allow", scope: reqPayload.scope, client_id: reqPayload.client_id,
    redirect_uri: reqPayload.redirect_uri, state: reqPayload.state,
    code_challenge: reqPayload.code_challenge, code_challenge_method: "S256",
    resource: reqPayload.resource, callback: reqPayload.callback,
    req_jti: reqPayload.jti, iat, exp: iat + 120, jti: randomUUID(),
  });
  const callback = await postForm(app, "/bridge/callback", { assertion });
  assert.equal(callback.status, 302, callback.body);
  const code = new URL(callback.headers.location).searchParams.get("code");
  const tokenRes = await postForm(app, "/token", {
    grant_type: "authorization_code", code, client_id: clientId,
    redirect_uri: REDIRECT, code_verifier: verifier,
  });
  assert.equal(tokenRes.status, 200, tokenRes.body);
  return JSON.parse(tokenRes.body).access_token;
}

const callTool = async (app, token, name, args) => {
  // wiki.link_start est sensible : élicitation exacte obligatoire
  // (fail-closed sans _meta, audit 2026-12-23). approved=false reste
  // sans canal pour prouver le refus.
  const meta = args?.approved === true
    ? { _meta: { "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } } } }
    : {};
  const call = async (params) => {
    const res = await postJson(app, "/mcp",
      { jsonrpc: "2.0", id: 1, method: "tools/call", params },
      { authorization: `Bearer ${token}` });
    assert.equal(res.status, 200, res.body);
    return JSON.parse(res.body).result;
  };
  const first = await call({ name, arguments: args, ...meta });
  if (first?.resultType !== "input_required") return first;
  return call({ name, arguments: args, ...meta,
    requestState: first.requestState,
    inputResponses: { quantum_approval: { action: "accept",
      content: { decision: "accept_once" } } } });
};
const hidden = (html, name) =>
  new RegExp(`name="${name}" value="([^"]+)"`).exec(html)?.[1];

test("wiki.link_start -> page opérateur -> liaison chiffrée -> déliaison", async () => {
  const { app, store } = makeApp();
  const health = JSON.parse((await get(app, "/healthz")).body);
  assert.equal(health.ok, true);
  assert.equal(health.store, "upstash");
  assert.equal(health.store_durability, "shared");
  assert.equal(health.wiki_link_configured, true);

  // Page directe sans cookie opérateur : refusée, aucun formulaire mot de passe.
  const direct = await get(app, "/wiki/link");
  assert.equal(direct.status, 401);
  assert.ok(!direct.body.includes('type="password"'));

  const token = await tokenFor(app);
  const refused = await callTool(app, token, "wiki.link_start", { approved: false });
  assert.equal(refused.isError, true);
  assert.equal(refused.structuredContent.error.code, "approval_channel_required"); // fail-closed sans élicitation

  const started = await callTool(app, token, "wiki.link_start", { approved: true });
  assert.equal(started.isError, false, JSON.stringify(started));
  assert.equal(started.structuredContent.linked, false);
  const startUrl = new URL(started.structuredContent.link_url);
  assert.equal(startUrl.origin, BASE);
  assert.equal(startUrl.pathname, "/wiki/link");

  const opened = await get(app, `${startUrl.pathname}${startUrl.search}`);
  // Formulaire rendu directement (pas de redirection dépendante du cookie,
  // bug mobile 2026-12-20) + cookie Lax renvoyé en navigation top-level.
  assert.equal(opened.status, 200, opened.body);
  assert.ok(opened.body.includes('type="password"'));
  assert.ok(hidden(opened.body, "operator_session"));
  assert.match(opened.headers["set-cookie"], /HttpOnly/);
  assert.match(opened.headers["set-cookie"], /SameSite=Lax/);
  assert.match(opened.headers["set-cookie"], /Secure/);
  const cookie = opened.headers["set-cookie"].split(";")[0];

  // Ouverture idempotente avant liaison : prefetch/double ouverture mobile
  // ne doivent pas brûler le lien (bug 2026-12-20).
  const replay = await get(app, `${startUrl.pathname}${startUrl.search}`);
  assert.equal(replay.status, 200, replay.body);

  const page = await get(app, "/wiki/link", { cookie });
  assert.equal(page.status, 200, page.body);
  assert.ok(page.body.includes('type="password"'));
  const form = {
    csrf_token: hidden(page.body, "csrf_token"),
    signed_state: hidden(page.body, "signed_state"),
    email: EMAIL, password: PASSWORD,
  };
  assert.ok(form.csrf_token && form.signed_state);

  const wrongOrigin = await postForm(app, "/wiki/link", form,
    { cookie, origin: "https://evil.example" });
  assert.equal(wrongOrigin.status, 403);

  const linked = await postForm(app, "/wiki/link", form, { cookie, origin: BASE });
  assert.equal(linked.status, 200, linked.body);
  assert.match(linked.body, /Compte Wiki-AI lié/);
  assert.ok(!linked.body.includes(PASSWORD));
  const record = await store.get("wiki-link:v1:record");
  assert.equal(record.status, "linked");
  assert.equal(record.accountId, ACCOUNT);
  assert.ok(record.ciphertext && !JSON.stringify(record).includes(PASSWORD));
  assert.ok(!JSON.stringify(record).includes("refresh-test-"));

  // Après liaison réussie, le lien de départ est révoqué.
  const replayAfterLink = await get(app, `${startUrl.pathname}${startUrl.search}`);
  assert.equal(replayAfterLink.status, 401);

  // Déliaison via la même session opérateur.
  const unlinkPage = await get(app, "/wiki/link", { cookie });
  assert.equal(unlinkPage.status, 200, unlinkPage.body);
  const unlinked = await postForm(app, "/wiki/unlink", {
    csrf_token: hidden(unlinkPage.body, "csrf_token"),
    signed_state: hidden(unlinkPage.body, "signed_state"),
    confirm: "1",
  }, { cookie, origin: BASE });
  assert.equal(unlinked.status, 200, unlinked.body);
  assert.match(unlinked.body, /délié/);
  const tombstone = await store.get("wiki-link:v1:record");
  assert.equal(tombstone.status, "revoked");
  assert.equal(tombstone.ciphertext, null);
});

test("rôle Wiki admin sans autorisation serveur : liaison refusée, rien stocké", async () => {
  const { app, store } = makeApp({ role: "admin" });
  const token = await tokenFor(app);
  const started = await callTool(app, token, "wiki.link_start", { approved: true });
  const startUrl = new URL(started.structuredContent.link_url);
  const opened = await get(app, `${startUrl.pathname}${startUrl.search}`);
  const cookie = opened.headers["set-cookie"].split(";")[0];
  const page = await get(app, "/wiki/link", { cookie });
  const res = await postForm(app, "/wiki/link", {
    csrf_token: hidden(page.body, "csrf_token"),
    signed_state: hidden(page.body, "signed_state"),
    email: EMAIL, password: PASSWORD,
  }, { cookie, origin: BASE });
  assert.equal(res.status, 400, res.body);
  assert.match(res.body, /rôle du compte Wiki-AI non confirmé/);
  assert.equal(await store.get("wiki-link:v1:record"), null);
});

test("sans configuration Wiki : health honnête et page fail-closed", async () => {
  const app = createApp({
    secret: SECRET, bridgeSecret: BRIDGE_SECRET, storeMemory: true,
    fetchImpl: async () => { throw new Error("offline"); }, skillsIndex: [],
    env: {},
  });
  const health = JSON.parse((await get(app, "/healthz")).body);
  assert.equal(health.wiki_link_configured, false);
  const page = await get(app, "/wiki/link");
  assert.equal(page.status, 503);
  assert.ok(!page.body.includes('type="password"'));
});

test("rôles admin et moderator explicitement autorisés : liaison acceptée", async () => {
  for (const role of ["admin", "moderator"]) {
    const { app, store } = makeApp({ role, allowedRoles: "user,moderator,admin" });
    const token = await tokenFor(app);
    const started = await callTool(app, token, "wiki.link_start", { approved: true });
    const startUrl = new URL(started.structuredContent.link_url);
    const opened = await get(app, `${startUrl.pathname}${startUrl.search}`);
    const cookie = opened.headers["set-cookie"].split(";")[0];
    const page = await get(app, "/wiki/link", { cookie });
    assert.ok(page.body.includes(`value="${EMAIL}"`), "e-mail autorisé prérempli");
    const res = await postForm(app, "/wiki/link", {
      csrf_token: hidden(page.body, "csrf_token"),
      signed_state: hidden(page.body, "signed_state"),
      email: EMAIL, password: PASSWORD,
    }, { cookie, origin: BASE });
    assert.equal(res.status, 200, `${role}: ${res.body}`);
    assert.match(res.body, /Compte Wiki-AI lié/);
    assert.equal((await store.get("wiki-link:v1:record")).status, "linked");
  }
});

test("rôle service_role toujours refusé même si admin autorisé", async () => {
  const { app, store } = makeApp({ role: "service_role", allowedRoles: "user,moderator,admin" });
  const token = await tokenFor(app);
  const started = await callTool(app, token, "wiki.link_start", { approved: true });
  const startUrl = new URL(started.structuredContent.link_url);
  const opened = await get(app, `${startUrl.pathname}${startUrl.search}`);
  const cookie = opened.headers["set-cookie"].split(";")[0];
  const page = await get(app, "/wiki/link", { cookie });
  const res = await postForm(app, "/wiki/link", {
    csrf_token: hidden(page.body, "csrf_token"),
    signed_state: hidden(page.body, "signed_state"),
    email: EMAIL, password: PASSWORD,
  }, { cookie, origin: BASE });
  assert.equal(res.status, 400, res.body);
  assert.equal(await store.get("wiki-link:v1:record"), null);
});

test("rate-limit liaison: seau IP épuisé ne bloque pas le lien signé valide (bug 2026-12-20)", async () => {
  const { app } = makeApp({
    rateLimits: {
      wikiLinkGet: { limit: 3, windowSec: 600 },
      wikiLinkPost: { limit: 1, windowSec: 600 },
    },
  });
  // Liens invalides: limités par IP, 429 en page HTML (jamais JSON brut).
  for (let i = 0; i < 3; i += 1) {
    assert.equal((await get(app, "/wiki/link?start=invalide")).status, 401);
  }
  const blocked = await get(app, "/wiki/link?start=invalide");
  assert.equal(blocked.status, 429);
  assert.match(blocked.headers["content-type"], /text\/html/);
  assert.match(blocked.body, /Trop de requêtes/);
  assert.ok(blocked.headers["retry-after"]);

  // Le lien signé de l'opérateur a son propre seau par sujet: il s'ouvre
  // malgré le seau IP épuisé, en double ouverture (prefetch + réel).
  const token = await tokenFor(app);
  const started = await callTool(app, token, "wiki.link_start", { approved: true });
  const startUrl = new URL(started.structuredContent.link_url);
  const opened = await get(app, `${startUrl.pathname}${startUrl.search}`);
  assert.equal(opened.status, 200, opened.body);
  const replay = await get(app, `${startUrl.pathname}${startUrl.search}`);
  assert.equal(replay.status, 200, replay.body);
  const cookie = opened.headers["set-cookie"].split(";")[0];
  const page = await get(app, "/wiki/link", { cookie });
  assert.equal(page.status, 200, page.body);
  assert.ok(page.body.includes('type="password"'));
});

test("mobile: cookie de session perdu, liaison via session signée du formulaire (bug 2026-12-20)", async () => {
  const { app, store } = makeApp();
  const token = await tokenFor(app);
  const started = await callTool(app, token, "wiki.link_start", { approved: true });
  const startUrl = new URL(started.structuredContent.link_url);
  // Ouverture depuis l'app de chat : le navigateur mobile ne renvoie pas
  // le cookie ensuite. Le formulaire direct + operator_session suffisent.
  const opened = await get(app, `${startUrl.pathname}${startUrl.search}`);
  assert.equal(opened.status, 200, opened.body);
  assert.match(opened.headers["set-cookie"], /SameSite=Lax/);
  const form = {
    csrf_token: hidden(opened.body, "csrf_token"),
    signed_state: hidden(opened.body, "signed_state"),
    operator_session: hidden(opened.body, "operator_session"),
    email: EMAIL, password: PASSWORD,
  };
  assert.ok(form.csrf_token && form.signed_state && form.operator_session);
  // Sans cookie, Origin "null" (webview mobile) : liaison acceptée.
  const linked = await postForm(app, "/wiki/link", form, { origin: "null" });
  assert.equal(linked.status, 200, linked.body);
  assert.match(linked.body, /Compte Wiki-AI lié/);
  assert.equal((await store.get("wiki-link:v1:record")).status, "linked");
  // Session inventée sans cookie : toujours refusée.
  const forged = await postForm(app, "/wiki/link",
    { ...form, operator_session: "invalide" }, { origin: BASE });
  assert.equal(forged.status, 401);
});
