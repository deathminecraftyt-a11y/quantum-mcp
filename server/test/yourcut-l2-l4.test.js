// L2 amont (scopes/sujet/expiration par commande) + L4 honnêteté
// (status dégradé, RENDER_TOOLS exact, erreurs relais typées, guide
// enhanced régénéré). Aucun réseau, aucun opt-in write tranché.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { createYourcutDeviceService, filterGrantedScopes } from "../src/yourcut-device.js";
import { createStore } from "../src/store.js";
import { runTool } from "../src/tools.js";
import { GUIDE, GUIDE_VERSION, PARITY } from "../src/guide.js";
import { YOURCUT_APPROVAL } from "../src/yourcut-tools.js";

const PEPPER = "pepper-test-0123456789-0123456789-abcd";
const READ = ["quantum:yourcut:read"];
const WRITE = ["quantum:yourcut:read", "quantum:yourcut:write"];

async function pairedSvc({ now } = {}) {
  const store = createStore({ storeMemory: true });
  const svc = createYourcutDeviceService({ store, subjectPepper: PEPPER, ...(now ? { now } : {}) });
  const pairing = await svc.pairingStart("user-a");
  const claim = await svc.pairingClaim(pairing.code,
    { deviceName: "YC", capabilities: ["project_list", "clip_split"] });
  const device = await svc.authenticateDevice(claim.device_id, claim.device_token);
  return { store, svc, claim, device };
}

test("L2 claim/subject-hash : HMAC salé, stable, jamais sha256(sujet)", async () => {
  const { svc, claim, device } = await pairedSvc();
  const expected = createHmac("sha256", PEPPER)
    .update("yourcut-subject-v1:user-a").digest("hex");
  assert.equal(claim.subject_hash, expected);
  assert.notEqual(claim.subject_hash,
    createHash("sha256").update("user-a").digest("hex"));
  assert.equal(claim.subject_fingerprint, expected.slice(0, 12));
  const again = await svc.subjectHash(device);
  assert.equal(again.subject_hash, expected);
  assert.equal(again.device_id, claim.device_id);
  const status = await svc.deviceStatus("user-a");
  assert.equal(status.subject_fingerprint, expected.slice(0, 12));
  assert.ok(!JSON.stringify(status).includes(expected), "hash complet absent du statut compte");
  // Autre compte = autre hash ; appareil révoqué = refus typé.
  const pairingB = await svc.pairingStart("user-b");
  const claimB = await svc.pairingClaim(pairingB.code, { capabilities: ["project_list"] });
  assert.notEqual(claimB.subject_hash, expected);
  await svc.revokeSelf(device);
  await assert.rejects(svc.subjectHash(device), (e) => e.code === "unauthorized");
});

test("L2 dispatch/poll : scopes filtrés, expiration +600, refus sans scope", async () => {
  const { svc, claim, device } = await pairedSvc();
  assert.deepEqual(filterGrantedScopes(["quantum:full", "quantum:wiki:write", "quantum:full"]),
    ["quantum:full"]);
  await assert.rejects(
    svc.dispatch("user-a", "yourcut.project_list", {}, { waitMs: 0, grantedScopes: [] }),
    (e) => e.code === "insufficient_scope" && e.details.missing_scope === "quantum:yourcut:read");
  await assert.rejects(
    svc.dispatch("user-a", "yourcut.clip_split", {}, { waitMs: 0, grantedScopes: READ }),
    (e) => e.code === "insufficient_scope" && e.details.missing_scope === "quantum:yourcut:write");
  const before = Math.floor(Date.now() / 1000);
  const pending = await svc.dispatch("user-a", "yourcut.project_list", {},
    { waitMs: 0, grantedScopes: [...READ, "quantum:chat:read", "quantum:yourcut:read"] });
  const poll = await svc.poll(device, {});
  assert.deepEqual(poll.command.granted_scopes, READ);
  assert.equal(poll.command.subject_hash, claim.subject_hash);
  assert.ok(poll.command.expires_at >= before + 600 && poll.command.expires_at <= before + 602);
  assert.equal(poll.command.command_id, pending.command_id);
  // quantum:full couvre l'écriture, transporté tel quel.
  await svc.dispatch("user-a", "yourcut.clip_split", {},
    { waitMs: 0, grantedScopes: ["quantum:full"] });
  const poll2 = await svc.poll(device, {});
  assert.deepEqual(poll2.command.granted_scopes, ["quantum:full"]);
});

