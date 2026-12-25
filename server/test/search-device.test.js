/** Lot appairage + navigation directe Quantum Search (relais serveur). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryStore } from "../src/store.js";
import { createSearchDeviceService, assertCommandArgsSafe, DEVICE_ACTIONS } from "../src/search-device.js";
import { TOOLS, toolByName, runTool } from "../src/tools.js";
import { createApp } from "../src/app.js";

function svc() {
  return createSearchDeviceService({ store: new MemoryStore(), baseUrl: "https://quantum-mcp.example", signingSecret: "test-signing-secret-0123456789-abcdef" });
}
async function paired(service, subject = "user-1") {
  const start = await service.pairingStart(subject);
  const claim = await service.pairingClaim(start.code, { deviceName: "Tablette", appVersion: "0.3.0", capabilities: Object.keys(DEVICE_ACTIONS) });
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
  assert.equal(pending.requires_approval, false); // permission app IA
  const polled = await service.poll(device);
  assert.equal(polled.command.action, "tab.navigate");
  assert.equal(polled.command.requires_approval, false);
  assert.equal(polled.command.approval_source, "mcp_client_tool_permission");
  await service.reportResult(device, polled.command.command_id, {
    ok: true, approval: { decision: "approved_client", approval_hash: polled.command.approval_hash }, data: { tabId: "tab-1", url: "https://exemple.fr/page?token=secret123" },
    events: [{ type: "narration", narration: "Je navigue", url: "https://exemple.fr/?auth=xyz" },
             { type: "cursor", cursor: { x: 2, y: 0.5 } }],
  });
  const done = await service.commandStatus("user-1", pending.command_id);
  assert.equal(done.status, "done");
  assert.ok(!JSON.stringify(done).includes("secret123"));
  const live = await service.liveEvents("user-1", {});
  assert.equal(live.events.length, 4); // dispatch + delivered (claim) + 2 événements appareil
  assert.equal(live.events[1].type, "delivered");
  assert.ok(!JSON.stringify(live).includes("auth=xyz"));
  assert.deepEqual(live.events[3].cursor, { x: 1, y: 0.5 });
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

// --- Durcissement sécurité 2026-12-20 (S3 + P4, côté serveur) ---
const blockedCode = (fn) => { try { fn(); return null; } catch (e) { return e.code; } };

test("domaines sensibles BE/FR/mail/santé/admin bloqués même tout accepter", () => {
  const urls = [
    "https://belfius.be/", "https://www.kbc.be/fr", "https://ing.be/", "https://bnpparibasfortis.be/",
    "https://argenta.be/", "https://revolut.com/", "https://wise.com/", "https://cm.be/",
    "https://solidaris.be/", "https://icloud.com/mail", "https://drive.google.com/",
    "https://github.com/settings/profile", "https://outlook.com/", "https://accounts.google.com/",
    "https://doctolib.fr/", "https://gmail.com./", "https://mail.google.com./",
    "https://exemple.fr/login", "https://exemple.fr/mon-compte", "https://exemple.fr/webmail/",
    "https://exemple.fr/%6cogin", "https://admin.exemple.fr/", "https://myminfin.be/",
    "https://itsme.be/", "https://www.paypal.com/checkout", "https://exemple.fr/paiement",
  ];
  for (const url of urls) {
    assert.equal(blockedCode(() => assertCommandArgsSafe("tab.navigate", { tabId: "t", url })), "POLICY_BLOCKED", url);
    assert.equal(blockedCode(() => assertCommandArgsSafe("bookmarks.add", { url })), "POLICY_BLOCKED", url);
  }
  // Faux positifs S3 : ne pas bloquer.
  for (const url of ["https://accountant.exemple.fr/", "https://compte-rendu.exemple.fr/",
                     "https://author.exemple.fr/", "https://cafe.exemple.fr/", "https://exemple.fr/articles/login-guide"]) {
    assert.equal(assertCommandArgsSafe("tab.open", { url }), true, url);
  }
  // Aucun drapeau ne lève le blocage.
  assert.equal(blockedCode(() => assertCommandArgsSafe("tab.open", { url: "https://belfius.be/", acceptAll: true })), "POLICY_BLOCKED");
  assert.equal(blockedCode(() => assertCommandArgsSafe("page.click", { tabId: "t", selector: "#x", approvalMode: "never" })), "POLICY_BLOCKED");
});

test("anti-SSRF serveur : IP littérales, IPv6 mappée, localhost, interne, http, ports", () => {
  const urls = [
    "https://127.0.0.1/", "https://2130706433/", "https://0x7f000001/", "https://0177.0.0.1/",
    "https://169.254.169.254/latest/meta-data/", "https://[::1]/", "https://[::ffff:127.0.0.1]/",
    "https://[::ffff:7f00:1]/", "https://[::ffff:a9fe:a9fe]/", "https://[fe80::1]/", "https://[fd00::1]/",
    "https://192.168.1.1/", "https://10.0.0.5/", "https://8.8.8.8/", "https://localhost/",
    "https://foo.localhost/", "https://nas.local/", "https://intranet/", "https://serveur.corp/",
    "http://exemple.fr/", "https://exemple.fr:8080/", "https://user:pass@exemple.fr/",
    "file:///etc/passwd", "javascript:alert(1)", "data:text/html,x",
  ];
  for (const url of urls) {
    assert.ok(blockedCode(() => assertCommandArgsSafe("tab.open", { url })), url);
  }
});

test("anti-exfiltration : URL, texte tapé, requête", () => {
  for (const url of [
    "https://exemple.fr/collect?data=SECRET", "https://exemple.fr/?token=abc",
    "https://exemple.fr/?email=a@b.be", "https://exemple.fr/?x=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature",
    "https://exemple.fr/page#access_token=xyz",
    `https://${"a".repeat(45)}.exemple.fr/`,
    "https://exemple.fr/?next=abcdefghijklmnopqrstuvwxyz0123456789ABCD",
  ]) assert.equal(blockedCode(() => assertCommandArgsSafe("tab.open", { url })), "POLICY_BLOCKED", url);
  assert.equal(assertCommandArgsSafe("tab.open", { url: "https://exemple.fr/recherche?q=meteo&page=2" }), true);
  const type = (text, fieldType = "text") => blockedCode(() =>
    assertCommandArgsSafe("page.type", { tabId: "t", selector: "#f", fieldType, text }));
  assert.equal(type("Bearer abcdefgh12345678"), "POLICY_BLOCKED");
  assert.equal(type("BE68 5390 0754 7034"), "POLICY_BLOCKED"); // IBAN
  assert.equal(type("4242 4242 4242 4242"), "POLICY_BLOCKED"); // carte Luhn
  assert.equal(type("123456"), "POLICY_BLOCKED"); // OTP/PIN
  assert.equal(type("bonjour le monde"), null);
  assert.equal(type("a@b.be", "email"), null);
  assert.equal(type("a@b.be", "text"), "POLICY_BLOCKED");
  assert.equal(blockedCode(() => assertCommandArgsSafe("search.web", { query: "secret a@b.be" })), "POLICY_BLOCKED");
  assert.equal(blockedCode(() => assertCommandArgsSafe("search.web", { query: "ghp_1234567890abcdefghij" })), "POLICY_BLOCKED");
});

test("privé/mdp/paiement/captcha/cookies bloqués, saisie fail-closed", () => {
  for (const [action, args] of [
    ["tab.read", { tabId: "private-1" }],
    ["page.click", { tabId: "t", selector: "#btn", label: "Accepter tout" }],
    ["page.click", { tabId: "t", selector: "#btn", label: "Accept all" }],
    ["page.click", { tabId: "t", selector: "#btn", label: "J'accepte" }],
    ["page.click", { tabId: "t", selector: "#cookie-accept-all", label: "Continuer" }],
    ["page.click", { tabId: "t", selector: "#btn", label: "Refuser les cookies" }],
    ["page.click", { tabId: "t", selector: "#btn", label: "Je ne suis pas un robot" }],
    ["page.click", { tabId: "t", selector: "#btn", label: "Se connecter" }],
    ["page.click", { tabId: "t", selector: "#btn", label: "Confirmer le paiement" }],
    ["page.type", { tabId: "t", selector: "#f", text: "x" }], // fieldType absent
    ["page.type", { tabId: "t", selector: "#f", fieldType: "password", text: "x" }],
    ["page.type", { tabId: "t", selector: "#password", fieldType: "text", text: "x" }],
    ["page.type", { tabId: "t", selector: "#f", fieldType: "hidden", text: "x" }],
  ]) assert.equal(blockedCode(() => assertCommandArgsSafe(action, args)), "POLICY_BLOCKED", JSON.stringify(args));
  assert.equal(blockedCode(() => assertCommandArgsSafe("tabs.list", { incognitoMode: true })), "POLICY_BLOCKED");
  assert.equal(blockedCode(() => assertCommandArgsSafe("tabs.list", { inconnu: 1 })), "VALIDATION_ERROR");
});

test("session fail-closed : clé absente/invalide = stopped, reprise explicite", async () => {
  const store = new MemoryStore();
  const service = createSearchDeviceService({ store, baseUrl: "https://quantum-mcp.example" });
  const { claim, device } = await paired(service);
  // Perte/expiration de la clé session (P4 R4).
  await store.delete(`search-session:${claim.device_id}`);
  assert.equal(await service.sessionState(claim.device_id), "stopped");
  assert.equal((await service.dispatch("user-1", "tabs.list", {}, { waitMs: 0 })).status, "stopped");
  assert.equal((await service.poll(device)).command, null);
  assert.equal((await service.heartbeat(device, {})).session_state, "stopped");
  await service.sessionControl("user-1", "start");
  assert.equal((await service.dispatch("user-1", "tabs.list", {}, { waitMs: 0 })).status, "pending");
});

test("révocation non ressuscitable : auth/heartbeat concurrents, poll/result coupés", async () => {
  // Store à copie JSON (type Upstash/fichier) qui expose la race P4 R3,
  // masquée par MemoryStore (aliasing). Écriture appareil retardée.
  const inner = new MemoryStore();
  const copy = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
  let delayDeviceSet = false;
  const store = {
    get: async (k) => copy(await inner.get(k)),
    set: async (k, v, ttl) => { if (delayDeviceSet && k.startsWith("search-device:")) await new Promise((r) => setTimeout(r, 60)); return inner.set(k, copy(v), ttl); },
    setIfAbsent: (k, v, ttl) => inner.setIfAbsent(k, copy(v), ttl),
    delete: (k) => inner.delete(k),
    consume: async (k) => copy(await inner.consume(k)),
  };
  const service = createSearchDeviceService({ store, baseUrl: "https://quantum-mcp.example" });
  const { claim, device } = await paired(service);
  // Correctif événementiel (quota) : lastSeenAt n'est réécrit que s'il
  // date de plus de 60 s (LAST_SEEN_WRITE_MS). Appareil fraîchement
  // appairé = lastSeenAt frais = aucune écriture à retarder : l'auth
  // se terminerait avant même le début de la révocation et réussirait
  // légitimement (elle précède la révocation, rien n'est ressuscité,
  // et heartbeat/poll/result ci-dessous relisent le tombstone). Pour
  // exercer la course visée — écriture lastSeenAt concurrente à la
  // révocation, coupée par la re-vérification du tombstone après
  // écriture — on vieillit lastSeenAt au-delà du seuil de throttle.
  const stored = await inner.get(`search-device:${claim.device_id}`);
  stored.lastSeenAt = new Date(Date.now() - 61_000).toISOString();
  await inner.set(`search-device:${claim.device_id}`, stored, 90 * 24 * 3600);
  delayDeviceSet = true;
  const authPromise = service.authenticateDevice(claim.device_id, claim.device_token);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(await service.revokeDevice("user-1", claim.device_id), { revoked: true, device_id: claim.device_id });
  assert.equal(await authPromise, null); // auth concurrente ne réussit pas
  delayDeviceSet = false;
  assert.equal(await service.authenticateDevice(claim.device_id, claim.device_token), null);
  assert.equal(await service.heartbeat(device, {}), null);
  assert.equal((await service.poll(device)).command, null);
  await assert.rejects(() => service.reportResult(device, "cmd_x", { ok: true, data: {} }), /révoqué/);
  assert.equal((await service.deviceStatus("user-1")).device_linked, false);
});

test("11e appareil : le plus ancien est révoqué, pas orphelin authentifiable", async () => {
  const service = svc();
  const claims = [];
  for (let i = 0; i < 11; i++) claims.push((await paired(service)).claim);
  assert.equal(await service.authenticateDevice(claims[0].device_id, claims[0].device_token), null);
  assert.ok(await service.authenticateDevice(claims[10].device_id, claims[10].device_token));
  assert.equal((await service.deviceStatus("user-1")).devices.length, 10);
});

test("approbation exacte : hash lié aux args, résumé sans texte brut, re-validation au poll", async () => {
  const service = svc();
  const { device } = await paired(service);
  const a = await service.dispatch("user-1", "page.type",
    { tabId: "t", selector: "#q", fieldType: "search", text: "meteo bruxelles" }, { waitMs: 0 });
  const polled = await service.poll(device);
  assert.equal(polled.command.approval_hash, a.approval_hash);
  assert.equal(polled.command.approval_summary.approval_scope, "exact-action");
  assert.equal(polled.command.approval_summary.text_length, 15);
  assert.ok(!JSON.stringify(polled.command.approval_summary).includes("meteo"));
  const b = await service.dispatch("user-1", "page.type",
    { tabId: "t", selector: "#q", fieldType: "search", text: "autre texte" }, { waitMs: 0 });
  assert.notEqual(b.approval_hash, a.approval_hash);
});

test("résultats : favoris/onglets sensibles et privés retirés, query expurgée", async () => {
  const service = svc();
  const { device } = await paired(service);
  const pending = await service.dispatch("user-1", "bookmarks.list", {}, { waitMs: 0 });
  await service.reportResult(device, pending.command_id, { ok: true, data: {
    bookmarks: [
      { id: "1", url: "https://exemple.fr/page?x=SECRETVALUE&lang=fr" },
      { id: "2", url: "https://belfius.be/" },
      { id: "3", url: "https://exemple.fr/", privateBrowsing: true },
    ],
    privateTabsHidden: 3,
    note: "Bearer abcdefgh12345678",
  } });
  const done = await service.commandStatus("user-1", pending.command_id);
  const s = JSON.stringify(done);
  assert.ok(!s.includes("SECRETVALUE") && !s.includes("belfius") && !s.includes("abcdefgh12345678"), s);
  assert.equal(done.result.bookmarks.length, 1);
  assert.equal(done.untrusted_content, true);
});

test("QR signé + pairing_status pending->claimed, QR altéré refusé", async () => {
  const service = svc();
  const start = await service.pairingStart("user-qr");
  assert.equal(start.qr_signed, true);
  assert.equal((await service.pairingStatus("user-qr", start.pairing_id)).status, "pending");
  assert.equal((await service.pairingStatus("autre", start.pairing_id)).status, "unknown");
  const qr = JSON.parse(start.qr_payload);
  const altered = JSON.stringify({ ...qr, account: "attaquant" });
  await assert.rejects(() => service.pairingClaim(start.code, { qrPayload: altered }), /QR invalide/);
  const alteredSigned = JSON.stringify({ ...qr, exp: qr.exp + 999999 });
  await assert.rejects(() => service.pairingClaim(start.code, { qrPayload: alteredSigned }), /QR invalide/);
  // QR altéré ne brûle pas le code: claim valide ensuite OK
  const claimOk = await service.pairingClaim(start.code, { qrPayload: start.qr_payload });
  assert.ok(claimOk.device_token);
  const start2 = await service.pairingStart("user-qr");
  const claim = await service.pairingClaim(start2.code, { qrPayload: start2.qr_payload, deviceName: "T" });
  assert.ok(claim.device_token);
  const st = await service.pairingStatus("user-qr", start2.pairing_id);
  assert.equal(st.status, "claimed");
  assert.equal(st.device_id, claim.device_id);
});

test("reçu approbation: mutante sans reçu/hash faux refusée, refus utilisateur accepté", async () => {
  const service = svc();
  const { device } = await paired(service);
  const p1 = await service.dispatch("user-1", "tab.open", { url: "https://exemple.fr/" }, { waitMs: 0 });
  const c1 = (await service.poll(device)).command;
  const r1 = await service.reportResult(device, c1.command_id, { ok: true, data: {} });
  assert.equal(r1.accepted, false);
  assert.equal((await service.commandStatus("user-1", p1.command_id)).status, "failed");
  const p2 = await service.dispatch("user-1", "tab.open", { url: "https://exemple.fr/2" }, { waitMs: 0 });
  const c2 = (await service.poll(device)).command;
  const r2 = await service.reportResult(device, c2.command_id, { ok: true, data: {}, approval: { decision: "approved_client", approval_hash: "0".repeat(64) } });
  assert.equal(r2.accepted, false);
  const p3 = await service.dispatch("user-1", "tab.open", { url: "https://exemple.fr/3" }, { waitMs: 0 });
  const c3 = (await service.poll(device)).command;
  const r3 = await service.reportResult(device, c3.command_id, { ok: false, error: "approval_denied" });
  assert.equal(r3.accepted, true);
  assert.equal((await service.commandStatus("user-1", p3.command_id)).status, "failed");
});

test("live-view: approbation requise, lecture seule, révoqué à stop/révocation", async () => {
  const service = svc();
  const { device, claim } = await paired(service);
  await assert.rejects(() => service.liveViewToken("user-1", {}), /approbation/);
  const issued = await service.liveViewToken("user-1", { approved: true, ttlSec: 60 });
  assert.equal(issued.control, false);
  assert.ok(issued.view_token);
  await service.appendJournal(claim.device_id, [{ type: "narration", narration: "vue" }]);
  const view = await service.liveViewEvents(issued.view_token, {});
  assert.equal(view.events.length, 1);
  assert.equal(await service.liveViewEvents("jeton-invente-1234567890", {}), null);
  await service.sessionControl("user-1", "stop");
  assert.equal(await service.liveViewEvents(issued.view_token, {}), null);
  await service.sessionControl("user-1", "start");
  const issued2 = await service.liveViewToken("user-1", { approved: true });
  await service.revokeDevice("user-1", claim.device_id);
  assert.equal(await service.liveViewEvents(issued2.view_token, {}), null);
});

test("kill-switch appareil collant: MCP ne peut pas relancer après stop appareil", async () => {
  const service = svc();
  const { claim } = await paired(service);
  await service.sessionControl("user-1", "stop", claim.device_id, { origin: "device" });
  const r = await service.sessionControl("user-1", "start");
  assert.equal(r.session_state, "stopped");
  assert.equal(r.status, "blocked");
  const r2 = await service.sessionControl("user-1", "start", claim.device_id, { origin: "device" });
  assert.equal(r2.session_state, "running");
});

test("routage par défaut: appareil en ligne récent, jamais l'ancien hors ligne", async () => {
  let t = Date.parse("2026-12-21T15:00:00Z");
  const service = createSearchDeviceService({ store: new MemoryStore(), baseUrl: "https://quantum-mcp.example", signingSecret: "test-signing-secret-0123456789-abcdef", now: () => t });
  const old = await paired(service);
  t += 10 * 60_000; // ancien appareil hors ligne (>90 s sans heartbeat)
  const fresh = await paired(service);
  const pending = await service.dispatch("user-1", "tab.open", { url: "https://youtube.com/" }, { waitMs: 0 });
  assert.equal(pending.device_id, fresh.claim.device_id);
  assert.notEqual(pending.device_id, old.claim.device_id);
  const status = await service.deviceStatus("user-1");
  assert.equal(status.active_device_id, fresh.claim.device_id);
  assert.equal(status.devices[0].device_id, fresh.claim.device_id);
  assert.equal(status.devices[0].online, true);
  const polled = await service.poll(fresh.device);
  assert.equal(polled.command.action, "tab.open");
  const done = await service.reportResult(fresh.device, polled.command.command_id, {
    ok: true, data: { url: "https://youtube.com/" },
    approval: { decision: "approved_session", approval_hash: polled.command.approval_hash },
  });
  assert.equal(done.accepted, true);
});

test("claim bail: commande jetée par l'app redélivrée après 30 s, jamais perdue", async () => {
  let t = Date.parse("2026-12-21T18:00:00Z");
  const service = createSearchDeviceService({ store: new MemoryStore(), baseUrl: "https://quantum-mcp.example", signingSecret: "test-signing-secret-0123456789-abcdef", now: () => t });
  const { device } = await paired(service);
  const pending = await service.dispatch("user-1", "tabs.list", {}, { waitMs: 0 });
  const first = await service.poll(device);
  assert.equal(first.command.command_id, pending.command_id);
  assert.equal(first.command.deliveries, 1);
  // Bail actif : pas de doublon pendant l'approbation/exécution.
  assert.equal((await service.poll(device)).command, null);
  // App build 108 : commande jetée (contrat plural), aucun résultat.
  t += 31_000;
  const again = await service.poll(device);
  assert.equal(again.command.command_id, pending.command_id);
  assert.equal(again.command.deliveries, 2);
  const st = await service.commandStatus("user-1", pending.command_id);
  assert.equal(st.deliveries, 2);
  assert.ok(st.delivered_at);
  const live = await service.liveEvents("user-1", {});
  assert.equal(live.events.filter((e) => e.type === "delivered").length, 2);
  await service.reportResult(device, pending.command_id, { ok: true, data: { tabs: [] } });
  t += 31_000;
  assert.equal((await service.poll(device)).command, null); // résultat reçu : plus de redélivrance
});

test("long-poll : commande livrée dès dispatch, sans attendre le timeout", async () => {
  const service = svc();
  const { device } = await paired(service);
  const t0 = Date.now();
  const polling = service.poll(device, { waitMs: 5000, capabilities: ["tabs.list", "page.snapshot"], appVersion: "0.3.0-114" });
  await new Promise((r) => setTimeout(r, 30));
  await service.dispatch("user-1", "tabs.list", {}, { waitMs: 0 });
  const polled = await polling;
  assert.equal(polled.transport, "long-poll");
  assert.equal(polled.command.action, "tabs.list");
  assert.ok(Date.now() - t0 < 1500, `long-poll trop lent: ${Date.now() - t0}ms`);
  const status = await service.deviceStatus("user-1");
  assert.equal(status.devices[0].app_version, "0.3.0-114");
  assert.ok(status.devices[0].capabilities.includes("page.snapshot"));
});

test("page.type contenteditable + submit acceptés, submit non booléen refusé", () => {
  assert.equal(assertCommandArgsSafe("page.type", {
    tabId: "2", selector: "div[contenteditable]", fieldType: "contenteditable",
    text: "Bonjour Duck", submit: true,
  }), true);
  assert.throws(() => assertCommandArgsSafe("page.type", {
    tabId: "2", selector: "textarea", fieldType: "textarea", text: "x", submit: "oui",
  }), /submit/);
});

// --- Zone B audit 05/06 : session origin/missing, next_action,
// --- garde capacité avant file, device_unknown ---
test("session absente ≠ arrêtée sur l'appareil : origin/updated/next_action exposés", async () => {
  const store = new MemoryStore();
  const service = createSearchDeviceService({ store, baseUrl: "https://quantum-mcp.example" });
  const { claim, device } = await paired(service);
  // Claim = confirmation sur l'appareil : origin device, running.
  let status = await service.deviceStatus("user-1");
  assert.equal(status.session.state, "running");
  assert.equal(status.session.origin, "device");
  assert.equal(status.session.missing, false);
  assert.ok(status.session.updated_at);
  assert.equal(status.online_count, 1);
  assert.equal(status.next_action, "none");
  assert.equal(status.devices[0].session.origin, "device");

  // Clé perdue/expirée : fail-closed stopped, mais missing, pas un
  // kill-switch — un start MCP suffit, heartbeat ne l'invente pas.
  await store.delete(`search-session:${claim.device_id}`);
  status = await service.deviceStatus("user-1");
  assert.deepEqual(
    { state: status.session.state, origin: status.session.origin,
      updated_at: status.session.updated_at, missing: status.session.missing },
    { state: "stopped", origin: null, updated_at: null, missing: true });
  assert.equal(status.next_action, "mcp_start_possible");
  const refused = await service.dispatch("user-1", "tabs.list", {}, { waitMs: 0 });
  assert.equal(refused.status, "stopped");
  assert.equal(refused.reason, "session_missing_fail_closed");
  assert.equal(refused.next_action, "mcp_start_possible");
  assert.equal((await service.heartbeat(device, {})).session_state, "stopped");
  assert.equal((await service.deviceStatus("user-1")).session.missing, true);
  const started = await service.sessionControl("user-1", "start");
  assert.equal(started.session_state, "running");
  assert.equal(started.session.origin, "mcp");
  assert.equal((await service.dispatch("user-1", "tabs.list", {}, { waitMs: 0 })).status, "pending");
  await service.poll(device); // vide la file

  // Arrêt posé sur l'appareil : origin device, MCP bloqué, next_action
  // open_app_and_resume ; heartbeat préserve l'origine (kill-switch).
  await service.sessionControl("user-1", "stop", claim.device_id, { origin: "device" });
  status = await service.deviceStatus("user-1");
  assert.equal(status.session.origin, "device");
  assert.equal(status.session.missing, false);
  assert.equal(status.next_action, "open_app_and_resume");
  const refused2 = await service.dispatch("user-1", "tabs.list", {}, { waitMs: 0 });
  assert.equal(refused2.reason, "session_stopped_on_device");
  assert.equal(refused2.next_action, "open_app_and_resume");
  await service.heartbeat(device, {});
  assert.equal((await service.deviceStatus("user-1")).session.origin, "device");
  const blockedStart = await service.sessionControl("user-1", "start");
  assert.equal(blockedStart.status, "blocked");
  assert.equal(blockedStart.next_action, "open_app_and_resume");
  assert.equal(blockedStart.reason, "session_stopped_on_device");
});

test("garde capacité : capability_unavailable avant file, alias tolérés, vide = inconnu", async () => {
  const service = svc();
  const start = await service.pairingStart("user-1");
  const claim = await service.pairingClaim(start.code,
    { deviceName: "Vieille build", appVersion: "0.3.0-100", capabilities: ["tabs.list", "page.read"] });
  const device = await service.authenticateDevice(claim.device_id, claim.device_token);
  // Action non annoncée : refus typé, RIEN en file (poll vide).
  const refused = await service.dispatch("user-1", "bookmarks.list", {}, { waitMs: 0 });
  assert.equal(refused.status, "capability_unavailable");
  assert.equal(refused.action, "bookmarks.list");
  assert.equal(refused.next_action, "update_app");
  assert.equal(refused.capabilities_count, 2);
  assert.equal((await service.poll(device)).command, null);
  // Alias historique page.read -> tab.read accepté, action annoncée OK.
  assert.equal((await service.dispatch("user-1", "tab.read", { tabId: "t1" }, { waitMs: 0 })).status, "pending");
  assert.equal((await service.poll(device)).command.action, "tab.read");
  assert.equal((await service.dispatch("user-1", "tabs.list", {}, { waitMs: 0 })).status, "pending");
  await service.poll(device);
  // Poll/heartbeat vides : capacités connues conservées, garde intacte.
  const polled = await service.poll(device, { capabilities: [] });
  assert.equal(polled.capabilities_warning, "empty_ignored");
  assert.equal((await service.heartbeat(device, { capabilities: [] })).capabilities_warning, "empty_ignored");
  assert.deepEqual((await service.deviceStatus("user-1")).devices[0].capabilities,
    ["tabs.list", "page.read"]);
  assert.equal((await service.dispatch("user-1", "history.list", {}, { waitMs: 0 })).status,
    "capability_unavailable");
  // Capacités absentes (build qui n'annonce rien) : inconnues, dispatch
  // comme avant — l'app refuse proprement si elle ne sait pas faire.
  const service2 = svc();
  const start2 = await service2.pairingStart("user-2");
  await service2.pairingClaim(start2.code, { deviceName: "Sans capacités" });
  assert.equal((await service2.dispatch("user-2", "bookmarks.list", {}, { waitMs: 0 })).status, "pending");
});

test("device_unknown : id explicite inconnu distingué de device_not_linked", async () => {
  const service = svc();
  const { claim } = await paired(service);
  for (const r of [
    await service.dispatch("user-1", "tabs.list", {}, { deviceId: "dev_inconnu", waitMs: 0 }),
    await service.sessionControl("user-1", "pause", "dev_inconnu"),
    await service.liveEvents("user-1", { deviceId: "dev_inconnu" }),
    await service.liveViewToken("user-1", { deviceId: "dev_inconnu", approved: true }),
  ]) {
    assert.equal(r.status, "device_unknown", JSON.stringify(r));
    assert.equal(r.device_linked, true);
    assert.equal(r.next_action, "use_linked_device_id");
  }
  const revoke = await service.revokeDevice("user-1", "dev_inconnu");
  assert.equal(revoke.revoked, false);
  assert.equal(revoke.status, "device_unknown");
  // L'appareil réel n'a pas été touché par ces refus.
  assert.equal((await service.deviceStatus("user-1")).devices[0].device_id, claim.device_id);
  assert.equal((await service.dispatch("user-1", "tabs.list", {}, { waitMs: 0 })).status, "pending");
  // Sans aucun appareil et sans id : toujours device_not_linked.
  assert.equal((await svc().dispatch("personne", "tabs.list", {}, { waitMs: 0 })).status,
    "device_not_linked");
  const revokeNone = await svc().revokeDevice("personne", "dev_inconnu");
  assert.equal(revokeNone.status, "device_unknown");
  assert.equal(revokeNone.device_linked, false);
  assert.equal(revokeNone.next_action, "pair_device");
});
