/** Lot appairage + navigation directe Quantum Search (relais serveur). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryStore } from "../src/store.js";
import { createSearchDeviceService, assertCommandArgsSafe } from "../src/search-device.js";
import { TOOLS, toolByName, runTool } from "../src/tools.js";
import { createApp } from "../src/app.js";

function svc() {
  return createSearchDeviceService({ store: new MemoryStore(), baseUrl: "https://quantum-mcp.example" });
}
async function paired(service, subject = "user-1") {
  const start = await service.pairingStart(subject);
  const claim = await service.pairingClaim(start.code, { deviceName: "Tablette", appVersion: "0.3.0", capabilities: ["tabs.list"] });
  const device = await service.authenticateDevice(claim.device_id, claim.device_token);
  return { start, claim, device };
}

test("outils search.* présents avec scopes lecture/écriture", () => {
  for (const n of ["search.device_status", "search.pairing_start", "search.tabs_list", "search.tab_read",
    "search.tab_open", "search.tab_navigate", "search.web_search", "search.page_click", "search.page_type",
    "search.page_scroll", "search.bookmarks_list", "search.history_search", "search.live_events",
    "search.session_control", "search.command_status", "search.device_revoke"]) {
    assert.ok(toolByName(n), n);
  }
  assert.equal(toolByName("search.tabs_list").scope, "quantum:search:read");
  assert.equal(toolByName("search.page_click").scope, "quantum:search:write");
  assert.ok(TOOLS.length >= 50);
});

test("sans appareil lié: device_not_linked honnête, jamais de contenu inventé", async () => {
  const service = svc();
  const r = await service.dispatch("user-1", "tabs.list", {}, { waitMs: 0 });
  assert.equal(r.status, "device_not_linked");
  const ctx = { fetchImpl: async () => { throw new Error("no"); }, skillsIndex: [], chatBase: "https://x", now: () => Date.now(), subject: "user-1", scopes: ["quantum:full"], searchDevice: service, searchWaitMs: 0 };
  assert.equal((await runTool("search.tabs_list", {}, ctx)).status, "device_not_linked");
  assert.equal((await runTool("search.device_status", {}, ctx)).device_linked, false);
});

test("appairage complet: QR, usage unique, jeton, statut, révocation", async () => {
  const service = svc();
  const { start, claim } = await paired(service);
  assert.match(start.qr_payload, /quantum-search-pairing\/1/);
  await assert.rejects(() => service.pairingClaim(start.code), /inconnu/);
  assert.equal(await service.authenticateDevice(claim.device_id, "faux"), null);
  const status = await service.deviceStatus("user-1");
  assert.equal(status.device_linked, true);
  assert.equal(status.devices[0].online, true);
  assert.deepEqual(await service.revokeDevice("user-1", claim.device_id), { revoked: true, device_id: claim.device_id });
  assert.equal(await service.authenticateDevice(claim.device_id, claim.device_token), null);
  assert.equal((await service.deviceStatus("user-1")).device_linked, false);
});

test("commande bout en bout: dispatch -> poll -> résultat + journal live expurgé", async () => {
  const service = svc();
  const { device } = await paired(service);
  const pending = await service.dispatch("user-1", "tab.navigate", { tabId: "tab-1", url: "https://exemple.fr/page" }, { waitMs: 0 });
  assert.equal(pending.status, "pending");
  assert.equal(pending.requires_approval, true);
  const polled = await service.poll(device);
  assert.equal(polled.command.action, "tab.navigate");
  assert.equal(polled.command.requires_approval, true);
  await service.reportResult(device, polled.command.command_id, {
    ok: true, data: { tabId: "tab-1", url: "https://exemple.fr/page?token=secret123" },
    events: [{ type: "narration", narration: "Je navigue", url: "https://exemple.fr/?auth=xyz" },
             { type: "cursor", cursor: { x: 2, y: 0.5 } }],
  });
  const done = await service.commandStatus("user-1", pending.command_id);
  assert.equal(done.status, "done");
  assert.ok(!JSON.stringify(done).includes("secret123"));
  const live = await service.liveEvents("user-1", {});
  assert.equal(live.events.length, 2);
  assert.ok(!JSON.stringify(live).includes("auth=xyz"));
  assert.deepEqual(live.events[1].cursor, { x: 1, y: 0.5 });
  // Double résultat refusé (idempotent).
  assert.equal((await service.reportResult(device, pending.command_id, { ok: true, data: {} })).accepted, false);
});

test("pause/arrêt: aucune commande délivrée, reprise relance", async () => {
  const service = svc();
  const { device } = await paired(service);
  await service.sessionControl("user-1", "pause");
  assert.equal((await service.dispatch("user-1", "tabs.list", {}, { waitMs: 0 })).status, "paused");
  assert.equal((await service.poll(device)).command, null);
  await service.sessionControl("user-1", "resume");
  assert.equal((await service.dispatch("user-1", "tabs.list", {}, { waitMs: 0 })).status, "pending");
  await service.sessionControl("user-1", "stop");
  assert.equal((await service.dispatch("user-1", "tabs.list", {}, { waitMs: 0 })).status, "stopped");
  assert.equal((await service.poll(device)).session_state, "stopped");
});

test("garde-fous serveur: sensible/paiement/mdp/captcha refusés avant file", async () => {
  const service = svc();
  await paired(service);
  for (const [action, args] of [
    ["tab.navigate", { tabId: "t", url: "https://banque.exemple.fr/" }],
    ["tab.open", { url: "https://exemple.fr/checkout" }],
    ["page.click", { tabId: "t", selector: "#pay", label: "Payer" }],
    ["page.type", { tabId: "t", selector: "#password", text: "x" }],
    ["page.click", { tabId: "t", selector: "#captcha", label: "Captcha" }],
  ]) {
    const r = await service.dispatch("user-1", action, args, { waitMs: 0 }).catch((e) => ({ status: "blocked", code: e.code }));
    assert.equal(r.code, "POLICY_BLOCKED", action);
  }
  assert.throws(() => assertCommandArgsSafe("tab.open", { url: "javascript:alert(1)" }), /Schéma/);
});

test("endpoints HTTP relais: claim, poll sans jeton refusé, heartbeat", async () => {
  const store = new MemoryStore();
  const app = createApp({
    secret: "test-secret-0123456789-0123456789-abcd",
    bridgeSecret: "bridge-secret-0123456789-0123456789",
    store, trustProxy: true,
    fetchImpl: async () => { throw new Error("no fetch"); },
  });
  const headers = { host: "quantum-mcp.example", "x-forwarded-proto": "https", "content-type": "application/json" };
  const service = createSearchDeviceService({ store, baseUrl: "https://quantum-mcp.example" });
  const start = await service.pairingStart("user-http");
  const claimRes = await app.handle({ method: "POST", url: "/search/pair/claim", headers,
    body: JSON.stringify({ code: start.code, device_name: "Tél", app_version: "0.3.0", capabilities: ["tabs.list"] }) });
  assert.equal(claimRes.status, 200);
  const claim = JSON.parse(claimRes.body);
  assert.ok(claim.device_token);
  const badPoll = await app.handle({ method: "POST", url: "/search/device/poll", headers,
    body: JSON.stringify({ device_id: claim.device_id }) });
  assert.equal(badPoll.status, 401);
  const hb = await app.handle({ method: "POST", url: "/search/device/heartbeat",
    headers: { ...headers, authorization: `Bearer ${claim.device_token}` },
    body: JSON.stringify({ device_id: claim.device_id, capabilities: ["tabs.list", "page.read"] }) });
  assert.equal(hb.status, 200);
  assert.equal(JSON.parse(hb.body).session_state, "running");
  // Bouton Pause dans l'app.
  const pause = await app.handle({ method: "POST", url: "/search/device/session",
    headers: { ...headers, authorization: `Bearer ${claim.device_token}` },
    body: JSON.stringify({ device_id: claim.device_id, control: "pause" }) });
  assert.equal(JSON.parse(pause.body).session_state, "paused");
});

test("résultat appareil: URL expurgée (credentials, token, fragment)", async () => {
  const service = svc();
  const { claim, device } = await paired(service);
  const pending = await service.dispatch("user-1", "tabs.list", {}, { waitMs: 0 });
  assert.equal(pending.status, "pending");
  await service.reportResult(device, pending.command_id, {
    ok: true,
    data: { tabs: [{ id: "t1", url: "https://user:pass@app.example/?token=SECRET123#access_token=SECRET456" }] },
  });
  const status = await service.commandStatus("user-1", pending.command_id);
  assert.ok(!JSON.stringify(status).includes("SECRET"), JSON.stringify(status));
  assert.ok(claim.device_id);
});
