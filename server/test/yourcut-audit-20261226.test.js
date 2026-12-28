// Audit MCP unique 2026-12-26 (demande Mahmoudi) : chaque outil
// YourCut exposé doit être réellement appelable via le MCP Quantum.
// Preuves locales, store mémoire, aucun réseau :
// 1. 127 dispatch + 7 méta listés, exemples d'arguments valides,
//    descriptions de paramètres en français (y compris imbriquées).
// 2. Sans appareil et sans élicitation déclarée : chaque outil répond
//    device_not_linked proprement (plus aucun approval_channel_required
//    pour les écritures YourCut : l'approbation humaine signée sur
//    l'appareil reste obligatoire en aval).
// 3. Avec appareil lié simulé : les 127 commandes sont dispatchées,
//    reçues au poll avec leurs arguments exacts, et le résultat de
//    l'appareil revient à l'appelant (status done).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { createApp } from "../src/app.js";
import { TOOLS, toolByName, validateToolArguments } from "../src/tools.js";
import {
  YOURCUT_WIRED_TOOLS, YOURCUT_ACTIONS, yourcutExampleArguments,
} from "../src/yourcut-tools.js";

const SECRET = "test-secret-0123456789-0123456789-abcd";
const BRIDGE = "bridge-secret-0123456789-0123456789-wxyz";
const H = { host: "quantum-mcp.example", "x-forwarded-proto": "https" };
const b64 = (b) => Buffer.from(b).toString("base64url");

function makeApp(now) {
  return createApp({
    secret: SECRET, bridgeSecret: BRIDGE,
    yourcutPepper: "pepper-dedie-test-0123456789-0123456789",
    storeMemory: true, ...(now ? { now } : {}),
    // 127 appels d'audit > limite prod 120/min : relevée en test seulement.
    rateLimits: { mcpToolCall: { limit: 1000, windowSec: 60 } },
    fetchImpl: async () => { throw new Error("offline"); },
    skillsIndex: [],
  });
}
const post = (app, path, data, headers = {}) => app.handle({
  method: "POST", url: path,
  headers: { ...H, "content-type": "application/json", ...headers },
  body: JSON.stringify(data),
});
async function tokenFor(app) {
  const reg = await post(app, "/register",
    { redirect_uris: ["https://client.example/callback"], client_name: "Audit" });
  const clientId = JSON.parse(reg.body).client_id;
  const verifier = b64(randomBytes(32));
  const challenge = b64(createHash("sha256").update(verifier).digest());
  const scope = "quantum:yourcut:read quantum:yourcut:write";
  const qs = new URLSearchParams({
    response_type: "code", client_id: clientId,
    redirect_uri: "https://client.example/callback",
    code_challenge: challenge, code_challenge_method: "S256",
    state: "e", scope,
  }).toString();
  const auth = await app.handle({ method: "GET", url: `/authorize?${qs}`, headers: H });
  const req = JSON.parse(Buffer.from(
    new URL(auth.headers.location).searchParams.get("req").split(".")[0],
    "base64url").toString());
  const iat = Math.floor(Date.now() / 1000);
  const payload = {
    typ: "bridge_assertion", iss: "quantum-chat", aud: "quantum-mcp",
    sub: "user-audit", decision: "allow", scope,
    client_id: req.client_id, redirect_uri: req.redirect_uri,
    state: req.state, code_challenge: req.code_challenge,
    code_challenge_method: "S256", resource: req.resource,
    callback: req.callback, req_jti: req.jti,
    iat, exp: iat + 120, jti: randomUUID(),
  };
  const body = b64(JSON.stringify(payload));
  const assertion = `${body}.${b64(createHmac("sha256", BRIDGE).update(body).digest())}`;
  const cb = await app.handle({ method: "POST", url: "/bridge/callback",
    headers: { ...H, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ assertion }).toString() });
  const code = new URL(cb.headers.location).searchParams.get("code");
  const tok = await app.handle({ method: "POST", url: "/token",
    headers: { ...H, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code", code, client_id: clientId,
      redirect_uri: "https://client.example/callback",
      code_verifier: verifier, resource: "https://quantum-mcp.example/mcp",
    }).toString() });
  return JSON.parse(tok.body).access_token;
}
const mcp = async (app, token, method, params) => JSON.parse(
  (await post(app, "/mcp", { jsonrpc: "2.0", id: 1, method, params },
    { authorization: `Bearer ${token}` })).body);