test("L2 expiration : commande périmée jamais servie, command_expired", async () => {
  let t = Date.parse("2026-12-23T00:00:00Z");
  const { svc, device } = await pairedSvc({ now: () => t });
  const pending = await svc.dispatch("user-a", "yourcut.project_list", {},
    { waitMs: 0, grantedScopes: READ });
  t += 601_000;
  const poll = await svc.poll(device, {});
  assert.equal(poll.command, null);
  const st = await svc.commandStatus("user-a", pending.command_id);
  assert.equal(st.status, "failed");
  assert.equal(st.error.code, "command_expired");
});

test("L2 pré-patch : lecture servie legacy read-only, write non servie ni purgée", async () => {
  const { store, svc, claim, device } = await pairedSvc();
  const mk = async (id, tool, action) => {
    await store.set(`yourcut-command:${id}`, {
      commandId: id, deviceId: claim.device_id, subject: "user-a",
      action, tool, args: {}, status: "pending", result: null,
    }, 3600);
  };
  await mk("yccmd_legacy_write", "yourcut.clip_split", "clip_split");
  await mk("yccmd_legacy_read", "yourcut.project_list", "project_list");
  await store.set(`yourcut-queue:${claim.device_id}`,
    ["yccmd_legacy_write", "yccmd_legacy_read"], 3600);
  const poll = await svc.poll(device, {});
  assert.equal(poll.command.command_id, "yccmd_legacy_read");
  assert.deepEqual(poll.command.granted_scopes, READ);
  assert.equal(poll.command.subject_hash, claim.subject_hash);
  const write = await svc.commandStatus("user-a", "yccmd_legacy_write");
  assert.equal(write.status, "pending"); // ni servie, ni expirée/purgée : décision en attente
});

test("L4 status/capabilities honnêtes : dégradé, hors ligne, en ligne, relais down", async () => {
  const noRelay = await runTool("yourcut.status", {}, { subject: "u", scopes: READ });
  assert.equal(noRelay.status, "degraded");
  assert.equal(noRelay.relay_available, false);
  assert.equal(noRelay.wired_tools, 92);
  assert.match(noRelay.note, /appairage est impossible/);
  assert.doesNotMatch(noRelay.note, /pairing_start/);

  const offline = { yourcutDevice: { deviceStatus: async () => ({
    device_linked: true, subject_fingerprint: "a".repeat(12),
    devices: [{ device_id: "d1", online: false, capabilities: ["project_list", "shell"] }],
  }) } };
  const st = await runTool("yourcut.status", {}, { subject: "u", scopes: READ, ...offline });
  assert.equal(st.status, "degraded");
  assert.equal(st.relay_available, true);
  assert.equal(st.devices_online, 0);
  assert.equal(st.announced_tools, 1);
  assert.match(st.note, /hors ligne/);

  const online = { yourcutDevice: { deviceStatus: async () => ({
    device_linked: true, devices: [{ device_id: "d1", online: true, capabilities: ["project_list"] }],
  }) } };
  const ok = await runTool("yourcut.status", {}, { subject: "u", scopes: READ, ...online });
  assert.equal(ok.status, "ok");
  assert.equal(ok.announced_tools, 1);

  const down = { yourcutDevice: { deviceStatus: async () => { throw new Error("boom interne"); } } };
  for (const name of ["yourcut.status", "yourcut.capabilities", "yourcut.device_status"]) {
    const r = await runTool(name, {}, { subject: "u", scopes: READ, ...down });
    assert.equal(r.error.code, "relay_unavailable", name);
    assert.equal(r.error.safe, true);
    assert.equal(r.error.retryable, true);
    assert.ok(!JSON.stringify(r).includes("boom interne"), name);
  }
  const caps = await runTool("yourcut.capabilities", {}, { subject: "u", scopes: READ, ...online });
  assert.equal(new Set(caps.hard_blocks).size, caps.hard_blocks.length);
  assert.equal(caps.announced_tools, 1);
});

