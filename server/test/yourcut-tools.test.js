// Outils YourCut phase B (docs/15) : 127 branchés + 7 méta, surface
// activée par défaut (kill-switch QUANTUM_YOURCUT_ACCOUNT=0), relais
// appareil, CLI allowlist.
// Exclus non branchés : voice_generate, render_create,
// export_interchange (+ communauté) — absents, jamais promis.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { createApp } from "../src/app.js";
import { TOOLS, toolByName, runTool, hasScope, validateToolArguments } from "../src/tools.js";
import {
  YOURCUT_APPROVAL, YOURCUT_EXCLUDED_NOT_WIRED, YOURCUT_ACTIONS,
} from "../src/yourcut-tools.js";
import { createYourcutDeviceService, safeCapabilities } from "../src/yourcut-device.js";
import { createStore } from "../src/store.js";
import { parseCliCommand, cliCommandName, buildCliCatalog } from "../src/cli-bridge.js";
import { GUIDE, PARITY, GUIDE_VERSION } from "../src/guide.js";

const SECRET = "test-secret-0123456789-0123456789-abcd";
const BRIDGE_SECRET = "test-bridge-0123456789-0123456789-abcd";
const BASE = "https://quantum-mcp.example";
const HEADERS = { host: "quantum-mcp.example", "x-forwarded-proto": "https" };
const REDIRECT = "https://client.example/callback";
const b64url = (b) => Buffer.from(b).toString("base64url");
const decodePayload = (token) =>
  JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString());

function makeApp(extra = {}) {
  return createApp({
    secret: SECRET, bridgeSecret: BRIDGE_SECRET,
    // Pepper dédié fixture (cycle19) : sans lui YourCut est fermé.
    yourcutPepper: "pepper-dedie-test-0123456789-0123456789", storeMemory: true,
    fetchImpl: async () => { throw new Error("aucun réseau dans ces tests"); },
    skillsIndex: [], ...extra,
  });
}
const postJson = (app, path, data, headers = {}) =>
  app.handle({ method: "POST", url: path,
    headers: { ...HEADERS, "content-type": "application/json", ...headers },
    body: JSON.stringify(data) });
