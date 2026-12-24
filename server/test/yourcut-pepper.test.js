// Pepper dédié fail-closed (cycle19 agent-04, design cycle18 agent-14).
// Fixtures uniquement : aucune vraie valeur. Le câblage createApp ne doit
// JAMAIS retomber sur le secret principal ni sur le bridge : pepper
// absent, < 32, égal au secret ou égal au bridge = YourCut fermé
// (subject_hash_unavailable), aucun code d'appairage émis/consommé.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { createApp } from "../src/app.js";
import { createStore } from "../src/store.js";

const SECRET = "test-secret-0123456789-0123456789-abcd";
const BRIDGE = "bridge-secret-0123456789-0123456789-wxyz";
const PEPPER = "pepper-dedie-test-0123456789-0123456789";
const SUBJECT = "user-pepper";
const H = { host: "quantum-mcp.example", "x-forwarded-proto": "https",
  "content-type": "application/json" };
const b64 = (b) => Buffer.from(b).toString("base64url");
const hmac = (key) => createHmac("sha256", key)
  .update(`yourcut-subject-v1:${SUBJECT}`).digest("hex");

function makeApp(extra = {}, store = createStore({ storeMemory: true })) {
  return createApp({ secret: SECRET, bridgeSecret: BRIDGE, store,
    skillsIndex: [], env: {}, fetchImpl: async () => { throw new Error("offline"); },
    ...extra });
}
const post = (app, path, data, headers = {}) => app.handle({ method: "POST",
  url: path, headers: { ...H, ...headers }, body: JSON.stringify(data) });