test("L4 RENDER_TOOLS exact : 3 rendus annotés, export_preview non", async () => {
  const ctx = { subject: "u", scopes: WRITE,
    clientApproval: { source: "mcp_elicitation", decision: "accept_once" },
    yourcutDevice: {
      deviceStatus: async () => ({ device_linked: true, devices: [] }),
      dispatch: async () => ({ status: "pending", command_id: "c1" }),
      commandStatus: async (s, id) => ({ status: "done", command_id: id, tool: id, result: {} }),
    } };
  for (const name of ["yourcut.render_create", "yourcut.render_batch_create",
                      "yourcut.template_render_create"]) {
    const r = await runTool(name, {}, ctx).catch((e) => e);
    assert.equal(r.transitions_not_applied, true, name);
    const st = await runTool("yourcut.command_status", { command_id: name }, ctx);
    assert.equal(st.transitions_not_applied, true, name);
  }
  const prev = await runTool("yourcut.export_preview", {}, ctx);
  assert.equal(prev.transitions_not_applied, undefined);
});

test("guide v1.52.0 : enhanced régénéré, honnêteté matrice/cloud/geq", () => {
  assert.equal(GUIDE_VERSION, "1.52.0");
  const line = GUIDE.workflows.yourcut_montage
    .find((l) => l.startsWith("Renforcé (enhanced"));
  const enhanced = Object.entries(YOURCUT_APPROVAL)
    .filter(([, v]) => v === "enhanced").map(([n]) => n.slice(8)).sort();
  assert.equal(enhanced.length, 30);
  for (const n of enhanced) assert.ok(line.includes(n), n);
  assert.ok(!line.split("Plan (")[0].includes("project_snapshot"));
  assert.match(PARITY.etat_reel, /waiting_pairing/);
  assert.match(PARITY.etat_reel, /motifs geq déclarés/);
  assert.match(PARITY.etat_reel, /574\/1320/);
  assert.ok(!PARITY.etat_reel.includes("597"), "aucun 597 survivant");
  assert.match(PARITY.etat_reel, /subject_unbound/);
  assert.ok(GUIDE.erreurs.relay_unavailable);
  assert.ok(GUIDE.erreurs.command_expired);
});

test("L2 endpoint subject-hash : auth appareil, refus sans jeton/autre appareil", async () => {
  const { createApp } = await import("../src/app.js");
  const { randomBytes, randomUUID } = await import("node:crypto");
  const SECRET = "test-secret-0123456789-0123456789-abcd";
  const BRIDGE = "bridge-secret-0123456789-0123456789-wxyz";
  const app = createApp({ secret: SECRET, bridgeSecret: BRIDGE, skillsIndex: [],
    fetchImpl: async () => { throw new Error("offline"); } });
  const H = { host: "quantum-mcp.example", "x-forwarded-proto": "https",
    "content-type": "application/json" };
  const post = (path, data, headers = {}) => app.handle({ method: "POST", url: path,
    headers: { ...H, ...headers }, body: JSON.stringify(data) });
  const b64 = (b) => Buffer.from(b).toString("base64url");
  // Flux OAuth minimal (même patron que yourcut-tools.test.js).
  const reg = await post("/register", { redirect_uris: ["https://client.example/callback"], client_name: "T" });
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
    sub: "user-http", decision: "allow",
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
  const token = JSON.parse(tok.body).access_token;
  const mcpCall = async (name, args) => JSON.parse((await post("/mcp",
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    { authorization: `Bearer ${token}` })).body).result.structuredContent;
  const pairing = await mcpCall("yourcut.pairing_start", {});
  const claim = JSON.parse((await post("/yourcut/pair/claim",
    { code: pairing.code, capabilities: ["project_list"] })).body);
  assert.match(claim.subject_hash, /^[0-9a-f]{64}$/);
  const noAuth = await post("/yourcut/device/subject-hash", { device_id: claim.device_id });
  assert.equal(noAuth.status, 401);
  const wrong = await post("/yourcut/device/subject-hash",
    { device_id: claim.device_id }, { authorization: "Bearer mauvais-jeton" });
  assert.equal(wrong.status, 401);
  const okRes = await post("/yourcut/device/subject-hash",
    { device_id: claim.device_id }, { authorization: `Bearer ${claim.device_token}` });
  assert.equal(okRes.status, 200, okRes.body);
  assert.equal(JSON.parse(okRes.body).subject_hash, claim.subject_hash);
  const st = await mcpCall("yourcut.status", {});
  assert.equal(st.subject_fingerprint, claim.subject_hash.slice(0, 12));
  assert.ok(!JSON.stringify(st).includes(claim.subject_hash));
});
