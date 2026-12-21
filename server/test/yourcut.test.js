// YourCut dans le MCP unique Quantum : scopes/filtrage, parité guide,
// device_not_linked honnête, appairage + dispatch vers un faux backend
// local (poll/result du relais, aucun vrai YourCut requis).
// Contrat lu dans les APIs livrées : tools.js (12 outils yourcut.*,
// quantum:yourcut:read/write, ctx.yourcutDevice), yourcut-device.js
// (createYourCutDeviceService, actions snake_case, plan en 2 temps),
// guide.js (commandes.yourcut, PARITY projet yourcut), ecosystem.js
// (service yourcut), app.js (POST /yourcut/pair/claim|device/poll|result).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  TOOLS, SCOPES, SCOPE_LABELS, toolByName, runTool,
  scopeImplies, hasScope, expandScopes, validateToolArguments,
} from "../src/tools.js";
import { GUIDE, PARITY, GUIDE_MARKDOWN, GUIDE_VERSION } from "../src/guide.js";
import { ECOSYSTEM_SERVICES, YOURCUT_SCOPES } from "../src/ecosystem.js";
import {
  createYourCutDeviceService, assertYourCutCommandArgsSafe,
  YOURCUT_DEVICE_ACTIONS, YOURCUT_PLAN_OPS, YOURCUT_RELAY_PROTOCOL,
} from "../src/yourcut-device.js";
import { MemoryStore } from "../src/store.js";
import { createApp } from "../src/app.js";

const READ = "quantum:yourcut:read";
const WRITE = "quantum:yourcut:write";
const READ_TOOLS = [
  "yourcut.status", "yourcut.device_status", "yourcut.project_list",
  "yourcut.project_get", "yourcut.timeline_get", "yourcut.asset_list",
  "yourcut.history_list", "yourcut.render_status", "yourcut.qa_report",
];
const WRITE_TOOLS = ["yourcut.pairing_start", "yourcut.plan_preview", "yourcut.plan_apply"];
const ALL_YOURCUT = [...READ_TOOLS, ...WRITE_TOOLS].sort();
const realYourcut = TOOLS.filter((t) => t.name.startsWith("yourcut.")).map((t) => t.name).sort();

const svc = () => createYourCutDeviceService({
  store: new MemoryStore(), baseUrl: "https://quantum-mcp.example",
});
const ctxFor = (service, subject = "user-1") => ({
  fetchImpl: async () => { throw new Error("offline"); }, skillsIndex: [],
  chatBase: "https://example.invalid", now: () => Date.now(),
  subject, scopes: ["quantum:full"], yourcutDevice: service, yourcutWaitMs: 0,
});
async function paired(service, subject = "user-1", capabilities) {
  const start = await service.pairingStart(subject);
  const claim = await service.pairingClaim(start.code, {
    deviceName: "PC montage", appVersion: "0.1.0", platform: "linux",
    capabilities: capabilities ?? Object.keys(YOURCUT_DEVICE_ACTIONS),
  });
  const device = await service.authenticateDevice(claim.device_id, claim.device_token);
  assert.ok(device, "le faux backend doit s'authentifier après claim");
  return { start, claim, device };
}
/** Faux backend local : poll une commande, la passe au handler, rend le résultat. */
async function fakeBackendOnce(service, device, handler) {
  const polled = await service.poll(device);
  assert.ok(polled.command, "une commande doit être délivrée au faux backend");
  const data = handler(polled.command.action, polled.command.args, polled.command);
  const accepted = await service.reportResult(device, polled.command.command_id, { ok: true, data });
  assert.deepEqual(accepted, { accepted: true, status: "done" });
  return polled.command;
}