async function tokenFor(app) {
  const reg = await post(app, "/register",
    { redirect_uris: ["https://client.example/callback"], client_name: "T" });
  const clientId = JSON.parse(reg.body).client_id;
  const verifier = b64(randomBytes(32));
  const challenge = b64(createHash("sha256").update(verifier).digest());
  const qs = new URLSearchParams({ response_type: "code", client_id: clientId,
    redirect_uri: "https://client.example/callback", code_challenge: challenge,
    code_challenge_method: "S256", state: "e",
    scope: "quantum:yourcut:read quantum:yourcut:write" }).toString();
  const auth = await app.handle({ method: "GET", url: `/authorize?${qs}`,
    headers: { host: H.host, "x-forwarded-proto": "https" } });
  const req = JSON.parse(Buffer.from(new URL(auth.headers.location)
    .searchParams.get("req").split(".")[0], "base64url").toString());
  const iat = Math.floor(Date.now() / 1000);
  const payload = { typ: "bridge_assertion", iss: "quantum-chat", aud: "quantum-mcp",
    sub: SUBJECT, decision: "allow",
    scope: "quantum:yourcut:read quantum:yourcut:write", client_id: req.client_id,
    redirect_uri: req.redirect_uri, state: req.state, code_challenge: req.code_challenge,
    code_challenge_method: "S256", resource: req.resource, callback: req.callback,
    req_jti: req.jti, iat, exp: iat + 120, jti: randomUUID() };
  const body = b64(JSON.stringify(payload));
  const assertion = `${body}.${b64(createHmac("sha256", BRIDGE).update(body).digest())}`;
  const cb = await app.handle({ method: "POST", url: "/bridge/callback",
    headers: { host: H.host, "x-forwarded-proto": "https",
      "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ assertion }).toString() });
  const code = new URL(cb.headers.location).searchParams.get("code");
  const tok = await app.handle({ method: "POST", url: "/token",
    headers: { host: H.host, "x-forwarded-proto": "https",
      "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code,
      client_id: clientId, redirect_uri: "https://client.example/callback",
      code_verifier: verifier, resource: "https://quantum-mcp.example/mcp" }).toString() });
  return JSON.parse(tok.body).access_token;
}
const mcp = async (app, token, name, args = {}) => JSON.parse((await post(app, "/mcp",
  { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
  { authorization: `Bearer ${token}` })).body);

for (const [label, extra] of [
  ["absent", {}],
  ["31 caractères", { yourcutPepper: "x".repeat(31) }],
  ["égal au secret principal", { yourcutPepper: SECRET }],
  ["égal au bridge", { yourcutPepper: BRIDGE }],
  ["non-chaîne", { yourcutPepper: 42 }],
]) {
  test(`pepper ${label} : fail-closed, aucun repli, aucun code émis`, async () => {
    const app = makeApp(extra);
    const token = await tokenFor(app);
    const pairing = await mcp(app, token, "yourcut.pairing_start");
    assert.ok(JSON.stringify(pairing).includes("subject_hash_unavailable"),
      JSON.stringify(pairing));
    assert.ok(!/[A-Z2-9]{4}-[A-Z2-9]{4}/.test(JSON.stringify(pairing)),
      "aucun code d'appairage émis");
    const status = await mcp(app, token, "yourcut.status");
    const sc = status.result.structuredContent;
    assert.equal(sc.subject_fingerprint, null);
    assert.equal(sc.device_linked, false);
  });
}

test("pepper dédié distinct : hash = HMAC(pepper), jamais HMAC(secret/bridge)", async () => {
  const app = makeApp({ yourcutPepper: PEPPER });
  const token = await tokenFor(app);
  const pairing = (await mcp(app, token, "yourcut.pairing_start"))
    .result.structuredContent;
  assert.ok(pairing.code);
  const claim = JSON.parse((await post(app, "/yourcut/pair/claim",
    { code: pairing.code, capabilities: ["project_list"] })).body);
  assert.equal(claim.subject_hash, hmac(PEPPER));
  assert.notEqual(claim.subject_hash, hmac(SECRET));
  assert.notEqual(claim.subject_hash, hmac(BRIDGE));
  const ok = await post(app, "/yourcut/device/subject-hash",
    { device_id: claim.device_id },
    { authorization: `Bearer ${claim.device_token}` });
  assert.equal(ok.status, 200, ok.body);
  assert.equal(JSON.parse(ok.body).subject_hash, hmac(PEPPER));
  const status = (await mcp(app, token, "yourcut.status")).result.structuredContent;
  assert.equal(status.subject_fingerprint, hmac(PEPPER).slice(0, 12));
  assert.ok(!JSON.stringify(status).includes(hmac(PEPPER)));
});

test("variable d'environnement dédiée lue (options.env), égale = fermée", async () => {
  const okApp = makeApp({ env: { QUANTUM_YOURCUT_PEPPER: PEPPER } });
  const okToken = await tokenFor(okApp);
  const pairing = (await mcp(okApp, okToken, "yourcut.pairing_start"))
    .result.structuredContent;
  assert.ok(pairing.code, JSON.stringify(pairing));
  const badApp = makeApp({ env: { QUANTUM_YOURCUT_PEPPER: SECRET } });
  const badToken = await tokenFor(badApp);
  const refused = await mcp(badApp, badToken, "yourcut.pairing_start");
  assert.ok(JSON.stringify(refused).includes("subject_hash_unavailable"));
});

test("bascule : code émis sous pepper, claim sans pepper refusé AVANT consommation, puis accepté", async () => {
  const store = createStore({ storeMemory: true });
  const appOn = makeApp({ yourcutPepper: PEPPER }, store);
  const token = await tokenFor(appOn);
  const pairing = (await mcp(appOn, token, "yourcut.pairing_start"))
    .result.structuredContent;
  const appOff = makeApp({}, store);
  const refused = await post(appOff, "/yourcut/pair/claim",
    { code: pairing.code, capabilities: ["project_list"] });
  assert.equal(refused.status, 400, refused.body);
  assert.ok(refused.body.includes("subject_hash_unavailable"), refused.body);
  // Code non consommé : le même code passe une fois le pepper revenu.
  const claim = JSON.parse((await post(appOn, "/yourcut/pair/claim",
    { code: pairing.code, capabilities: ["project_list"] })).body);
  assert.equal(claim.subject_hash, hmac(PEPPER));
  // Appareil lié, pepper ensuite absent : subject-hash refusé typé,
  // poll préserve avec relay_warning (rien servi).
  const hashOff = await post(appOff, "/yourcut/device/subject-hash",
    { device_id: claim.device_id },
    { authorization: `Bearer ${claim.device_token}` });
  assert.equal(hashOff.status, 400, hashOff.body);
  assert.ok(hashOff.body.includes("subject_hash_unavailable"), hashOff.body);
  const poll = JSON.parse((await post(appOff, "/yourcut/device/poll",
    { device_id: claim.device_id, capabilities: ["project_list"] },
    { authorization: `Bearer ${claim.device_token}` })).body);
  assert.equal(poll.relay_warning, "subject_hash_unavailable");
  assert.ok(!poll.command, "rien servi sans pepper");
});
