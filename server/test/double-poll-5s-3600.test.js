// Double poll +5 s (décision Nlox 2026-12-24 01:13 CET) et borne
// résultat « Maximum 1 heure » (01:14 CET), lecture stricte
// réconciliée agent-11 : 3600 s TOTAL depuis le dispatch (grâce
// 3000 s après expiresAt), jamais 4200 s. Horloge simulée, aucun
// réseau. Copie isolée cycle16 work-11, dépôt réel intact.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createYourcutDeviceService, YOURCUT_RESULT_DEADLINE_SEC,
  YOURCUT_RESULT_GRACE_SEC, YOURCUT_COMMAND_TTL_SEC } from "../src/yourcut-device.js";
import { createStore } from "../src/store.js";

const PEPPER = "pepper-test-0123456789-0123456789-abcd";
const READ = ["quantum:yourcut:read"];
const T0 = 1_800_000_000_000; // ms, aligné seconde

async function harness() {
  let t = T0;
  const now = () => t;
  const store = createStore({ storeMemory: true, now });
  const svc = createYourcutDeviceService({ store, subjectPepper: PEPPER, now });
  const pairing = await svc.pairingStart("user-a");
  const claim = await svc.pairingClaim(pairing.code,
    { deviceName: "YC", capabilities: ["project_list", "clip_split"] });
  const device = await svc.authenticateDevice(claim.device_id, claim.device_token);
  return { store, svc, device, set: (sec) => { t = T0 + sec * 1000; },
    dispatch: () => svc.dispatch("user-a", "yourcut.project_list", {},
      { waitMs: 0, grantedScopes: READ }) };
}

test("+5s : 1er poll ne sert rien, +4 idle, +5 servi, +6 jamais re-servi", async () => {
  const h = await harness();
  const p = await h.dispatch(); // expiresAt = T0/1000 + 600
  const p1 = await h.svc.poll(h.device, {});
  assert.equal(p1.status, "idle");
  assert.equal(p1.command, null);
  assert.equal(p1.verification_pending, true);
  assert.equal(p1.retry_after_sec, 5);
  h.set(4);
  const p2 = await h.svc.poll(h.device, {});
  assert.equal(p2.command, null);
  assert.equal(p2.retry_after_sec, 1);
  h.set(5);
  const p3 = await h.svc.poll(h.device, {});
  assert.equal(p3.status, "command");
  assert.equal(p3.command.command_id, p.command_id);
  h.set(6);
  const p4 = await h.svc.poll(h.device, {});
  assert.equal(p4.command, null); // une seule seconde vérification, un seul service
});

test("+5s : aucun ré-horodatage (poll à +4 ne repousse pas à +9)", async () => {
  const h = await harness();
  await h.dispatch();
  await h.svc.poll(h.device, {});
  h.set(4);
  await h.svc.poll(h.device, {});
  h.set(5);
  assert.equal((await h.svc.poll(h.device, {})).status, "command");
});

test("+5s concurrence : 10 polls simultanés à la 2e vérification, 1 seul servi", async () => {
  const h = await harness();
  const p = await h.dispatch();
  const first = await Promise.all(
    Array.from({ length: 10 }, () => h.svc.poll(h.device, {})));
  assert.equal(first.filter((r) => r.command).length, 0);
  h.set(5);
  const second = await Promise.all(
    Array.from({ length: 10 }, () => h.svc.poll(h.device, {})));
  const served = second.filter((r) => r.command);
  assert.equal(served.length, 1);
  assert.equal(served[0].command.command_id, p.command_id);
  h.set(6);
  assert.equal((await h.svc.poll(h.device, {})).command, null);
});

test("+5s : altération pendant les 5 s = 2e vérification échoue, jamais servi", async () => {
  const h = await harness();
  const p = await h.dispatch();
  await h.svc.poll(h.device, {});
  const key = `yourcut-command:${p.command_id}`;
  const cmd = await h.store.get(key);
  cmd.grantedScopes = ["quantum:yourcut:read", "quantum:evil"]; // scope étranger injecté
  await h.store.set(key, cmd, 3600);
  h.set(5);
  const r = await h.svc.poll(h.device, {});
  assert.equal(r.command, null);
  const st = await h.svc.commandStatus("user-a", p.command_id);
  assert.equal(st.status, "failed");
  assert.equal(st.error.code, "command_malformed");
});