// ---------------------------------------------------------------- scopes
test("scopes: catalogue, libellés consentement et scope exact de chaque outil", () => {
  assert.deepEqual([...realYourcut], ALL_YOURCUT, "12 outils yourcut.* attendus");
  for (const s of [READ, WRITE]) {
    assert.ok(SCOPES.includes(s), `scope absent du catalogue: ${s}`);
    assert.match(SCOPE_LABELS[s], /YourCut/, `libellé consentement: ${s}`);
  }
  assert.match(SCOPE_LABELS["quantum:full"], /yourcut/, "full doit nommer yourcut");
  assert.deepEqual(YOURCUT_SCOPES, [READ, WRITE]);
  for (const n of READ_TOOLS) {
    assert.equal(toolByName(n).scope, READ, n);
    assert.equal(toolByName(n).annotations.readOnlyHint, true, n);
  }
  for (const n of WRITE_TOOLS) assert.equal(toolByName(n).scope, WRITE, n);
  // Exceptions documentées : plan_preview ne modifie rien mais exige write ;
  // pairing_start et plan_apply sont de vraies écritures.
  assert.equal(toolByName("yourcut.plan_preview").annotations.readOnlyHint, true);
  assert.equal(toolByName("yourcut.pairing_start").annotations.readOnlyHint, false);
  assert.equal(toolByName("yourcut.plan_apply").annotations.readOnlyHint, false);
});

test("scopes: implications write->read, full->tout, aucune fuite inter-services", () => {
  assert.equal(scopeImplies(WRITE, READ), true);
  assert.equal(scopeImplies(READ, WRITE), false);
  assert.equal(scopeImplies("quantum:full", READ), true);
  assert.equal(scopeImplies("quantum:full", WRITE), true);
  assert.equal(scopeImplies("quantum:search:write", READ), false);
  assert.equal(scopeImplies(WRITE, "quantum:search:read"), false);
  assert.equal(scopeImplies(WRITE, "quantum:chat:read"), false);
  assert.equal(hasScope([READ], WRITE), false);
  assert.deepEqual(expandScopes([WRITE]).filter((s) => s.includes("yourcut")), [READ, WRITE]);
  assert.deepEqual(expandScopes([READ]).filter((s) => s.includes("yourcut")), [READ]);
});

test("scopes: filtrage tools/list (même règle que app.js) selon le grant", () => {
  const visible = (granted) => TOOLS
    .filter((t) => hasScope(granted, t.scope) && t.name.startsWith("yourcut."))
    .map((t) => t.name).sort();
  assert.deepEqual(visible([READ]), [...READ_TOOLS].sort(), "read seul : aucun outil write");
  assert.deepEqual(visible([WRITE]), ALL_YOURCUT, "write inclut read");
  assert.deepEqual(visible(["quantum:full"]), ALL_YOURCUT);
  assert.deepEqual(visible(["quantum:hub:read", "quantum:search:write"]), [],
    "aucun scope yourcut = aucun outil yourcut listé");
  assert.deepEqual(visible([]), []);
});

// ------------------------------------------------------- guide / parité
test("guide parité yourcut: commandes, disponible_mcp, exemples = outils réels", () => {
  assert.deepEqual([...GUIDE.commandes.yourcut].sort(), ALL_YOURCUT);
  const projet = PARITY.projets.find((p) => p.id === "yourcut");
  assert.ok(projet, "projet yourcut dans PARITY");
  assert.deepEqual([...projet.disponible_mcp].sort(), ALL_YOURCUT,
    "disponible_mcp = exactement les outils réels, rien de promis en trop");
  for (const cible of projet.parite_cible)
    for (const n of ALL_YOURCUT)
      assert.ok(!cible.includes(n) || n === "yourcut.render_status",
        `parité cible cite un outil déjà disponible: ${n}`);
  assert.match(projet.note, /aucun second MCP/);
  assert.match(projet.note, /quantum:yourcut:read\/write/);
  const exemples = GUIDE.exemples.filter((e) => e.outil.startsWith("yourcut."));
  assert.deepEqual(exemples.map((e) => e.outil).sort(), ALL_YOURCUT,
    "un exemple par outil yourcut");
  for (const e of exemples) {
    assert.equal(validateToolArguments(toolByName(e.outil), e.arguments), null,
      `exemple invalide ${e.outil}`);
    // Les opérations des exemples doivent passer le catalogue fermé du relais.
    for (const op of e.arguments.operations ?? [])
      assert.ok(YOURCUT_PLAN_OPS.includes(op.op),
        `exemple ${e.outil}: op ${op.op} hors YOURCUT_PLAN_OPS (refusée au dispatch)`);
  }
});

