// L2 amont (scopes/sujet/expiration par commande) + L4 honnêteté
// (status dégradé, RENDER_TOOLS exact, erreurs relais typées, guide
// enhanced régénéré). Aucun réseau, aucun opt-in write tranché.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { createYourcutDeviceService, filterGrantedScopes, computeYourcutCommandHash } from "../src/yourcut-device.js";
import { createStore } from "../src/store.js";
import { runTool } from "../src/tools.js";
import { GUIDE, GUIDE_VERSION, PARITY } from "../src/guide.js";
import { YOURCUT_APPROVAL } from "../src/yourcut-tools.js";

const PEPPER = "pepper-test-0123456789-0123456789-abcd";
const READ = ["quantum:yourcut:read"];
const WRITE = ["quantum:yourcut:read", "quantum:yourcut:write"];
// F4 cycle16 : les commandes artisanales valides portent un commandHash
// signé (pepper de test) ; sans lui = legacy, échec fermé command_malformed.
const sign = (cmd) => ({ ...cmd, commandHash: computeYourcutCommandHash(PEPPER, cmd) });

async function pairedSvc({ now } = {}) {
  // Horloge simulée par défaut (résolution combinée cycle17) : le
  // double poll +5 s exige horodatage puis seconde vérification ;
  // pollServed fait les deux, assertions d'origine inchangées.
  let t = Date.now();
  const advance = (ms) => { t += ms; };
  const clock = now ?? (() => t);
  const store = createStore({ storeMemory: true, now: clock });
  const svc = createYourcutDeviceService({ store, subjectPepper: PEPPER, now: clock });
  const pairing = await svc.pairingStart("user-a");
  const claim = await svc.pairingClaim(pairing.code,
    { deviceName: "YC", capabilities: ["project_list", "clip_split"] });
  const device = await svc.authenticateDevice(claim.device_id, claim.device_token);
  return { store, svc, claim, device, advance };
}
async function pollServed(svc, device, advance, body = {}) {
  const first = await svc.poll(device, body);
  if (first.command) return first;
  advance(5_000);
  return svc.poll(device, body);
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
  const { svc, claim, device, advance } = await pairedSvc();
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
  const poll = await pollServed(svc, device, advance);
  assert.deepEqual(poll.command.granted_scopes, READ);
  assert.equal(poll.command.subject_hash, claim.subject_hash);
  assert.ok(poll.command.expires_at >= before + 600 && poll.command.expires_at <= before + 602);
  assert.equal(poll.command.command_id, pending.command_id);
  // quantum:full couvre l'écriture, transporté tel quel.
  await svc.dispatch("user-a", "yourcut.clip_split", {},
    { waitMs: 0, grantedScopes: ["quantum:full"] });
  const poll2 = await pollServed(svc, device, advance);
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

test("L2 fail-closed : legacy/corrompu jamais servi (lecture comprise), échec typé, file purgée", async () => {
  // Cycle11 agent-04 (P1 cycle10) : legacy pré-L2 et corrompu sont
  // indistinguables ; l'ancien repli « lecture legacy servie + expires_at
  // frais » est fermé. Les deux échouent command_malformed.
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
  assert.equal(poll.command, null);
  for (const id of ["yccmd_legacy_write", "yccmd_legacy_read"]) {
    const st = await svc.commandStatus("user-a", id);
    assert.equal(st.status, "failed", id);
    assert.equal(st.error.code, "command_malformed", id);
  }
  assert.deepEqual(await store.get(`yourcut-queue:${claim.device_id}`), []);
  const again = await svc.poll(device, {});
  assert.equal(again.command, null); // aucune résurrection
});

test("L2 fail-closed pepper absent : aucun dispatch, poll ne sert rien mais conserve", async () => {
  let t = Date.now();
  const advance = (ms) => { t += ms; };
  const store = createStore({ storeMemory: true, now: () => t });
  const noPepper = createYourcutDeviceService({ store, now: () => t });
  const shortPepper = createYourcutDeviceService({ store, subjectPepper: "trop-court", now: () => t });
  // Cycle19 pepper : appairage refusé sans pepper, avant émission/consommation.
  await assert.rejects(noPepper.pairingStart("user-a"),
    (e) => e.code === "subject_hash_unavailable");
  const withPepperSvc = createYourcutDeviceService({ store, subjectPepper: PEPPER, now: () => t });
  const pairing = await withPepperSvc.pairingStart("user-a");
  await assert.rejects(noPepper.pairingClaim(pairing.code,
    { capabilities: ["project_list"] }),
    (e) => e.code === "subject_hash_unavailable");
  const claim = await withPepperSvc.pairingClaim(pairing.code,
    { capabilities: ["project_list", "clip_split"] });
  assert.match(claim.subject_hash, /^[0-9a-f]{64}$/);
  const device = await noPepper.authenticateDevice(claim.device_id, claim.device_token);
  for (const svc of [noPepper, shortPepper]) {
    await assert.rejects(
      svc.dispatch("user-a", "yourcut.project_list", {}, { waitMs: 0, grantedScopes: READ }),
      (e) => e.code === "subject_hash_unavailable");
    await assert.rejects(
      svc.dispatch("user-a", "yourcut.clip_split", {}, { waitMs: 0, grantedScopes: WRITE }),
      (e) => e.code === "subject_hash_unavailable");
  }
  // Précédence inchangée : scope refusé avant l'erreur de config.
  await assert.rejects(
    noPepper.dispatch("user-a", "yourcut.project_list", {}, { waitMs: 0, grantedScopes: [] }),
    (e) => e.code === "insufficient_scope");
  assert.equal((await store.get(`yourcut-queue:${claim.device_id}`)) ?? null, null);
  const idle = await noPepper.poll(device, {});
  assert.equal(idle.command, null);
  assert.equal(idle.relay_warning, "subject_hash_unavailable");
  // Commande valide créée avec pepper, pollée sans pepper : non servie,
  // conservée pending, servie quand le pepper revient (transitoire).
  const withPepper = createYourcutDeviceService({ store, subjectPepper: PEPPER, now: () => t });
  const pending = await withPepper.dispatch("user-a", "yourcut.project_list", {},
    { waitMs: 0, grantedScopes: READ });
  assert.equal((await noPepper.poll(device, {})).command, null);
  assert.equal((await withPepper.commandStatus("user-a", pending.command_id)).status, "pending");
  const served = await pollServed(withPepper, device, advance);
  assert.equal(served.command.command_id, pending.command_id);
});

test("L2 poll re-validation : scopes/hash/cohérence stockés re-contrôlés, valide suivante servie", async () => {
  const { store, svc, claim, device, advance } = await pairedSvc();
  const future = Math.floor(Date.now() / 1000) + 600;
  const base = { deviceId: claim.device_id, subject: "user-a", args: {},
    status: "pending", result: null, expiresAt: future,
    grantedScopes: READ, subjectHash: claim.subject_hash,
    tool: "yourcut.project_list", action: "project_list" };
  const cases = [
    // [id, patch, code attendu]
    ["yccmd_scope_write", { tool: "yourcut.clip_split", action: "clip_split" }, "insufficient_scope"],
    ["yccmd_hash_autre", { subjectHash: "0".repeat(64) }, "subject_hash_mismatch"],
    ["yccmd_hash_format", { subjectHash: "pas-un-hash" }, "command_malformed"],
    ["yccmd_scope_etranger", { grantedScopes: [...READ, "quantum:wiki:write"] }, "command_malformed"],
    ["yccmd_scope_doublon", { grantedScopes: [...READ, ...READ] }, "command_malformed"],
    // Downgrade : tool lecture mais action écriture, scope lecture seul.
    ["yccmd_tool_action", { action: "clip_split" }, "command_malformed"],
    ["yccmd_sans_expires", { expiresAt: undefined }, "command_malformed"],
    ["yccmd_sans_scopes", { grantedScopes: undefined }, "command_malformed"],
  ];
  for (const [id, patch] of cases)
    await store.set(`yourcut-command:${id}`, sign({ ...base, ...patch, commandId: id }), 3600);
  // commandId stocké != clé de file : malformed, échec écrit sous la clé.
  await store.set("yourcut-command:yccmd_id_mismatch",
    sign({ ...base, commandId: "yccmd_autre" }), 3600);
  cases.push(["yccmd_id_mismatch", {}, "command_malformed"]);
  const valid = await svc.dispatch("user-a", "yourcut.project_list", {},
    { waitMs: 0, grantedScopes: READ });
  await store.set(`yourcut-queue:${claim.device_id}`,
    [...cases.map(([id]) => id), valid.command_id], 3600);
  const poll = await pollServed(svc, device, advance);
  assert.equal(poll.command.command_id, valid.command_id); // seule la valide servie
  for (const [id, , code] of cases) {
    const st = await svc.commandStatus("user-a", id);
    assert.equal(st.status, "failed", id);
    assert.equal(st.error.code, code, id);
  }
  const scopeSt = await svc.commandStatus("user-a", "yccmd_scope_write");
  assert.equal(scopeSt.error.missing_scope, "quantum:yourcut:write");
  assert.deepEqual(await store.get(`yourcut-queue:${claim.device_id}`), []);
});

test("L2 F1 cycle12 : expiresAt lointain stocké jamais servi ni done, borne +600 exacte servie", async () => {
  const { store, svc, claim, device, advance } = await pairedSvc();
  const nowSec = Math.floor(Date.now() / 1000);
  const base = { deviceId: claim.device_id, subject: "user-a", args: {},
    status: "pending", result: null, grantedScopes: READ,
    subjectHash: claim.subject_hash, tool: "yourcut.project_list", action: "project_list" };
  // +720 s (au-delà TTL 600 + grâce horloge 60, agent-20) et +10 ans :
  // consentement non borné = malformed terminal. +601 est désormais
  // dans la grâce (recul d'horloge), couvert par le test agent-20.
  for (const [id, expiresAt] of [["yccmd_far720", nowSec + 720],
                                 ["yccmd_far10y", nowSec + 10 * 365 * 86400]])
    await store.set(`yourcut-command:${id}`, sign({ ...base, commandId: id, expiresAt }), 3600);
  const valid = await svc.dispatch("user-a", "yourcut.project_list", {},
    { waitMs: 0, grantedScopes: READ });
  await store.set(`yourcut-queue:${claim.device_id}`,
    ["yccmd_far720", "yccmd_far10y", valid.command_id], 3600);
  const poll = await pollServed(svc, device, advance);
  assert.equal(poll.command.command_id, valid.command_id); // seule la valide servie
  for (const id of ["yccmd_far720", "yccmd_far10y"]) {
    const st = await svc.commandStatus("user-a", id);
    assert.equal(st.status, "failed", id);
    assert.equal(st.error.code, "command_malformed", id);
  }
  assert.deepEqual(await store.get(`yourcut-queue:${claim.device_id}`), []);
  // Résultat direct sur commande dispatched à expiration lointaine : jamais done.
  await store.set("yourcut-command:yccmd_far_result",
    sign({ ...base, commandId: "yccmd_far_result", status: "dispatched",
      expiresAt: nowSec + 10 * 365 * 86400 }), 3600);
  const res = await svc.reportResult(device, "yccmd_far_result",
    { ok: true, result: { projects: [] } });
  assert.equal(res.status, "failed");
  assert.equal(res.error.code, "command_malformed");
  assert.notEqual((await svc.commandStatus("user-a", "yccmd_far_result")).status, "done");
  // Borne exacte +600 (valeur du dispatch légitime) : servie, pas de faux positif.
  await store.set("yourcut-command:yccmd_borne600",
    sign({ ...base, commandId: "yccmd_borne600",
      expiresAt: Math.floor(Date.now() / 1000) + 600 }), 3600);
  await store.set(`yourcut-queue:${claim.device_id}`, ["yccmd_borne600"], 3600);
  assert.equal((await pollServed(svc, device, advance)).command.command_id, "yccmd_borne600");
});

test("L2 F2 cycle12 : file corrompue et sujet vide = échecs typés, pas de crash ni blocage", async () => {
  const { store, svc, claim, device, advance } = await pairedSvc();
  // File non-tableau (objet puis chaîne) : idle, file purgée, valide ensuite servie.
  for (const corrupt of [{ pas: "tableau" }, "pas-un-tableau", 42]) {
    await store.set(`yourcut-queue:${claim.device_id}`, corrupt, 3600);
    const poll = await svc.poll(device, {});
    assert.equal(poll.status, "idle");
    assert.equal(poll.command, null);
    assert.equal(poll.relay_warning, "queue_corrupt_purged"); // agent-20 : idle non silencieux
    assert.deepEqual(await store.get(`yourcut-queue:${claim.device_id}`), []);
  }
  const p1 = await svc.dispatch("user-a", "yourcut.project_list", {},
    { waitMs: 0, grantedScopes: READ });
  assert.equal((await pollServed(svc, device, advance)).command.command_id, p1.command_id);
  // Sujet d'appareil vide : commande cohérente avec ce sujet = malformed
  // terminal (pas de TypeError), commande valide suivante préservée puis
  // servie après réparation de l'enregistrement appareil.
  const valid = await svc.dispatch("user-a", "yourcut.project_list", {},
    { waitMs: 0, grantedScopes: READ });
  const nowSec = Math.floor(Date.now() / 1000);
  await store.set("yourcut-command:yccmd_sujet_vide", sign({
    commandId: "yccmd_sujet_vide", deviceId: claim.device_id, subject: "",
    action: "project_list", tool: "yourcut.project_list", args: {},
    status: "pending", result: null, expiresAt: nowSec + 600,
    grantedScopes: READ, subjectHash: claim.subject_hash }), 3600);
  await store.set(`yourcut-queue:${claim.device_id}`,
    ["yccmd_sujet_vide", valid.command_id], 3600);
  const devRec = await store.get(`yourcut-device:${claim.device_id}`);
  await store.set(`yourcut-device:${claim.device_id}`, { ...devRec, subject: "" }, 3600);
  const pollCorrupt = await svc.poll(device, {});
  assert.equal(pollCorrupt.command, null);
  assert.equal(pollCorrupt.relay_warning, "device_subject_corrupt"); // agent-20
  const stVide = await store.get("yourcut-command:yccmd_sujet_vide");
  assert.equal(stVide.status, "failed");
  assert.equal(stVide.result.error.code, "command_malformed");
  assert.deepEqual(await store.get(`yourcut-queue:${claim.device_id}`),
    [valid.command_id]); // valide préservée, pas déqueue-ée
  await store.set(`yourcut-device:${claim.device_id}`, devRec, 3600); // réparation
  assert.equal((await pollServed(svc, device, advance)).command.command_id, valid.command_id);
  assert.deepEqual(await store.get(`yourcut-queue:${claim.device_id}`), []);
  // Sujet non-chaîne : même garde, aucun crash.
  await store.set(`yourcut-device:${claim.device_id}`, { ...devRec, subject: 42 }, 3600);
  assert.equal((await svc.poll(device, {})).command, null);
  await store.set(`yourcut-device:${claim.device_id}`, devRec, 3600);
});

test("L2 agent-20 : grâce horloge, idle nommé, orphelines terminales", async () => {
  // Horloge injectée déterministe : dispatch à t, recul NTP de 30 s
  // avant poll -> la commande légitime (expiresAt = t+600, soit
  // +630 devant l'horloge reculée) est servie, pas détruite.
  let t = Date.parse("2026-12-23T00:00:00Z");
  const { store, svc, claim, device } = await pairedSvc({ now: () => t });
  const pend = await svc.dispatch("user-a", "yourcut.project_list", {},
    { waitMs: 0, grantedScopes: READ });
  t -= 30_000;
  const poll = await pollServed(svc, device, (ms) => { t += ms; });
  assert.equal(poll.command.command_id, pend.command_id);
  // Résultat après le même recul : done accepté, pas failed (sinon
  // double écriture au re-dispatch).
  const res = await svc.reportResult(device, pend.command_id,
    { ok: true, result: { projects: [] } });
  assert.equal(res.status, "done");
  t += 25_000; // -30 s de recul + 5 s de double poll -> retour à t d'origine
  // Borne exacte TTL+grâce servie, +1 s au-delà malformed terminal.
  const nowSec = Math.floor(t / 1000);
  const base = { deviceId: claim.device_id, subject: "user-a", args: {},
    status: "pending", result: null, grantedScopes: READ,
    subjectHash: claim.subject_hash, tool: "yourcut.project_list",
    action: "project_list", createdAt: new Date(t).toISOString() };
  await store.set("yourcut-command:yccmd_borne660",
    sign({ ...base, commandId: "yccmd_borne660", expiresAt: nowSec + 660 }), 3600);
  await store.set("yourcut-command:yccmd_borne661",
    sign({ ...base, commandId: "yccmd_borne661", expiresAt: nowSec + 661 }), 3600);
  await store.set(`yourcut-queue:${claim.device_id}`,
    ["yccmd_borne661", "yccmd_borne660"], 3600);
  assert.equal((await pollServed(svc, device, (ms) => { t += ms; })).command.command_id, "yccmd_borne660");
  const st661 = await svc.commandStatus("user-a", "yccmd_borne661");
  assert.equal(st661.status, "failed");
  assert.equal(st661.error.code, "command_malformed");
  // Orpheline : dispatchée puis file purgée (corruption) -> après la
  // grâce anti-course, failed queue_corrupt_purged, jamais pending
  // trompeur ni unknown. Avant la grâce : encore pending (course
  // dispatch), mais déjà nommée par relay_warning.
  const orphan = await svc.dispatch("user-a", "yourcut.project_list", {},
    { waitMs: 0, grantedScopes: READ });
  await store.set(`yourcut-queue:${claim.device_id}`, { corrompue: true }, 3600);
  const early = await svc.commandStatus("user-a", orphan.command_id);
  assert.equal(early.status, "pending");
  assert.equal(early.relay_warning, "queue_corrupt_purged");
  t += 3_000; // grâce anti-course (2 s) écoulée
  const late = await svc.commandStatus("user-a", orphan.command_id);
  assert.equal(late.status, "failed");
  assert.equal(late.error.code, "queue_corrupt_purged");
  // Sujet appareil corrompu : pending préservée mais nommée bloquée
  // côté appelant ; expirée sous corruption = failed terminal,
  // pas préservée indéfiniment.
  const blocked = await svc.dispatch("user-a", "yourcut.project_list", {},
    { waitMs: 0, grantedScopes: READ });
  const devRec = await store.get(`yourcut-device:${claim.device_id}`);
  await store.set(`yourcut-device:${claim.device_id}`, { ...devRec, subject: "" }, 3600);
  const stBlocked = await svc.commandStatus("user-a", blocked.command_id);
  assert.equal(stBlocked.status, "pending");
  assert.equal(stBlocked.relay_warning, "device_subject_corrupt");
  assert.ok(!stBlocked.note.includes("ne redispatche pas (doublon)"));
  t += 601_000; // expiration dépassée pendant la corruption
  const idle = await svc.poll(device, {});
  assert.equal(idle.command, null);
  assert.equal(idle.relay_warning, "device_subject_corrupt");
  const stExpired = await svc.commandStatus("user-a", blocked.command_id);
  assert.equal(stExpired.status, "failed");
  assert.equal(stExpired.error.code, "command_expired");
  assert.deepEqual(await store.get(`yourcut-queue:${claim.device_id}`), []);
});

test("L2 expiration : deux expirées un poll, aucune ressuscitée", async () => {
  let t = Date.parse("2026-12-23T00:00:00Z");
  const { store, svc, claim, device } = await pairedSvc({ now: () => t });
  const a = await svc.dispatch("user-a", "yourcut.project_list", {},
    { waitMs: 0, grantedScopes: READ });
  const b = await svc.dispatch("user-a", "yourcut.project_list", {},
    { waitMs: 0, grantedScopes: READ });
  t += 601_000;
  assert.equal((await svc.poll(device, {})).command, null);
  for (const p of [a, b]) {
    const st = await svc.commandStatus("user-a", p.command_id);
    assert.equal(st.status, "failed");
    assert.equal(st.error.code, "command_expired");
  }
  assert.deepEqual(await store.get(`yourcut-queue:${claim.device_id}`), []);
  assert.equal((await svc.poll(device, {})).command, null);
});

test("L2 résultat : borne 3600 totale, sans poll refusé, done idempotent", async () => {
  let t = Date.parse("2026-12-23T00:00:00Z");
  const { svc, device } = await pairedSvc({ now: () => t });
  // Sans poll préalable : refusé, commande conservée, puis flux normal.
  const p1 = await svc.dispatch("user-a", "yourcut.project_list", {},
    { waitMs: 0, grantedScopes: READ });
  await assert.rejects(
    svc.reportResult(device, p1.command_id, { ok: true, result: { projects: [] } }),
    (e) => e.code === "command_not_dispatched");
  assert.equal((await svc.commandStatus("user-a", p1.command_id)).status, "pending");
  assert.equal((await pollServed(svc, device, (ms) => { t += ms; })).command.command_id, p1.command_id);
  const done = await svc.reportResult(device, p1.command_id,
    { ok: true, result: { projects: [], total: 0 } });
  assert.equal(done.status, "done");
  // Pollée à temps, rapportée après expires_at mais dans la borne
  // totale dispatch + 3600 s : done accepté (décision 01:14 CET,
  // ancre totale cycle17). Au-delà de 3600 s : failed, jamais done.
  const p2 = await svc.dispatch("user-a", "yourcut.project_list", {},
    { waitMs: 0, grantedScopes: READ });
  assert.equal((await pollServed(svc, device, (ms) => { t += ms; })).command.command_id, p2.command_id);
  t += 601_000; // expires_at dépassé, borne 3600 non atteinte
  const inGrace = await svc.reportResult(device, p2.command_id,
    { ok: true, result: { projects: [{ id: "dans-la-borne" }] } });
  assert.equal(inGrace.status, "done");
  // Done accepté dans la fenêtre : re-rapport tardif idempotent
  // (dans la rétention store de l'enregistrement, 3600 s).
  const again = await svc.reportResult(device, p1.command_id,
    { ok: true, result: { projects: [] } });
  assert.deepEqual(again, { status: "done", command_id: p1.command_id, already: true });
  const p2b = await svc.dispatch("user-a", "yourcut.project_list", {},
    { waitMs: 0, grantedScopes: READ });
  assert.equal((await pollServed(svc, device, (ms) => { t += ms; })).command.command_id, p2b.command_id);
  t += 3_601_000; // dispatch p2b + 3601 s : borne totale dépassée
  const late = await svc.reportResult(device, p2b.command_id,
    { ok: true, result: { projects: [{ id: "tardif" }] } });
  assert.equal(late.status, "failed");
  assert.equal(late.error.code, "command_expired");
  const st2 = await svc.commandStatus("user-a", p2b.command_id);
  assert.equal(st2.status, "failed");
  assert.equal(st2.error.code, "command_expired");
  assert.equal(st2.result, undefined); // résultat tardif jeté
  // Jamais pollée : dans la borne, refus command_not_dispatched et
  // commande conservée ; après dispatch + 3600 s, échec terminal.
  const p3 = await svc.dispatch("user-a", "yourcut.project_list", {},
    { waitMs: 0, grantedScopes: READ });
  t += 601_000;
  await assert.rejects(
    svc.reportResult(device, p3.command_id, { ok: true, result: {} }),
    (e) => e.code === "command_not_dispatched");
  t += 3_000_000; // dispatch p3 + 3601 s : borne dépassée et
  // enregistrement pending évincé (TTL store 3600 s, rétention
  // prolongée seulement pour dispatched) = unknown, jamais done.
  await assert.rejects(
    svc.reportResult(device, p3.command_id, { ok: true, result: {} }),
    (e) => e.code === "unknown_command");
  assert.equal((await svc.commandStatus("user-a", p3.command_id)).status, "unknown");
  // Appareil révoqué entre poll et résultat : résultat refusé, pas done.
  const p4 = await svc.dispatch("user-a", "yourcut.project_list", {},
    { waitMs: 0, grantedScopes: READ });
  assert.equal((await pollServed(svc, device, (ms) => { t += ms; })).command.command_id, p4.command_id);
  await svc.revokeSelf(device);
  await assert.rejects(
    svc.reportResult(device, p4.command_id, { ok: true, result: {} }),
    (e) => e.code === "unknown_command");
  assert.notEqual((await svc.commandStatus("user-a", p4.command_id)).status, "done");
});

test("L4 status/capabilities honnêtes : dégradé, hors ligne, en ligne, relais down", async () => {
  const noRelay = await runTool("yourcut.status", {}, { subject: "u", scopes: READ });
  assert.equal(noRelay.status, "degraded");
  assert.equal(noRelay.relay_available, false);
  assert.equal(noRelay.wired_tools, 127);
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

test("guide v1.55.0 : enhanced régénéré, honnêteté matrice/cloud/geq", () => {
  assert.equal(GUIDE_VERSION, "1.56.0"); // Quantum Control 2026-12-28
  const line = GUIDE.workflows.yourcut_montage
    .find((l) => l.startsWith("Renforcé (enhanced"));
  const enhanced = Object.entries(YOURCUT_APPROVAL)
    .filter(([, v]) => v === "enhanced").map(([n]) => n.slice(8)).sort();
  assert.equal(enhanced.length, 45); // 40 + 5 écritures modes unifiés renforcées
  for (const n of enhanced) assert.ok(line.includes(n), n);
  assert.ok(!line.split("Plan (")[0].includes("project_snapshot"));
  assert.match(PARITY.etat_reel, /waiting_pairing/);
  assert.match(PARITY.etat_reel, /motifs geq déclarés/);
  assert.match(PARITY.etat_reel, /555\/1323/);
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
  const app = createApp({ secret: SECRET, bridgeSecret: BRIDGE, yourcutPepper: PEPPER, skillsIndex: [],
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