test("audit : 127 dispatch + 7 méta, exemples valides, descriptions FR", () => {
  assert.equal(YOURCUT_WIRED_TOOLS.length, 127);
  assert.equal(TOOLS.filter((t) => t.name.startsWith("yourcut.")).length, 134);
  assert.equal(TOOLS.length, 248); // 241 + 7 control.* (Quantum Control 2026-12-28)
  for (const tool of YOURCUT_WIRED_TOOLS) {
    const def = toolByName(tool.name);
    assert.ok(def, tool.name);
    const args = yourcutExampleArguments(tool);
    assert.equal(validateToolArguments(def, args), null,
      `${tool.name} exemple invalide: ${JSON.stringify(args)}`);
    for (const [param, schema] of Object.entries(
        def.inputSchema.properties ?? {}))
      assert.ok(schema.description, `${tool.name}.${param} sans description`);
  }
  // Vocabulaires fermés (avant : chaînes libres inutilisables).
  assert.deepEqual(toolByName("yourcut.job_start")
    .inputSchema.properties.kind.enum, ["qa_report", "render"]);
  const kinds = toolByName("yourcut.audio_session_update")
    .inputSchema.properties.operations.items.properties.kind.enum;
  assert.equal(kinds.length, 49);
  assert.ok(kinds.includes("track_create"));
  // Descriptions françaises, y compris imbriquées (operations oneOf).
  assert.match(toolByName("yourcut.project_list")
    .inputSchema.properties.limit.description, /Nombre maximum/);
  const ops = toolByName("yourcut.timeline_apply_operations")
    .inputSchema.properties.operations.items.oneOf;
  assert.ok(ops.length >= 21);
  for (const branch of ops)
    for (const [param, schema] of Object.entries(
        branch.properties.params.properties))
      assert.ok(schema.description, `operation.${param} sans description`);
});

test("audit : sans appareil ni élicitation, 127 réponses device_not_linked propres", async () => {
  const app = makeApp();
  const token = await tokenFor(app);
  for (const tool of YOURCUT_WIRED_TOOLS) {
    const r = await mcp(app, token, "tools/call",
      { name: tool.name, arguments: yourcutExampleArguments(tool) });
    const sc = r.result?.structuredContent ?? {};
    assert.equal(sc.status, "device_not_linked",
      `${tool.name}: ${JSON.stringify(sc).slice(0, 200)}`);
    assert.equal(sc.device_linked, false, tool.name);
  }
});

test("audit : appareil lié, les 127 commandes dispatchées et répondues", async () => {
  let t = Date.now();
  const app = makeApp(() => t);
  const token = await tokenFor(app);
  const pairing = (await mcp(app, token, "tools/call",
    { name: "yourcut.pairing_start", arguments: {} }))
    .result.structuredContent;
  const claimRes = await post(app, "/yourcut/pair/claim", {
    code: pairing.code, device_name: "YourCut audit",
    capabilities: YOURCUT_ACTIONS,
  });
  assert.equal(claimRes.status, 200, claimRes.body);
  const claim = JSON.parse(claimRes.body);
  assert.equal(claim.capabilities.length, 127);
  const deviceHeaders = { authorization: `Bearer ${claim.device_token}` };

  let done = 0;
  for (const tool of YOURCUT_WIRED_TOOLS) {
    const args = yourcutExampleArguments(tool);
    const callPromise = mcp(app, token, "tools/call",
      { name: tool.name, arguments: args });
    let command = null;
    for (let i = 0; i < 60 && !command; i++) {
      const poll = await post(app, "/yourcut/device/poll",
        { device_id: claim.device_id, capabilities: YOURCUT_ACTIONS },
        deviceHeaders);
      const body = JSON.parse(poll.body);
      command = body.command;
      if (!command && body.verification_pending) t += 5_000;
      else if (!command) await new Promise((r) => setTimeout(r, 10));
    }
    assert.ok(command, `${tool.name}: aucune commande au poll`);
    assert.equal(command.action, tool.name.slice("yourcut.".length));
    assert.deepEqual(command.args, args, `${tool.name}: arguments exacts`);
    const resultRes = await post(app, "/yourcut/device/result", {
      device_id: claim.device_id, command_id: command.command_id,
      ok: true, result: { audit_echo: tool.name },
    }, deviceHeaders);
    assert.equal(resultRes.status, 200, resultRes.body);
    const sc = (await callPromise).result.structuredContent;
    assert.equal(sc.status, "done", `${tool.name}: ${JSON.stringify(sc)}`);
    assert.equal(sc.audit_echo, tool.name);
    done++;
  }
  assert.equal(done, 127);
});