test("guide parité yourcut: workflow, erreurs, approbations, interdits, markdown", () => {
  const workflow = JSON.stringify(GUIDE.workflows.yourcut);
  for (const s of ["yourcut.status", "yourcut.pairing_start", "yourcut.plan_preview",
    "yourcut.plan_apply", "approval_hash", "idempotency_key", "approbation explicite"])
    assert.ok(workflow.includes(s), `workflow yourcut sans: ${s}`);
  assert.match(workflow, /aucun second MCP|Même MCP unique/);
  assert.match(GUIDE.erreurs.yourcut_not_linked, /device_not_linked/);
  assert.match(GUIDE.erreurs.yourcut_not_linked, /après approbation explicite/);
  assert.match(GUIDE.erreurs.yourcut_not_linked, /N'invente jamais de projet/);
  assert.match(GUIDE.erreurs.yourcut_plan_refuse, /rien n'a été appliqué/);
  const approbations = GUIDE.approbations.join("\n");
  for (const n of WRITE_TOOLS)
    assert.ok(approbations.includes(n), `approbations sans ${n}`);
  assert.match(approbations, /yourcut\.plan_preview \(quantum:yourcut:write\) sont readOnly/);
  assert.ok(GUIDE.interdits_absolus.some((s) => /yourcut\.plan_preview/.test(s)
    && /command_run/.test(s) && /second MCP YourCut/.test(s)));
  assert.match(GUIDE.scopes.lecture, /yourcut/);
  for (const s of ["yourcut.plan_apply", "quantum:yourcut:write", "yourcut_not_linked", GUIDE_VERSION])
    assert.ok(GUIDE_MARKDOWN.includes(s), `markdown servi sans: ${s}`);
});

test("guide parité yourcut: écosystème et docs alignés sur les outils réels", () => {
  const service = ECOSYSTEM_SERVICES.find((s) => s.id === "yourcut");
  assert.ok(service, "service yourcut dans ecosystem.services");
  assert.deepEqual([...service.mcp].sort(), ALL_YOURCUT,
    "ecosystem.services: mcp du service yourcut = outils réels");
  for (const planned of service.planned_mcp ?? [])
    assert.ok(!realYourcut.includes(planned),
      `planned_mcp cite un outil déjà réel: ${planned}`);
  assert.deepEqual(service.scopes, [READ, WRITE]);
  const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "docs", "guide-ia-obligatoire");
  const texte = readdirSync(dir).filter((f) => f.endsWith(".md"))
    .map((f) => readFileSync(join(dir, f), "utf8")).join("\n");
  for (const n of ALL_YOURCUT)
    assert.ok(texte.includes(n), `outil absent des docs guide: ${n}`);
});

// --------------------------------------------------------- device_not_linked
test("device_not_linked: sans appareil, statut typé et aucun contenu inventé", async () => {
  const service = svc();
  const ctx = ctxFor(service);
  const status = await runTool("yourcut.status", {}, ctx);
  assert.equal(status.status, "device_not_linked");
  assert.equal(status.device_linked, false);
  assert.equal(status.service, "yourcut");
  const deviceStatus = await runTool("yourcut.device_status", {}, ctx);
  assert.equal(deviceStatus.status, "device_not_linked");
  assert.deepEqual(deviceStatus.devices, []);
  for (const [name, args] of [
    ["yourcut.project_list", {}],
    ["yourcut.project_get", { project_id: "p1" }],
    ["yourcut.timeline_get", { project_id: "p1" }],
    ["yourcut.asset_list", {}],
    ["yourcut.history_list", {}],
    ["yourcut.render_status", { render_id: "r1" }],
    ["yourcut.qa_report", { project_id: "p1" }],
    ["yourcut.plan_preview", { project_id: "p1", operations: [{ op: "clip_trim", clip_id: "c1", end_ms: 5000 }] }],
  ]) {
    const r = await runTool(name, args, ctx);
    assert.equal(r.status, "device_not_linked", name);
    assert.equal(r.device_linked, false, name);
    assert.equal(r.result, undefined, `${name}: aucun résultat inventé`);
    assert.equal(r.projects, undefined, name);
  }
  const direct = await service.dispatch("user-1", "project_list", { limit: 50 }, { waitMs: 0 });
  assert.equal(direct.status, "device_not_linked");
  assert.equal(direct.code, "yourcut_not_linked");
});

test("device_not_linked: relais non branché (ctx sans yourcutDevice) reste honnête", async () => {
  const ctx = { ...ctxFor(null), yourcutDevice: undefined };
  for (const [name, args] of [
    ["yourcut.status", {}], ["yourcut.device_status", {}],
    ["yourcut.pairing_start", {}], ["yourcut.project_list", {}],
  ]) {
    const r = await runTool(name, args, ctx);
    assert.equal(r.status, "device_not_linked", name);
    assert.equal(r.device_linked, false, name);
    assert.equal(r.code, undefined, name); // pas de faux code d'appairage
  }
});

// ------------------------------------------------- pairing / faux backend
test("pairing: code QR usage unique, jeton, statut lié, isolation par compte", async () => {
  const service = svc();
  const ctx = ctxFor(service);
  const start = await runTool("yourcut.pairing_start", {}, ctx);
  assert.equal(start.status, "ok");
  assert.equal(start.action, "pairing_start");
  assert.match(start.code, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  assert.equal(start.expires_in_sec, 600);
  const qr = JSON.parse(start.qr_payload);
  assert.equal(qr.protocol, "quantum-yourcut-pairing/1");
  assert.match(qr.claim_url, /\/yourcut\/pair\/claim$/);
  const claim = await service.pairingClaim(start.code, {
    deviceName: "PC montage", appVersion: "0.1.0",
    capabilities: ["project_list", "timeline_get", "action.inconnue"],
  });
  assert.ok(claim.device_id && claim.device_token);
  assert.equal(claim.protocol, YOURCUT_RELAY_PROTOCOL);
  await assert.rejects(() => service.pairingClaim(start.code),
    (e) => e.code === "pairing-unknown-code", "code à usage unique");
  assert.equal(await service.authenticateDevice(claim.device_id, "faux-jeton"), null);
  const status = await runTool("yourcut.device_status", {}, ctx);
  assert.equal(status.status, "ok");
  assert.equal(status.device_linked, true);
  assert.equal(status.devices[0].online, true);
  assert.deepEqual(status.devices[0].capabilities, ["project_list", "timeline_get"],
    "capacités filtrées au catalogue fermé");
  // Un autre compte ne voit ni l'appareil ni ses commandes.
  assert.equal((await runTool("yourcut.device_status", {}, ctxFor(service, "user-2"))).device_linked, false);
  assert.equal((await service.dispatch("user-2", "project_list", {}, { waitMs: 0 })).status,
    "device_not_linked");
});

test("dispatch faux backend: lecture bout en bout, résultat expurgé, non fiable", async () => {
  const service = svc();
  const { device } = await paired(service);
  const ctx = ctxFor(service);
  const pending = await runTool("yourcut.project_list", {}, ctx);
  assert.equal(pending.status, "pending");
  assert.equal(pending.action, "project_list");
  assert.equal(pending.requires_approval, false);
  const command = await fakeBackendOnce(service, device, (action, args) => {
    assert.equal(action, "project_list");
    assert.deepEqual(args, { limit: 50 }, "défaut limit=50 transmis au backend");
    return { projects: [{ id: "p1", title: "Mon film", path: "/home/nlox/film.mp4",
      note: "Bearer abcdefgh12345678" }] };
  });
  assert.equal(command.command_id, pending.command_id);
  const done = await service.commandStatus("user-1", pending.command_id);
  assert.equal(done.status, "done");
  assert.equal(done.untrusted_content, true);
  assert.equal(done.result.projects[0].title, "Mon film");
  assert.ok(!JSON.stringify(done).includes("/home/nlox"), "chemin local expurgé");
  assert.ok(!JSON.stringify(done).includes("abcdefgh12345678"), "secret expurgé");
  assert.equal((await service.commandStatus("user-2", pending.command_id)).status, "unknown");
  // Double résultat refusé (idempotent).
  assert.equal((await service.reportResult(device, pending.command_id,
    { ok: true, data: {} })).accepted, false);
});

test("dispatch faux backend: attente bornée rend le résultat dès le report", async () => {
  const service = svc();
  const { device } = await paired(service);
  const ctx = { ...ctxFor(service), yourcutWaitMs: 5_000 };
  const waiting = runTool("yourcut.timeline_get", { project_id: "p1" }, ctx);
  // Laisser le dispatch mettre la commande en file, puis répondre en backend.
  await new Promise((r) => setTimeout(r, 50));
  await fakeBackendOnce(service, device, (action, args) => {
    assert.equal(action, "timeline_get");
    assert.deepEqual(args, { project_id: "p1" });
    return { timeline: { tracks: [{ id: "t1", clips: [{ id: "c1", start_ms: 0, end_ms: 5000 }] }] } };
  });
  const done = await waiting;
  assert.equal(done.status, "done");
  assert.equal(done.action, "timeline_get");
  assert.equal(done.result.timeline.tracks[0].clips[0].id, "c1");
});

test("dispatch: capacité non déclarée = unsupported honnête, rien en file", async () => {
  const service = svc();
  const { device } = await paired(service, "user-1", ["project_list"]);
  const r = await runTool("yourcut.timeline_get", { project_id: "p1" }, ctxFor(service));
  assert.equal(r.status, "unsupported");
  assert.equal(r.action, "timeline_get");
  assert.equal((await service.poll(device)).command, null, "aucune commande mise en file");
});

test("plan en 2 temps: preview n'applique rien, apply approuvé dispatché au backend", async () => {
  const service = svc();
  const { device } = await paired(service);
  const ctx = ctxFor(service);
  const operations = [{ op: "clip_trim", clip_id: "c1", start_ms: 0, end_ms: 5000 }];
  const previewHash = "a".repeat(64);
  const preview = await runTool("yourcut.plan_preview",
    { project_id: "p1", operations }, ctx);
  assert.equal(preview.status, "pending");
  assert.equal(preview.requires_approval, false);
  const previewCmd = await fakeBackendOnce(service, device, (action, args) => {
    assert.equal(action, "plan_preview");
    assert.deepEqual(args, { project_id: "p1", operations });
    return { applied: false, approval_hash: previewHash, preview: { duration_ms: 5000 } };
  });
  assert.equal(previewCmd.requires_approval, false);
  assert.equal((await service.commandStatus("user-1", preview.command_id)).result.applied, false);

  // Sans approbation explicite / hash / idempotence : refus avant dispatch.
  for (const args of [
    { project_id: "p1", operations, approved: false, approval_hash: previewHash, idempotency_key: "apply-0001" },
    { project_id: "p1", operations, approved: true, approval_hash: "pas-un-hash", idempotency_key: "apply-0001" },
    { project_id: "p1", operations, approved: true, approval_hash: previewHash, idempotency_key: "court" },
  ]) {
    const refused = await runTool("yourcut.plan_apply", args, ctx);
    assert.equal(refused.status, "approval_required", JSON.stringify(args));
    assert.equal(refused.applied, false);
  }
  assert.equal((await service.poll(device)).command, null,
    "aucun plan refusé ne part vers le backend");

  const applied = await runTool("yourcut.plan_apply", {
    project_id: "p1", operations, approved: true,
    approval_hash: previewHash, idempotency_key: "apply-0001",
  }, ctx);
  assert.equal(applied.status, "pending");
  assert.equal(applied.requires_approval, true, "approbation exacte sur l'appareil");
  const applyCmd = await fakeBackendOnce(service, device, (action, args) => {
    assert.equal(action, "plan_apply");
    assert.deepEqual(args.operations, operations);
    assert.equal(args.approval_hash, previewHash);
    assert.equal(args.idempotency_key, "apply-0001");
    return { applied: true, revision: 2 };
  });
  assert.equal(applyCmd.approval_summary.approval_scope, "exact-action");
  assert.deepEqual(applyCmd.approval_summary.operations, ["clip_trim"]);
  assert.equal((await service.commandStatus("user-1", applied.command_id)).result.applied, true);

  // Opérations altérées = autre hash d'approbation relais (nouveau preview requis).
  const altered = await service.dispatch("user-1", "plan_apply", {
    project_id: "p1", operations: [{ op: "clip_trim", clip_id: "c1", end_ms: 9000 }],
    approved: true, approval_hash: previewHash, idempotency_key: "apply-0002",
  }, { waitMs: 0 });
  assert.notEqual(altered.approval_hash, applied.approval_hash);
});

test("dispatch: garde-fous serveur avant file (op libre, chemin, contournement)", async () => {
  const service = svc();
  const { device } = await paired(service);
  const blocked = (fn) => fn().then(() => null, (e) => e.code);
  assert.equal(await blocked(() => service.dispatch("user-1", "plan_preview",
    { project_id: "p1", operations: [{ op: "command_run", text: "rm -rf /" }] }, { waitMs: 0 })),
    "POLICY_BLOCKED");
  assert.equal(await blocked(() => service.dispatch("user-1", "project_list",
    { path: "/home/nlox" }, { waitMs: 0 })), "POLICY_BLOCKED");
  assert.equal(await blocked(() => service.dispatch("user-1", "plan_apply",
    { project_id: "p1", operations: [{ op: "clip_trim", clip_id: "c1" }],
      approval_hash: "a".repeat(64), idempotency_key: "apply-0003" }, { waitMs: 0 })),
    "POLICY_BLOCKED", "approved=true requis côté relais aussi");
  assert.throws(() => assertYourCutCommandArgsSafe("action_inconnue", {}),
    (e) => e.code === "VALIDATION_ERROR");
  assert.equal((await service.poll(device)).command, null, "rien de bloqué en file");
});

// ------------------------------------------------------------ HTTP + OAuth
const SECRET = "test-secret-0123456789-0123456789-abcd";
const BRIDGE_SECRET = "bridge-secret-0123456789-0123456789-ef";
const HEADERS = { host: "quantum-mcp.example", "x-forwarded-proto": "https" };
const REDIRECT = "https://client.example/callback";
const b64url = (b) => Buffer.from(b).toString("base64url");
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
function makeApp(store = new MemoryStore()) {
  return createApp({
    secret: SECRET, bridgeSecret: BRIDGE_SECRET, store, trustProxy: true,
    fetchImpl: async () => { throw new Error("no fetch"); },
  });
}
/** Flux OAuth délégué minimal (miroir server.test.js) jusqu'aux jetons. */
async function tokensForScopes(app, scopes) {
  const reg = await postJson(app, "/register", { redirect_uris: [REDIRECT], client_name: "Client YourCut" });
  assert.equal(reg.status, 201, reg.body);
  const clientId = JSON.parse(reg.body).client_id;
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const qs = new URLSearchParams({
    response_type: "code", client_id: clientId, redirect_uri: REDIRECT,
    code_challenge: challenge, code_challenge_method: "S256",
    state: "etat-yc", scope: scopes,
  }).toString();
  const authorize = await app.handle({ method: "GET", url: `/authorize?${qs}`, headers: HEADERS });
  assert.equal(authorize.status, 302, authorize.body);
  const reqPayload = JSON.parse(Buffer.from(
    new URL(authorize.headers.location).searchParams.get("req").split(".")[0], "base64url").toString());
  const iat = Math.floor(Date.now() / 1000);
  const assertionBody = b64url(JSON.stringify({
    typ: "bridge_assertion", iss: "quantum-chat", aud: "quantum-mcp",
    sub: "user-yc", decision: "allow", scope: scopes, client_id: reqPayload.client_id,
    redirect_uri: reqPayload.redirect_uri, state: reqPayload.state,
    code_challenge: reqPayload.code_challenge, code_challenge_method: "S256",
    resource: reqPayload.resource, callback: reqPayload.callback,
    req_jti: reqPayload.jti, iat, exp: iat + 120, jti: randomUUID(),
  }));
  const assertion = `${assertionBody}.${b64url(createHmac("sha256", BRIDGE_SECRET).update(assertionBody).digest())}`;
  const callback = await postForm(app, "/bridge/callback", { assertion });
  assert.equal(callback.status, 302, callback.body);
  const code = new URL(callback.headers.location).searchParams.get("code");
  const tokenRes = await postForm(app, "/token", {
    grant_type: "authorization_code", code, client_id: clientId,
    redirect_uri: REDIRECT, code_verifier: verifier,
  });
  assert.equal(tokenRes.status, 200, tokenRes.body);
  return JSON.parse(tokenRes.body);
}
const mcpCall = (app, token, method, params) => postJson(app, "/mcp",
  { jsonrpc: "2.0", id: 1, method, params }, { authorization: `Bearer ${token}` });

test("HTTP scopes: read liste sans write et refuse l'appel, write liste tout", async () => {
  const app = makeApp();
  const read = await tokensForScopes(app, READ);
  assert.equal(read.scope, READ);
  const readList = JSON.parse((await mcpCall(app, read.access_token, "tools/list")).body);
  assert.deepEqual(readList.result.tools.map((t) => t.name).sort(), [...READ_TOOLS].sort());
  const denied = JSON.parse((await mcpCall(app, read.access_token, "tools/call",
    { name: "yourcut.pairing_start", arguments: {} })).body);
  assert.equal(denied.error.code, -32003);
  assert.match(denied.error.message, /insufficient_scope: quantum:yourcut:write/);
  const unlinked = JSON.parse((await mcpCall(app, read.access_token, "tools/call",
    { name: "yourcut.project_list", arguments: {} })).body);
  assert.equal(unlinked.result.structuredContent.status, "device_not_linked");
  assert.equal(unlinked.result.structuredContent.device_linked, false);

  const write = await tokensForScopes(app, WRITE);
  const writeList = JSON.parse((await mcpCall(app, write.access_token, "tools/list")).body);
  assert.deepEqual(writeList.result.tools.map((t) => t.name).sort(), ALL_YOURCUT,
    "write expose aussi les outils read");
  const pairing = JSON.parse((await mcpCall(app, write.access_token, "tools/call",
    { name: "yourcut.pairing_start", arguments: {} })).body);
  assert.match(pairing.result.structuredContent.code, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
});

test("HTTP relais faux backend: claim, poll authentifié, result, réutilisation refusée", async () => {
  const store = new MemoryStore();
  const app = makeApp(store);
  const service = createYourCutDeviceService({ store, baseUrl: "https://quantum-mcp.example" });
  const start = await service.pairingStart("user-http");
  const claimRes = await postJson(app, "/yourcut/pair/claim", {
    code: start.code, device_name: "PC montage", app_version: "0.1.0",
    capabilities: Object.keys(YOURCUT_DEVICE_ACTIONS),
  });
  assert.equal(claimRes.status, 200, claimRes.body);
  const claim = JSON.parse(claimRes.body);
  assert.ok(claim.device_token);
  const reuse = await postJson(app, "/yourcut/pair/claim", { code: start.code });
  assert.equal(reuse.status, 400, "code à usage unique aussi en HTTP");

  const pending = await service.dispatch("user-http", "project_list", { limit: 50 }, { waitMs: 0 });
  assert.equal(pending.status, "pending");
  const badPoll = await postJson(app, "/yourcut/device/poll", { device_id: claim.device_id });
  assert.equal(badPoll.status, 401, "poll sans jeton d'appareil refusé");
  const auth = { authorization: `Bearer ${claim.device_token}` };
  const poll = await postJson(app, "/yourcut/device/poll",
    { device_id: claim.device_id, capabilities: Object.keys(YOURCUT_DEVICE_ACTIONS) }, auth);
  assert.equal(poll.status, 200, poll.body);
  const polled = JSON.parse(poll.body);
  assert.equal(polled.command.command_id, pending.command_id);
  assert.equal(polled.command.action, "project_list");
  const result = await postJson(app, "/yourcut/device/result", {
    device_id: claim.device_id, command_id: pending.command_id, ok: true,
    data: { projects: [{ id: "p1", title: "Mon film" }] },
  }, auth);
  assert.equal(result.status, 200, result.body);
  assert.deepEqual(JSON.parse(result.body), { accepted: true, status: "done" });
  const done = await service.commandStatus("user-http", pending.command_id);
  assert.equal(done.status, "done");
  assert.equal(done.result.projects[0].id, "p1");
});