test("+5s : hash altéré pendant les 5 s = échec terminal, aucun 3e essai", async () => {
  const h = await harness();
  const p = await h.dispatch();
  await h.svc.poll(h.device, {});
  const key = `yourcut-command:${p.command_id}`;
  const cmd = await h.store.get(key);
  cmd.subjectHash = "0".repeat(64);
  await h.store.set(key, cmd, 3600);
  h.set(5);
  assert.equal((await h.svc.poll(h.device, {})).command, null);
  const st = await h.svc.commandStatus("user-a", p.command_id);
  assert.equal(st.status, "failed");
  assert.equal(st.error.code, "subject_hash_mismatch");
  h.set(10);
  assert.equal((await h.svc.poll(h.device, {})).command, null);
});

test("+5s : 1er poll dans les 5 dernières secondes = jamais servi, expiré", async () => {
  const h = await harness();
  const p = await h.dispatch(); // expiresAt = +600
  h.set(598);
  assert.equal((await h.svc.poll(h.device, {})).command, null);
  h.set(603); // verifyAfter = 603 mais expiresAt = 600 dépassé
  assert.equal((await h.svc.poll(h.device, {})).command, null);
  const st = await h.svc.commandStatus("user-a", p.command_id);
  assert.equal(st.status, "failed");
  assert.equal(st.error.code, "command_expired");
});

test("constantes : total 3600 depuis dispatch, grâce 3000 après expiresAt", () => {
  assert.equal(YOURCUT_RESULT_DEADLINE_SEC, 3600);
  assert.equal(YOURCUT_COMMAND_TTL_SEC, 600);
  assert.equal(YOURCUT_RESULT_GRACE_SEC, 3000);
});

async function served() {
  const h = await harness();
  const p = await h.dispatch(); // dispatch T0, expiresAt +600, échéance +3600
  await h.svc.poll(h.device, {});
  h.set(5);
  assert.equal((await h.svc.poll(h.device, {})).command.command_id, p.command_id);
  return { h, p };
}

test("3600 total : 601, 3599 et 3600 acceptés ; 3600,001 et 3601 refusés", async () => {
  for (const delta of [601, 3599, 3600]) {
    const { h, p } = await served();
    h.set(delta);
    const done = await h.svc.reportResult(h.device, p.command_id,
      { ok: true, result: { projects: [] } });
    assert.equal(done.status, "done", `delta ${delta}`);
  }
  for (const delta of [3600.001, 3601, 4199]) {
    const { h, p } = await served();
    h.set(delta);
    const late = await h.svc.reportResult(h.device, p.command_id,
      { ok: true, result: { projects: [] } });
    assert.equal(late.status, "failed", `delta ${delta}`);
    assert.equal(late.error.code, "command_expired", `delta ${delta}`);
  }
  // Idempotence : done à 3599 conservé, second rapport à 3601 sans effet.
  const { h, p } = await served();
  h.set(3599);
  assert.equal((await h.svc.reportResult(h.device, p.command_id,
    { ok: true, result: {} })).status, "done");
  h.set(3601);
  assert.deepEqual(await h.svc.reportResult(h.device, p.command_id,
    { ok: false, result: { error: { code: "backend_error" } } }),
    { status: "done", command_id: p.command_id, already: true });
});

test("3600 total : ok:false à 3600 = code appareil ; à 3601 = command_expired", async () => {
  const a = await served();
  a.h.set(3600);
  const failed = await a.h.svc.reportResult(a.h.device, a.p.command_id,
    { ok: false, result: { error: { code: "backend_error" } } });
  assert.equal(failed.status, "failed");
  const st = await a.h.svc.commandStatus("user-a", a.p.command_id);
  assert.equal(st.error.code, "backend_error");
  const b = await served();
  b.h.set(3601);
  const late = await b.h.svc.reportResult(b.h.device, b.p.command_id,
    { ok: false, result: { error: { code: "backend_error" } } });
  assert.equal(late.error.code, "command_expired");
});

test("legacy sans resultDeadlineAtMs : aucune grâce (599 ok, 601 refusé)", async () => {
  for (const [delta, expected] of [[599, "done"], [601, "failed"]]) {
    const { h, p } = await served();
    const key = `yourcut-command:${p.command_id}`;
    const cmd = await h.store.get(key);
    delete cmd.resultDeadlineAtMs;
    await h.store.set(key, cmd, 3600);
    h.set(delta);
    const r = await h.svc.reportResult(h.device, p.command_id,
      { ok: true, result: {} });
    assert.equal(r.status, expected, `delta ${delta}`);
    if (expected === "failed") assert.equal(r.error.code, "command_expired");
  }
});

