// Drapeau pause dispatch YourCut, voie B (cycle20 agent-04, protocole
// cycle19 agent-14 §3). Fixtures uniquement, aucune vraie valeur.
// Contrat : QUANTUM_YOURCUT_DISPATCH_PAUSED="1" (exact) refuse tout
// nouveau dispatch (dispatch_paused, retryable, rien en file) pendant
// que poll, résultat, subject-hash et appairage continuent, pour
// drainer la file (600 s) avant la bascule pepper.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { createApp } from "../src/app.js";
import { createStore } from "../src/store.js";
import { createYourcutDeviceService } from "../src/yourcut-device.js";

const SECRET = "test-secret-0123456789-0123456789-abcd";
const BRIDGE = "bridge-secret-0123456789-0123456789-wxyz";
const PEPPER = "pepper-dedie-test-0123456789-0123456789";
const SUBJECT = "user-pause";
const READ = ["quantum:yourcut:read"];
const H = { host: "quantum-mcp.example", "x-forwarded-proto": "https",
  "content-type": "application/json" };
const b64 = (b) => Buffer.from(b).toString("base64url");

async function linkedService({ store, pepper = PEPPER, paused = false, now } = {}) {
  const svc = createYourcutDeviceService({ store, subjectPepper: pepper,
    dispatchPaused: paused, ...(now ? { now } : {}) });
  const pairing = await svc.pairingStart(SUBJECT);
  const claim = await svc.pairingClaim(pairing.code,
    { deviceName: "YC test", capabilities: ["project_list"] });
  const device = await svc.authenticateDevice(claim.device_id, claim.device_token);
  return { svc, claim, device };
}
const dispatchRead = (svc) => svc.dispatch(SUBJECT, "yourcut.project_list", {},
  { waitMs: 0, grantedScopes: READ });

test("pause active : dispatch refusé typé retryable, rien en file, appairage et subject-hash ouverts", async () => {
  const store = createStore({ storeMemory: true });
  const { svc, device } = await linkedService({ store, paused: true });
  await assert.rejects(dispatchRead(svc), (e) => {
    assert.equal(e.code, "dispatch_paused");
    assert.equal(e.retryable, true);
    assert.equal(e.safe, true);
    assert.ok(!e.message.includes(PEPPER));
    return true;
  });
  const poll = await svc.poll(device, {});
  assert.equal(poll.status, "idle");
  assert.equal(poll.command, null, "rien mis en file pendant la pause");
  // Inchangés pendant la pause (protocole §3) : subject-hash + appairage.
  const hash = await svc.subjectHash(device);
  assert.match(hash.subject_hash, /^[0-9a-f]{64}$/);
  const pairing = await svc.pairingStart(SUBJECT);
  assert.ok(pairing.code);
});

test("pending pré-pause : servie au poll puis done pendant la pause, nouveau dispatch refusé", async () => {
  let nowMs = Date.now();
  const now = () => nowMs;
  const store = createStore({ storeMemory: true, now });
  const open = await linkedService({ store, now });
  const pending = await dispatchRead(open.svc);
  assert.equal(pending.status, "pending");
  // Même store, même pepper, pause posée (nouvelle instance = redéploiement).
  const pausedSvc = createYourcutDeviceService({ store, subjectPepper: PEPPER,
    dispatchPaused: true, now });
  // Double poll +5 s (combiné) : 1er poll horodate, 2e vérification sert.
  const first = await pausedSvc.poll(open.device, {});
  assert.equal(first.command, null);
  assert.equal(first.verification_pending, true);
  nowMs += 5_000;
  const poll = await pausedSvc.poll(open.device, {});
  assert.equal(poll.command.command_id, pending.command_id);
  await pausedSvc.reportResult(open.device, pending.command_id,
    { ok: true, result: { projects: [], total: 0 } });
  const status = await pausedSvc.commandStatus(SUBJECT, pending.command_id);
  assert.equal(status.status, "done");
  await assert.rejects(dispatchRead(pausedSvc),
    (e) => e.code === "dispatch_paused" && e.retryable === true);
});

test("retrait du drapeau (nouvelle instance) : dispatch de nouveau accepté, pending préservée", async () => {
  let nowMs = Date.now();
  const now = () => nowMs;
  const store = createStore({ storeMemory: true, now });
  const open = await linkedService({ store, now });
  const pending = await dispatchRead(open.svc);
  const pausedSvc = createYourcutDeviceService({ store, subjectPepper: PEPPER,
    dispatchPaused: true, now });
  await assert.rejects(dispatchRead(pausedSvc), (e) => e.code === "dispatch_paused");
  const reopened = createYourcutDeviceService({ store, subjectPepper: PEPPER,
    dispatchPaused: false, now });
  const second = await dispatchRead(reopened);
  assert.equal(second.status, "pending");
  const first = await reopened.poll(open.device, {});
  assert.equal(first.command, null);
  assert.equal(first.verification_pending, true);
  nowMs += 5_000;
  const poll = await reopened.poll(open.device, {});
  assert.equal(poll.command.command_id, pending.command_id,
    "la pending d'avant pause n'a pas été perdue");
});