const postForm = (app, path, data) =>
  app.handle({ method: "POST", url: path,
    headers: { ...HEADERS, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(data).toString() });
const mcp = async (app, token, method, params) => {
  const res = await postJson(app, "/mcp",
    { jsonrpc: "2.0", id: 1, method, params },
    { authorization: `Bearer ${token}` });
  return JSON.parse(res.body);
};

async function flow(app, { scope, granted, sub = "user-yc" }) {
  const reg = await postJson(app, "/register",
    { redirect_uris: [REDIRECT], client_name: "Client Test" });
  const clientId = JSON.parse(reg.body).client_id;
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const qs = new URLSearchParams({
    response_type: "code", client_id: clientId, redirect_uri: REDIRECT,
    code_challenge: challenge, code_challenge_method: "S256",
    state: "etat", scope,
  }).toString();
  const auth = await app.handle({ method: "GET", url: `/authorize?${qs}`, headers: HEADERS });
  assert.equal(auth.status, 302, auth.body);
  const req = decodePayload(new URL(auth.headers.location).searchParams.get("req"));
  const iat = Math.floor(Date.now() / 1000);
  const payload = {
    typ: "bridge_assertion", iss: "quantum-chat", aud: "quantum-mcp",
    sub, decision: "allow", scope: granted, client_id: req.client_id,
    redirect_uri: req.redirect_uri, state: req.state,
    code_challenge: req.code_challenge, code_challenge_method: "S256",
    resource: req.resource, callback: req.callback, req_jti: req.jti,
    iat, exp: iat + 120, jti: randomUUID(),
  };
  const body = b64url(JSON.stringify(payload));
  const assertion = `${body}.${b64url(createHmac("sha256", BRIDGE_SECRET).update(body).digest())}`;
  const cb = await postForm(app, "/bridge/callback", { assertion });
  assert.equal(cb.status, 302, cb.body);
  const code = new URL(cb.headers.location).searchParams.get("code");
  const tok = await postForm(app, "/token", {
    grant_type: "authorization_code", code, client_id: clientId,
    redirect_uri: REDIRECT, code_verifier: verifier, resource: `${BASE}/mcp`,
  });
  assert.equal(tok.status, 200, tok.body);
  return JSON.parse(tok.body).access_token;
}

test("registre : 127 branchés + 7 méta, exclus et communauté absents", () => {
  const yc = TOOLS.filter((t) => t.name.startsWith("yourcut."));
  assert.equal(yc.length, 134);
  assert.equal(Object.keys(YOURCUT_APPROVAL).length, 127);
  assert.deepEqual([...YOURCUT_EXCLUDED_NOT_WIRED], []);
  for (const absent of [...YOURCUT_EXCLUDED_NOT_WIRED, "yourcut.community_catalog"])
    assert.equal(toolByName(absent), null, absent);
  for (const [name, level] of Object.entries(YOURCUT_APPROVAL)) {
    const tool = toolByName(name);
    assert.ok(tool, name);
    assert.ok(["quantum:yourcut:read", "quantum:yourcut:write"].includes(tool.scope), name);
    assert.equal(tool.annotations.readOnlyHint, tool.scope.endsWith(":read") ||
      name === "yourcut.plan_preview" ? tool.annotations.readOnlyHint : false, name);
    if (level === "none" && tool.scope.endsWith(":read"))
      assert.equal(tool.annotations.readOnlyHint, true, name);
    if (level === "plan" || level === "enhanced")
      assert.equal(tool.annotations.readOnlyHint, false, name);
    assert.ok(tool.outputSchema?.properties?.status, `${name} enveloppe status`);
  }
  assert.equal(toolByName("yourcut.project_list").scope, "quantum:yourcut:read");
  assert.equal(toolByName("yourcut.clip_split").scope, "quantum:yourcut:write");
  assert.equal(YOURCUT_APPROVAL["yourcut.clip_split"], "plan");
  assert.equal(YOURCUT_APPROVAL["yourcut.asset_import"], "enhanced");
  assert.equal(YOURCUT_APPROVAL["yourcut.plan_preview"], "none");
  assert.equal(toolByName("yourcut.plan_preview").scope, "quantum:yourcut:write");
});

test("kill-switch =0 : 0 yourcut même quantum:full, endpoints 404, CLI masquée", async () => {
  const app = makeApp({ env: { QUANTUM_YOURCUT_ACCOUNT: "0" } });
  const token = await flow(app, { scope: "quantum:full", granted: "quantum:full" });
  const list = await mcp(app, token, "tools/list", {});
  const names = list.result.tools.map((t) => t.name);
  assert.equal(names.filter((n) => n.startsWith("yourcut.")).length, 0);
  assert.equal(names.length, 114); // 107 + 7 control.* (kill-switch YourCut ne coupe pas Quantum Control)
  const call = await mcp(app, token, "tools/call",
    { name: "yourcut.project_list", arguments: {} });
  assert.match(call.error.message, /unknown tool/);
  const claim = await postJson(app, "/yourcut/pair/claim", { code: "ABCD-2345" });
  assert.equal(claim.status, 404);
  const catalog = await mcp(app, token, "tools/call",
    { name: "cli.catalog", arguments: { project: "yourcut" } });
  assert.equal(catalog.result.structuredContent.total, 0);
  const run = await mcp(app, token, "tools/call", { name: "cli.run",
    arguments: { command: "quantum yourcut project-list", arguments: {} } });
  assert.equal(run.result.isError, true);
  assert.match(JSON.stringify(run.result), /cli_command_unknown/);
});

test("surface activée (défaut) : scope filtré, écriture en read refusée nommément (vecteurs 5-6)", async () => {
  const app = makeApp({ yourcutAccount: true });
  const readToken = await flow(app, {
    scope: "quantum:yourcut:read quantum:ecosystem:read",
    granted: "quantum:yourcut:read quantum:ecosystem:read",
  });
  const names = (await mcp(app, readToken, "tools/list", {}))
    .result.tools.map((t) => t.name);
  assert.ok(names.includes("yourcut.project_list"));
  assert.ok(!names.includes("yourcut.clip_split"));
  const denied = await mcp(app, readToken, "tools/call", {
    name: "yourcut.clip_split",
    arguments: { project_id: "p1", clip_id: "c1", at_ms: 1000, new_clip_id: "c2",
      plan_id: "plan-1", plan_hash: `sha256:${"0".repeat(64)}`,
      expected_revision: 1, idempotency_key: "exemple-1" },
  });
  assert.match(denied.error.message, /insufficient_scope: quantum:yourcut:write/);
  const status = await mcp(app, readToken, "tools/call",
    { name: "yourcut.status", arguments: {} });
  const sc = status.result.structuredContent;
  assert.equal(sc.wired_tools, 127);
  assert.equal(sc.device_linked, false);
  assert.deepEqual(sc.excluded_not_wired, []);
  const notLinked = await mcp(app, readToken, "tools/call",
    { name: "yourcut.project_list", arguments: {} });
  assert.equal(notLinked.result.structuredContent.status, "device_not_linked");
});

test("relais bout-en-bout : pairing, claim, dispatch lecture, approbation, isolation, révocation", async () => {
  // Horloge simulée (résolution combinée cycle17) : double poll +5 s
  // sans attendre 5 s réelles ; jetons OAuth émis à t réel, valides.
  let t = Date.now();
  const app = makeApp({ yourcutAccount: true, now: () => t });
  const token = await flow(app, {
    scope: "quantum:yourcut:read quantum:yourcut:write",
    granted: "quantum:yourcut:read quantum:yourcut:write", sub: "user-a",
  });
  const pairing = (await mcp(app, token, "tools/call",
    { name: "yourcut.pairing_start", arguments: {} })).result.structuredContent;
  assert.ok(pairing.code && pairing.pairing_id);
  // L'appareil annonce aussi les exclus + du brut : intersectés.
  const claimRes = await postJson(app, "/yourcut/pair/claim", {
    code: pairing.code, device_name: "YourCut local",
    capabilities: [...YOURCUT_ACTIONS, "shell"],
  });
  assert.equal(claimRes.status, 200, claimRes.body);
  const claim = JSON.parse(claimRes.body);
  assert.equal(claim.capabilities.length, 127);
  assert.ok(claim.capabilities.includes("voice_generate"));
  const paired = (await mcp(app, token, "tools/call", {
    name: "yourcut.pairing_status", arguments: { pairing_id: pairing.pairing_id },
  })).result.structuredContent;
  assert.equal(paired.status, "claimed");
  assert.equal(paired.device_id, claim.device_id);
  // Code rejoué : refusé.
  const replay = await postJson(app, "/yourcut/pair/claim", { code: pairing.code });
  assert.equal(replay.status, 400);
  assert.equal(JSON.parse(replay.body).error.code, "pairing_code_invalid");

  const deviceHeaders = { authorization: `Bearer ${claim.device_token}` };
  // Dispatch lecture en parallèle du poll appareil.
  const callPromise = mcp(app, token, "tools/call",
    { name: "yourcut.project_list", arguments: { limit: 10 } });
  let command = null;
  for (let i = 0; i < 50 && !command; i++) {
    const poll = await postJson(app, "/yourcut/device/poll",
      { device_id: claim.device_id, capabilities: YOURCUT_ACTIONS }, deviceHeaders);
    const body = JSON.parse(poll.body);
    command = body.command;
    if (!command && body.verification_pending) t += 5_000; // 2e vérification
    else if (!command) await new Promise((r) => setTimeout(r, 20));
  }
  assert.ok(command, "commande dispatchée");
  assert.equal(command.action, "project_list");
  assert.deepEqual(command.args, { limit: 10 });
  const resultRes = await postJson(app, "/yourcut/device/result", {
    device_id: claim.device_id, command_id: command.command_id, ok: true,
    result: { projects: [{ project_id: "p1", name: "Démo" }], total: 1, truncated: false },
  }, deviceHeaders);
  assert.equal(resultRes.status, 200, resultRes.body);
  const done = (await callPromise).result.structuredContent;
  assert.equal(done.status, "done");
  assert.equal(done.total, 1);
  assert.equal(done.projects[0].project_id, "p1");

  // Écriture sans approbation appareil : approval_required + détails assainis.
  // Sensible (enhanced) : élicitation exacte d'abord (fail-closed sans
  // _meta), puis dispatch vers l'appareil.
  const writeParams = {
    name: "yourcut.asset_import",
    arguments: { project_id: "p1", asset_id: "a1", kind: "video",
      sha256: "0".repeat(64), expected_revision: 1, idempotency_key: "exemple-1" },
    _meta: { "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } } },
  };
  const writeAsk = (await mcp(app, token, "tools/call", writeParams)).result;
  assert.equal(writeAsk.resultType, "input_required");
  const writePromise = mcp(app, token, "tools/call", {
    ...writeParams, requestState: writeAsk.requestState,
    inputResponses: { quantum_approval: { action: "accept",
      content: { decision: "accept_once" } } },
  });
  let writeCmd = null;
  for (let i = 0; i < 50 && !writeCmd; i++) {
    const poll = await postJson(app, "/yourcut/device/poll",
      { device_id: claim.device_id }, deviceHeaders);
    const body = JSON.parse(poll.body);
    writeCmd = body.command;
    if (!writeCmd && body.verification_pending) t += 5_000;
    else if (!writeCmd) await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(writeCmd.action, "asset_import");
  await postJson(app, "/yourcut/device/result", {
    device_id: claim.device_id, command_id: writeCmd.command_id, ok: false,
    result: { error: { code: "approval_required",
      approval_request_id: "req-123", approval_level: "enhanced",
      chemin_local: "/home/secret/plan.json" } },
  }, deviceHeaders);
  const refused = await writePromise;
  assert.equal(refused.result.isError, true);
  const err = refused.result.structuredContent.error;
  assert.equal(err.code, "approval_required");
  assert.equal(err.details.approval_request_id, "req-123");
  assert.equal(err.details.approval_level, "enhanced");
  assert.ok(!JSON.stringify(err).includes("/home/secret"), "aucun chemin local fuité");

  // Isolation : le compte B ne voit ni l'appareil ni la commande de A.
  const tokenB = await flow(app, {
    scope: "quantum:yourcut:read", granted: "quantum:yourcut:read", sub: "user-b",
  });
  const statusB = (await mcp(app, tokenB, "tools/call",
    { name: "yourcut.device_status", arguments: {} })).result.structuredContent;
  assert.equal(statusB.device_linked, false);
  const cmdB = (await mcp(app, tokenB, "tools/call", {
    name: "yourcut.command_status", arguments: { command_id: command.command_id },
  })).result.structuredContent;
  assert.equal(cmdB.status, "unknown");

  // Révocation par le compte : sensible, élicitation exacte obligatoire
  // (fail-closed sans _meta, approved=true requis) puis jeton mort.
  const revokeParams = {
    name: "yourcut.device_revoke",
    arguments: { device_id: claim.device_id, approved: true },
    _meta: { "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } } },
  };
  const noChannel = (await mcp(app, token, "tools/call", {
    name: "yourcut.device_revoke",
    arguments: { device_id: claim.device_id, approved: true },
  })).result.structuredContent;
  assert.equal(noChannel.error.code, "approval_channel_required");
  const ask = (await mcp(app, token, "tools/call", revokeParams)).result;
  assert.equal(ask.resultType, "input_required");
  const revoked = (await mcp(app, token, "tools/call", {
    ...revokeParams, requestState: ask.requestState,
    inputResponses: { quantum_approval: { action: "accept",
      content: { decision: "accept_once" } } },
  })).result.structuredContent;
  assert.equal(revoked.revoked, true);
  const pollAfter = await postJson(app, "/yourcut/device/poll",
    { device_id: claim.device_id }, deviceHeaders);
  assert.equal(pollAfter.status, 401);
  const after = (await mcp(app, token, "tools/call",
    { name: "yourcut.project_list", arguments: {} })).result.structuredContent;
  assert.equal(after.status, "device_not_linked");
});

test("service relais : capacité non annoncée, communauté refusée, safeCapabilities", async () => {
  assert.deepEqual(safeCapabilities(["project_list", "community_catalog", "shell", 42]),
    ["project_list"]);
  let t = Date.now();
  const store = createStore({ storeMemory: true, now: () => t });
  const svc = createYourcutDeviceService({ store, subjectPepper: SECRET, now: () => t });
  const pairing = await svc.pairingStart("user-x");
  const claim = await svc.pairingClaim(pairing.code,
    { deviceName: "YC", capabilities: ["project_list"] });
  assert.deepEqual(claim.capabilities, ["project_list"]);
  await assert.rejects(
    svc.dispatch("user-x", "yourcut.timeline_get", { project_id: "p1" }, { waitMs: 0, grantedScopes: ["quantum:yourcut:read"] }),
    (e) => e.code === "unsupported_action");
  await assert.rejects(
    svc.dispatch("user-x", "yourcut.community_catalog", {}, { waitMs: 0, grantedScopes: ["quantum:yourcut:read"] }),
    (e) => e.code === "tool_not_available");
  const pending = await svc.dispatch("user-x", "yourcut.project_list", {}, { waitMs: 0, grantedScopes: ["quantum:yourcut:read"] });
  assert.equal(pending.status, "pending");
  const device = await svc.authenticateDevice(claim.device_id, claim.device_token);
  assert.equal((await svc.poll(device, {})).verification_pending, true);
  t += 5_000;
  const poll = await svc.poll(device, {});
  assert.equal(poll.command.command_id, pending.command_id);
  await svc.reportResult(device, pending.command_id,
    { ok: true, result: { projects: [], total: 0 } });
  const status = await svc.commandStatus("user-x", pending.command_id);
  assert.equal(status.status, "done");
  assert.equal(status.result.total, 0);
  // Révocation par l'appareil lui-même.
  await svc.revokeSelf(device);
  assert.equal(await svc.authenticateDevice(claim.device_id, claim.device_token), null);
});

test("CLI quantum yourcut : allowlist sans shell, scope re-contrôlé", async () => {
  for (const tool of TOOLS.filter((t) => t.name.startsWith("yourcut."))) {
    const cmd = cliCommandName(tool.name);
    assert.ok(cmd.startsWith("quantum yourcut "), cmd);
    assert.equal(parseCliCommand(cmd), tool.name);
  }
  assert.equal(parseCliCommand("quantum yourcut project-list; rm -rf /"), null);
  assert.equal(parseCliCommand("quantum yourcut $(id)"), null);
  const catalog = buildCliCatalog(TOOLS, ["quantum:yourcut:read"], hasScope, "yourcut");
  assert.ok(catalog.commands.length > 0);
  assert.ok(catalog.commands.every((c) => c.scope === "quantum:yourcut:read"));
  assert.ok(!catalog.commands.some((c) => c.tool === "yourcut.clip_split"));
  const ctx = { subject: "user-cli", scopes: ["quantum:ecosystem:read", "quantum:yourcut:read"],
    yourcutEnabled: true, fetchImpl: async () => { throw new Error("offline"); },
    skillsIndex: [], chatBase: "https://example.invalid", now: () => Date.now() };
  const out = await runTool("cli.run",
    { command: "quantum yourcut status", arguments: {} }, ctx);
  assert.equal(out.tool, "yourcut.status");
  assert.equal(out.shell, false);
  assert.equal(out.result.wired_tools, 127);
  await assert.rejects(runTool("cli.run",
    { command: "quantum yourcut clip-split", arguments: {} }, ctx),
    (e) => e.code === "insufficient_scope");
  await assert.rejects(runTool("cli.run",
    { command: "quantum yourcut community catalog", arguments: {} },
    { ...ctx, scopes: ["quantum:full"] }),
    (e) => e.code === "cli_command_unknown");
  const voice = await runTool("cli.run",
    { command: "quantum yourcut audio-plugin-list", arguments: {} },
    { ...ctx, scopes: ["quantum:full"] });
  assert.equal(voice.tool, "yourcut.audio_plugin_list");
});

test("guide v1.55.0 : parité YourCut, exemples valides, communauté absente", () => {
  assert.equal(GUIDE_VERSION, "1.56.0"); // Quantum Control 2026-12-28
  assert.equal(GUIDE.commandes.yourcut.length, 134);
  const parity = PARITY.projets.find((p) => p.id === "yourcut");
  assert.equal(parity.disponible_mcp.length, 134);
  assert.match(JSON.stringify(parity.parite_cible), /community/);
  for (const e of GUIDE.exemples.filter((x) => x.outil.startsWith("yourcut.")))
    assert.equal(validateToolArguments(toolByName(e.outil), e.arguments), null, e.outil);
  assert.ok(GUIDE.workflows.yourcut_montage.length >= 5);
  assert.ok(GUIDE.erreurs.yourcut_approval_required);
  assert.ok(GUIDE.erreurs.tool_not_available);
});

test("relais audit 03 : préfixe yourcut. toléré, vide n'écrase pas, poll heartbeat, unsupported enrichi", async () => {
  // Préfixe + espaces + doublons normalisés ; exclu préfixé toujours refusé.
  assert.deepEqual(
    safeCapabilities(["yourcut.project_list", " project_list ", "yourcut.community_catalog", "shell", 42]),
    ["project_list"]);
  let t = Date.parse("2026-12-23T00:00:00Z");
  const svc = createYourcutDeviceService({
    store: createStore({ storeMemory: true }), now: () => t, subjectPepper: SECRET });
  const pairing = await svc.pairingStart("user-audit03");
  const claim = await svc.pairingClaim(pairing.code, {
    deviceName: "YC web",
    capabilities: ["yourcut.project_list", "yourcut.timeline_get", "yourcut.community_catalog"],
  });
  assert.deepEqual(claim.capabilities, ["project_list", "timeline_get"]);
  assert.equal(claim.capabilities_received, 3);
  assert.equal(claim.capabilities_warning, undefined);
  const device = await svc.authenticateDevice(claim.device_id, claim.device_token);

  // Poll sans capacités : heartbeat autoritatif, lastSeen avance seul.
  t += 5 * 60_000;
  const idle = await svc.poll(device, {});
  assert.equal(idle.status, "idle");
  assert.equal(idle.last_seen_at, new Date(t).toISOString());
  assert.deepEqual(idle.capabilities, ["project_list", "timeline_get"]);
  const status = await svc.deviceStatus("user-audit03");
  assert.equal(status.devices[0].online, true);
  assert.equal(status.devices[0].last_seen_at, new Date(t).toISOString());

  // Poll vide / mal formaté : capacités connues conservées + warning.
  for (const bad of [[], ["yourcut.community_catalog", "nimporte"]]) {
    const r = await svc.poll(device, { capabilities: bad });
    assert.equal(r.capabilities_warning, "empty_ignored");
    assert.deepEqual(r.capabilities, ["project_list", "timeline_get"]);
  }
  // Poll valide préfixé : remplace.
  const replaced = await svc.poll(device, { capabilities: ["yourcut.project_list"] });
  assert.deepEqual(replaced.capabilities, ["project_list"]);
  assert.equal(replaced.capabilities_received, 1);

  // unsupported_action enrichi : action manquante vs capacités vides.
  const err = await svc.dispatch("user-audit03", "yourcut.timeline_get",
    { project_id: "p1" }, { waitMs: 0, grantedScopes: ["quantum:yourcut:read"] }).catch((e) => e);
  assert.equal(err.code, "unsupported_action");
  assert.equal(err.details.action, "timeline_get");
  assert.equal(err.details.next_action, "update_or_relink_device");
  assert.equal(err.details.devices[0].device_id, claim.device_id);
  assert.equal(err.details.devices[0].capabilities_count, 1);
  assert.equal(err.details.devices[0].online, true);
  assert.ok(err.details.devices[0].last_seen_at);

  const pairing2 = await svc.pairingStart("user-vide");
  const claim2 = await svc.pairingClaim(pairing2.code,
    { deviceName: "YC", capabilities: ["yourcut.community_catalog"] });
  assert.deepEqual(claim2.capabilities, []);
  assert.equal(claim2.capabilities_received, 1);
  assert.equal(claim2.capabilities_warning, "none_accepted");
  const err2 = await svc.dispatch("user-vide", "yourcut.project_list", {},
    { waitMs: 0, grantedScopes: ["quantum:yourcut:read"] }).catch((e) => e);
  assert.equal(err2.code, "unsupported_action");
  assert.equal(err2.details.next_action, "reopen_yourcut_and_poll");
  assert.equal(err2.details.devices[0].capabilities_count, 0);
});