test("resultDeadlineAtMs forgé (+7200) : command_malformed, jamais accepté", async () => {
  const { h, p } = await served();
  const key = `yourcut-command:${p.command_id}`;
  const cmd = await h.store.get(key);
  cmd.resultDeadlineAtMs = T0 + 7200 * 1000;
  await h.store.set(key, cmd, 7200);
  h.set(3601);
  const r = await h.svc.reportResult(h.device, p.command_id,
    { ok: true, result: {} });
  assert.equal(r.status, "failed");
  assert.equal(r.error.code, "command_malformed");
});

test("commandStatus à 3601 sans résultat : failed/command_expired, pas pending", async () => {
  const { h, p } = await served();
  h.set(3600);
  assert.equal((await h.svc.commandStatus("user-a", p.command_id)).status, "pending");
  h.set(3601);
  const st = await h.svc.commandStatus("user-a", p.command_id);
  assert.equal(st.status, "failed");
  assert.equal(st.error.code, "command_expired");
  assert.match(st.note, /vérifier l'état réel/);
});

test("3600 total : résultat sans service (pending) refusé, même à 3000", async () => {
  const h = await harness();
  const p = await h.dispatch();
  h.set(3000); // dans la fenêtre résultat, mais jamais servi
  await assert.rejects(
    h.svc.reportResult(h.device, p.command_id, { ok: true, result: {} }),
    (e) => e.code === "command_not_dispatched");
});

// --- Interactions résolution combinée cycle17 (agent-13) : F3/F4/F6
// + double poll dans un seul arbre. Ordre retenu : F4 -> scope -> F3
// avant horodatage, revalidation complète à la seconde vérification.

test("combiné F4 : args altérés pendant les 5 s = command_malformed, jamais servi", async () => {
  const h = await harness();
  const p = await h.dispatch();
  assert.equal((await h.svc.poll(h.device, {})).verification_pending, true);
  const key = `yourcut-command:${p.command_id}`;
  const cmd = await h.store.get(key);
  await h.store.set(key, { ...cmd, args: { project_id: "forge" } }, 3600);
  h.set(5);
  assert.equal((await h.svc.poll(h.device, {})).command, null);
  const st = await h.svc.commandStatus("user-a", p.command_id);
  assert.equal(st.status, "failed");
  assert.equal(st.error.code, "command_malformed");
});

test("combiné F3 : capacité retirée pendant les 5 s = unsupported_action à la 2e vérification", async () => {
  const h = await harness();
  const p = await h.dispatch();
  assert.equal((await h.svc.poll(h.device, {})).verification_pending, true);
  h.set(5);
  const r = await h.svc.poll(h.device, { capabilities: ["clip_split"] });
  assert.equal(r.command, null);
  const st = await h.svc.commandStatus("user-a", p.command_id);
  assert.equal(st.status, "failed");
  assert.equal(st.error.code, "unsupported_action");
});

test("combiné F3 : capacité absente au 1er poll = échec terminal, aucun horodatage créé", async () => {
  const h = await harness();
  const p = await h.dispatch();
  const r = await h.svc.poll(h.device, { capabilities: ["clip_split"] });
  assert.equal(r.command, null);
  assert.equal(r.verification_pending, undefined);
  const cmd = await h.store.get(`yourcut-command:${p.command_id}`);
  assert.equal(cmd.verifyAfterSec, undefined);
  const st = await h.svc.commandStatus("user-a", p.command_id);
  assert.equal(st.error.code, "unsupported_action");
});

test("combiné : horodatage double poll forgé incohérent ou pré-dispatch = command_malformed", async () => {
  for (const forge of [
    { verifyAfterSec: 0 },
    { firstPollAtSec: 1, verifyAfterSec: 6 },
    { firstPollAtSec: 1_800_000_000, verifyAfterSec: 1_800_000_099 },
  ]) {
    const h = await harness();
    const p = await h.dispatch();
    const key = `yourcut-command:${p.command_id}`;
    const cmd = await h.store.get(key);
    await h.store.set(key, { ...cmd, ...forge }, 3600);
    h.set(10);
    assert.equal((await h.svc.poll(h.device, {})).command, null, JSON.stringify(forge));
    const st = await h.svc.commandStatus("user-a", p.command_id);
    assert.equal(st.error.code, "command_malformed", JSON.stringify(forge));
  }
});