// ---- Câblage createApp / variable d'environnement ----
function makeApp(extra = {}, store = createStore({ storeMemory: true })) {
  return createApp({ secret: SECRET, bridgeSecret: BRIDGE, store,
    skillsIndex: [], env: {}, yourcutPepper: PEPPER,
    fetchImpl: async () => { throw new Error("offline"); }, ...extra });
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
const mcpDispatch = async (app, token) => JSON.parse((await post(app, "/mcp",
  { jsonrpc: "2.0", id: 1, method: "tools/call",
    params: { name: "yourcut.project_list", arguments: {} } },
  { authorization: `Bearer ${token}` })).body);

test("variable exacte \"1\" seule active la pause (MCP, aucun appareil lié)", async () => {
  for (const value of ["1", "0", "true", "01", " 1", "1 ", "", 1, true]) {
    const app = makeApp({ env: { QUANTUM_YOURCUT_DISPATCH_PAUSED: value } });
    const token = await tokenFor(app);
    const res = await mcpDispatch(app, token);
    const sc = res.result.structuredContent;
    if (value === "1") {
      assert.equal(res.result.isError, true, JSON.stringify(res));
      assert.equal(sc.error.code, "dispatch_paused");
      assert.equal(sc.error.retryable, true);
    } else {
      // Pas de pause : le dispatch va jusqu'au contrôle d'appareil.
      assert.equal(sc.status, "device_not_linked",
        `valeur ${JSON.stringify(value)} : ${JSON.stringify(res)}`);
    }
  }
  const absent = makeApp();
  const absentRes = await mcpDispatch(absent, await tokenFor(absent));
  assert.equal(absentRes.result.structuredContent.status, "device_not_linked");
});

test("env capturé à la construction : muter la variable ne bascule pas l'instance en cours", async () => {
  // Poser la variable sur une instance déjà construite (code déjà servi)
  // ne pause rien : il faut une nouvelle instance, donc un
  // redémarrage/redéploiement. Même chose pour la lever.
  const env = { QUANTUM_YOURCUT_DISPATCH_PAUSED: "" };
  const app = makeApp({ env });
  const token = await tokenFor(app);
  env.QUANTUM_YOURCUT_DISPATCH_PAUSED = "1";
  const stillOpen = await mcpDispatch(app, token);
  assert.equal(stillOpen.result.structuredContent.status, "device_not_linked",
    "instance en cours insensible à la mutation d'env");
  const redeployed = makeApp({ env });
  const paused = await mcpDispatch(redeployed, await tokenFor(redeployed));
  assert.equal(paused.result.structuredContent.error.code, "dispatch_paused");

  const envPaused = { QUANTUM_YOURCUT_DISPATCH_PAUSED: "1" };
  const appPaused = makeApp({ env: envPaused });
  const tokenPaused = await tokenFor(appPaused);
  envPaused.QUANTUM_YOURCUT_DISPATCH_PAUSED = "";
  const stillPaused = await mcpDispatch(appPaused, tokenPaused);
  assert.equal(stillPaused.result.structuredContent.error.code, "dispatch_paused",
    "lever la variable sans redéployer ne rouvre rien");
});

test("pause déployée EN MÊME TEMPS que le pepper : trop tard, la pending pré-bascule meurt mismatch", async () => {
  const store = createStore({ storeMemory: true });
  // Ancien régime : pepper = secret principal (fixture), pas de drapeau.
  const old = await linkedService({ store, pepper: SECRET });
  const pending = await dispatchRead(old.svc);
  // Bascule simultanée pepper dédié + pause : la pause ne protège pas
  // rétroactivement une commande déjà en file sous l'ancien pepper.
  const switched = createYourcutDeviceService({ store, subjectPepper: PEPPER,
    dispatchPaused: true });
  const poll = await switched.poll(old.device, {});
  assert.equal(poll.command, null);
  const status = await switched.commandStatus(SUBJECT, pending.command_id);
  assert.equal(status.status, "failed");
  assert.equal(status.error.code, "subject_hash_mismatch");
});

test("voie B complète simulée : pause sous ancien pepper, 601 s, bascule pepper, réouverture", async () => {
  let nowMs = Date.now();
  const now = () => nowMs;
  const store = createStore({ storeMemory: true, now });
  const old = await linkedService({ store, pepper: SECRET, now });
  const pending = await dispatchRead(old.svc);
  // T0 : drapeau déployé AVANT la bascule pepper, ancien pepper encore servi.
  const draining = createYourcutDeviceService({ store, subjectPepper: SECRET,
    dispatchPaused: true, now });
  await assert.rejects(dispatchRead(draining), (e) => e.code === "dispatch_paused");
  // Drainage temporel : passé dispatch + 600 s, la pending est expirée,
  // pas tuée par le changement de pepper.
  nowMs += 601_000;
  const pollExpired = await draining.poll(old.device, {});
  assert.equal(pollExpired.command, null);
  const expired = await draining.commandStatus(SUBJECT, pending.command_id);
  assert.equal(expired.status, "failed");
  assert.equal(expired.error.code, "command_expired");
  // Bascule pepper pause encore active, puis levée (nouvelle instance).
  const switchedPaused = createYourcutDeviceService({ store, subjectPepper: PEPPER,
    dispatchPaused: true, now });
  await assert.rejects(dispatchRead(switchedPaused),
    (e) => e.code === "dispatch_paused");
  const hash = await switchedPaused.subjectHash(old.device);
  assert.match(hash.subject_hash, /^[0-9a-f]{64}$/);
  const reopened = createYourcutDeviceService({ store, subjectPepper: PEPPER,
    dispatchPaused: false, now });
  const fresh = await dispatchRead(reopened);
  assert.equal(fresh.status, "pending");
  const first = await reopened.poll(old.device, {});
  assert.equal(first.command, null);
  assert.equal(first.verification_pending, true);
  nowMs += 5_000;
  const poll = await reopened.poll(old.device, {});
  assert.equal(poll.command.command_id, fresh.command_id);
  assert.equal(poll.command.subject_hash, hash.subject_hash,
    "nouveau dispatch lié au nouveau pepper");
});
