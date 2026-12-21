// Registre de révocation durable : tombstones sujet/client/famille/appareil
// consultés à chaque requête MCP + token + callback, fail-closed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { createApp } from "../src/app.js";
import { MemoryStore } from "../src/store.js";
import {
  applyRevocationEvent, isRevoked, revocationBlocks, revocationSubjectKey,
} from "../src/revocation.js";

const SECRET = "test-secret-0123456789-0123456789-abcd";
const BRIDGE_SECRET = "bridge-secret-0123456789-0123456789-ab";
const BASE = "https://quantum-mcp.example";
const HEADERS = { host: "quantum-mcp.example", "x-forwarded-proto": "https" };
const REDIRECT = "https://client.example/callback";
const b64url = (b) => Buffer.from(b).toString("base64url");
const decode = (t) => JSON.parse(Buffer.from(t.split(".")[0], "base64url").toString());
const signChat = (payload, secret = BRIDGE_SECRET) => {
  const body = b64url(JSON.stringify(payload));
  return `${body}.${b64url(createHmac("sha256", secret).update(body).digest())}`;
};

function makeApp(extra = {}) {
  const store = extra.store ?? new MemoryStore();
  const app = createApp({
    secret: SECRET, bridgeSecret: BRIDGE_SECRET, store,
    fetchImpl: async () => { throw new Error("no network in revocation tests"); },
    skillsIndex: [], ...extra, store,
  });
  return { app, store };
}
const postJson = (app, path, data, headers = {}) => app.handle({
  method: "POST", url: path,
  headers: { ...HEADERS, "content-type": "application/json", ...headers },
  body: JSON.stringify(data),
});
const postForm = (app, path, data) => app.handle({
  method: "POST", url: path,
  headers: { ...HEADERS, "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(data).toString(),
});

async function fullFlow(app, sub = "user-2") {
  const reg = await postJson(app, "/register", { redirect_uris: [REDIRECT] });
  const clientId = JSON.parse(reg.body).client_id;
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const qs = new URLSearchParams({
    response_type: "code", client_id: clientId, redirect_uri: REDIRECT,
    code_challenge: challenge, code_challenge_method: "S256", state: "s",
    scope: "quantum:ecosystem:read",
  }).toString();
  const auth = await app.handle({ method: "GET", url: `/authorize?${qs}`, headers: HEADERS });
  assert.equal(auth.status, 302, auth.body);
  const req = decode(new URL(auth.headers.location).searchParams.get("req"));
  const iat = Math.floor(Date.now() / 1000);
  const assertion = signChat({
    typ: "bridge_assertion", iss: "quantum-chat", aud: "quantum-mcp", sub,
    decision: "allow", scope: req.scope, client_id: req.client_id,
    redirect_uri: req.redirect_uri, state: req.state,
    code_challenge: req.code_challenge, code_challenge_method: "S256",
    resource: req.resource, callback: req.callback, req_jti: req.jti,
    iat, exp: iat + 120, jti: randomUUID(),
  });
  const cb = await postForm(app, "/bridge/callback", { assertion });
  assert.equal(cb.status, 302, cb.body);
  const code = new URL(cb.headers.location).searchParams.get("code");
  const tok = await postForm(app, "/token", {
    grant_type: "authorization_code", code, client_id: clientId,
    redirect_uri: REDIRECT, code_verifier: verifier,
  });
  assert.equal(tok.status, 200, tok.body);
  return { tokens: JSON.parse(tok.body), clientId };
}
const mcpPing = (app, token) => postJson(app, "/mcp",
  { jsonrpc: "2.0", id: 1, method: "ping" }, { authorization: `Bearer ${token}` });
function revokeEvent(overrides = {}, secret) {
  const iat = Math.floor(Date.now() / 1000);
  return signChat({
    typ: "revocation_event", iss: "quantum-chat", aud: "quantum-mcp",
    sub: "user-2", kind: "subject", event_id: randomUUID(), epoch: 1,
    iat, exp: iat + 120, jti: randomUUID(), ...overrides,
  }, secret);
}

test("unité: verdict tombstone, malformé = fail-closed, monotone + idempotent", async () => {
  assert.equal(revocationBlocks([null], 100), false);
  assert.equal(revocationBlocks([{ v: 1, kind: "subject", revokedBefore: 100 }], 100), true);
  assert.equal(revocationBlocks([{ v: 1, kind: "subject", revokedBefore: 100 }], 101), false);
  assert.equal(revocationBlocks([{ garbage: true }], 999999), true);
  assert.equal(revocationBlocks(["x"], 999999), true);
  const store = new MemoryStore();
  const ev = { kind: "subject", sub: "u1", event_id: "e1", epoch: 2, revoked_before: 500 };
  const r1 = await applyRevocationEvent(store, SECRET, ev, 600);
  assert.equal(r1.duplicate, false);
  const r2 = await applyRevocationEvent(store, SECRET, ev, 600);
  assert.equal(r2.duplicate, true);
  // Un événement plus ancien ne fait jamais reculer le tombstone.
  await applyRevocationEvent(store, SECRET,
    { kind: "subject", sub: "u1", event_id: "e2", epoch: 1, revoked_before: 100 }, 600);
  const record = await store.get(revocationSubjectKey(SECRET, "u1"));
  assert.equal(record.revokedBefore, 500);
  assert.equal(record.epoch, 2);
  assert.equal(await isRevoked(store, SECRET, { sub: "u1", authTimeSec: 500 }), true);
  assert.equal(await isRevoked(store, SECRET, { sub: "u1", authTimeSec: 501 }), false);
  assert.equal(await isRevoked(store, SECRET, { sub: "autre", authTimeSec: 1 }), false);
});

test("subject: MCP + refresh morts immédiatement après événement signé", async () => {
  const { app } = makeApp();
  const { tokens, clientId } = await fullFlow(app);
  assert.equal((await mcpPing(app, tokens.access_token)).status, 200);
  const res = await postForm(app, "/bridge/revoke", { assertion: revokeEvent() });
  assert.equal(res.status, 200, res.body);
  assert.equal(JSON.parse(res.body).applied, true);
  assert.equal((await mcpPing(app, tokens.access_token)).status, 401);
  const refresh = await postForm(app, "/token", {
    grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: clientId,
  });
  assert.equal(refresh.status, 400);
  assert.match(refresh.body, /révoqué/);
});

test("subject_client et family: ciblés, l'autre client survit", async () => {
  const { app } = makeApp();
  const a = await fullFlow(app);
  const b = await fullFlow(app);
  let res = await postForm(app, "/bridge/revoke",
    { assertion: revokeEvent({ kind: "subject_client", client_id: a.clientId }) });
  assert.equal(res.status, 200, res.body);
  assert.equal((await mcpPing(app, a.tokens.access_token)).status, 401);
  assert.equal((await mcpPing(app, b.tokens.access_token)).status, 200);
  const fid = decode(b.tokens.access_token).fid;
  res = await postForm(app, "/bridge/revoke",
    { assertion: revokeEvent({ kind: "family", fid }) });
  assert.equal(res.status, 200, res.body);
  assert.equal((await mcpPing(app, b.tokens.access_token)).status, 401);
});

test("device: pose le tombstone appareil Search existant", async () => {
  const { app, store } = makeApp();
  const res = await postForm(app, "/bridge/revoke",
    { assertion: revokeEvent({ kind: "device", device_id: "dev-123" }) });
  assert.equal(res.status, 200, res.body);
  assert.ok(await store.get("search-revoked:dev-123"));
});

test("événements invalides refusés: mauvaise signature, kind, champs manquants", async () => {
  const { app } = makeApp();
  const { tokens } = await fullFlow(app);
  for (const assertion of [
    revokeEvent({}, "mauvais-secret-0123456789-0123456789"),
    revokeEvent({ kind: "tout" }),
    revokeEvent({ kind: "family" }),
    revokeEvent({ kind: "device" }),
    revokeEvent({ revoked_before: "hier" }),
    "pas-un-jeton",
  ]) {
    const res = await postForm(app, "/bridge/revoke", { assertion });
    assert.equal(res.status, 400, res.body);
  }
  assert.equal((await mcpPing(app, tokens.access_token)).status, 200);
});

test("wiki.link_start: opérateur non configuré = fail-closed (pas tout le monde)", async () => {
  const { app } = makeApp();
  const health = JSON.parse((await app.handle(
    { method: "GET", url: "/healthz", headers: HEADERS })).body);
  assert.equal(health.wiki_link_operator_configured, false);
});

test("contrat Chat réel: POST /bridge/revocation {event} typ quantum_revocation_event, kind absent, exp 30 j", async () => {
  const { app } = makeApp();
  const { tokens } = await fullFlow(app);
  assert.equal((await mcpPing(app, tokens.access_token)).status, 200);
  const iat = Math.floor(Date.now() / 1000);
  // Exactement buildRevocationEvent de quantumIdentity.js (Chat déployé).
  const event = signChat({
    typ: "quantum_revocation_event", iss: "quantum-chat", aud: "quantum-mcp",
    event_id: "revocation:user-2:1", sub: "user-2", epoch: 1,
    reason: "account_deleted", iat, exp: iat + 30 * 24 * 3600,
    jti: "revocation:user-2:1",
  });
  const res = await postJson(app, "/bridge/revocation", { event },
    { "x-quantum-mcp-bridge": "1" });
  assert.equal(res.status, 200, res.body);
  const body = JSON.parse(res.body);
  assert.equal(body.applied, true);
  assert.equal(body.kind, "subject");
  assert.equal(body.epoch, 1);
  assert.equal((await mcpPing(app, tokens.access_token)).status, 401);
  // Rejeu outbox du même événement: duplicate, toujours 200 (Chat marque envoyé).
  const replay = await postJson(app, "/bridge/revocation", { event },
    { "x-quantum-mcp-bridge": "1" });
  assert.equal(replay.status, 200, replay.body);
  assert.equal(JSON.parse(replay.body).duplicate, true);
});
