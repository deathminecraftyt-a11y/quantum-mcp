// Cycle19 agent-03 — F3 rayon annonce partielle, multi-actions.
// Copie isolée workspace, horloge simulée, MemoryStore, aucun secret réel
// (pepper de fixture comme yourcut-f3-f6-cycle16.test.js).
// Épingle la sémantique (a) actuelle : préfixe évalué avant la première
// servable tué unsupported_action, suffixe non évalué conservé.
// Cas A-F = reproduction du tableau agent-04 cycle18 ; G-I = ajouts cycle19.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createYourcutDeviceService } from "../src/yourcut-device.js";
import { createStore } from "../src/store.js";

const PEPPER = "pepper-test-0123456789-0123456789-abcd";
const READ = ["quantum:yourcut:read"];
const WRITE = ["quantum:yourcut:read", "quantum:yourcut:write"];
const FULL = ["project_list", "preset_list", "clip_split"];
const PARTIAL = ["clip_split"];
const SCOPES = { project_list: READ, preset_list: READ, clip_split: WRITE };

async function paired() {
  let t = Date.now();
  const store = createStore({ storeMemory: true, now: () => t });
  const svc = createYourcutDeviceService({ store, subjectPepper: PEPPER, now: () => t });
  const pairing = await svc.pairingStart("user-a");
  const claim = await svc.pairingClaim(pairing.code,
    { deviceName: "YC", capabilities: FULL });
  const device = await svc.authenticateDevice(claim.device_id, claim.device_token);
  const dispatch = async (action) => (await svc.dispatch(
    "user-a", `yourcut.${action}`, {}, { waitMs: 0, grantedScopes: SCOPES[action] })).command_id;
  const status = async (id) => svc.commandStatus("user-a", id);
  const queue = async () => store.get(`yourcut-queue:${claim.device_id}`);
  return { store, svc, claim, device, dispatch, status, queue, advance: (ms) => { t += ms; } };
}
async function assertFailedUnsupported(status, id, action) {
  const st = await status(id);
  assert.equal(st.status, "failed");
  assert.equal(st.error.code, "unsupported_action");
  assert.equal(st.error.action, action);
}

test("A préfixe project,preset tué, clip horodaté puis servi", async () => {
  const { svc, device, dispatch, status, queue, advance } = await paired();
  const p = await dispatch("project_list"), q = await dispatch("preset_list"), c = await dispatch("clip_split");
  const poll = await svc.poll(device, { capabilities: PARTIAL });
  assert.equal(poll.command, null);
  assert.equal(poll.verification_pending, true);
  await assertFailedUnsupported(status, p, "project_list");
  await assertFailedUnsupported(status, q, "preset_list");
  assert.equal((await status(c)).status, "pending");
  assert.deepEqual(await queue(), [c]);
  advance(5_000);
  assert.equal((await svc.poll(device, { capabilities: PARTIAL })).command?.command_id, c);
});

test("B suffixe non évalué, tué seulement au poll qui l'atteint", async () => {
  const { svc, device, dispatch, status, queue, advance } = await paired();
  const c = await dispatch("clip_split"), p = await dispatch("project_list"), q = await dispatch("preset_list");
  const poll = await svc.poll(device, { capabilities: PARTIAL });
  assert.equal(poll.verification_pending, true);
  assert.equal((await status(p)).status, "pending");
  assert.equal((await status(q)).status, "pending");
  assert.deepEqual(await queue(), [c, p, q]);
  advance(5_000);
  assert.equal((await svc.poll(device, { capabilities: PARTIAL })).command?.command_id, c);
  assert.equal((await status(p)).status, "pending");
  const poll3 = await svc.poll(device, { capabilities: PARTIAL });
  assert.equal(poll3.command, null);
  await assertFailedUnsupported(status, p, "project_list");
  await assertFailedUnsupported(status, q, "preset_list");
  assert.deepEqual(await queue(), []);
});

test("B' ré-annonce complète avant suffixe : transitoire sans effet suffixe", async () => {
  const { svc, device, dispatch, status, advance } = await paired();
  const c = await dispatch("clip_split"), p = await dispatch("project_list"), q = await dispatch("preset_list");
  await svc.poll(device, { capabilities: PARTIAL });
  advance(5_000);
  assert.equal((await svc.poll(device, { capabilities: PARTIAL })).command?.command_id, c);
  const poll = await svc.poll(device, { capabilities: FULL });
  assert.equal(poll.verification_pending, true); // project horodaté, pas tué
  assert.equal((await status(p)).status, "pending");
  assert.equal((await status(q)).status, "pending");
  advance(5_000);
  assert.equal((await svc.poll(device, { capabilities: FULL })).command?.command_id, p);
});

test("C project tué, clip barrière, preset suffixe tué au poll suivant", async () => {
  const { svc, device, dispatch, status, advance } = await paired();
  const p = await dispatch("project_list"), c = await dispatch("clip_split"), q = await dispatch("preset_list");
  await svc.poll(device, { capabilities: PARTIAL });
  await assertFailedUnsupported(status, p, "project_list");
  assert.equal((await status(q)).status, "pending");
  advance(5_000);
  assert.equal((await svc.poll(device, { capabilities: PARTIAL })).command?.command_id, c);
  assert.equal((await status(q)).status, "pending");
  await svc.poll(device, { capabilities: PARTIAL });
  await assertFailedUnsupported(status, q, "preset_list");
});

test("D aucune servable : file entière tuée en un poll", async () => {
  const { svc, device, dispatch, status, queue } = await paired();
  const p = await dispatch("project_list"), q = await dispatch("preset_list");
  const poll = await svc.poll(device, { capabilities: PARTIAL });
  assert.equal(poll.command, null);
  assert.equal(poll.verification_pending, undefined);
  await assertFailedUnsupported(status, p, "project_list");
  await assertFailedUnsupported(status, q, "preset_list");
  assert.deepEqual(await queue(), []);
});

test("E retrait pendant les 5 s : tête tuée, suivante horodatée même passe", async () => {
  const { svc, device, dispatch, status, advance } = await paired();
  const c = await dispatch("clip_split"), p = await dispatch("project_list");
  await svc.poll(device, { capabilities: FULL });
  advance(5_000);
  const poll = await svc.poll(device, { capabilities: ["project_list"] });
  assert.equal(poll.command, null);
  assert.equal(poll.verification_pending, true);
  await assertFailedUnsupported(status, c, "clip_split");
  assert.equal((await status(p)).status, "pending");
  advance(5_000);
  assert.equal((await svc.poll(device, { capabilities: ["project_list"] })).command?.command_id, p);
});

test("F poll anticipé +1 s : retry_after_sec=4, suffixe non évalué", async () => {
  const { svc, device, dispatch, status, advance } = await paired();
  const c = await dispatch("clip_split"), p = await dispatch("project_list");
  await svc.poll(device, { capabilities: PARTIAL });
  advance(1_000);
  const poll = await svc.poll(device, { capabilities: PARTIAL });
  assert.equal(poll.verification_pending, true);
  assert.equal(poll.retry_after_sec, 4);
  assert.equal((await status(c)).status, "pending");
  assert.equal((await status(p)).status, "pending");
});

test("G annonce inconnue seule : empty_ignored, aucun retrait", async () => {
  const { svc, device, dispatch, status, advance } = await paired();
  const p = await dispatch("project_list");
  const poll = await svc.poll(device, { capabilities: ["action_inexistante"] });
  assert.equal(poll.capabilities_warning, "empty_ignored");
  assert.deepEqual([...poll.capabilities].sort(), [...FULL].sort());
  assert.equal((await status(p)).status, "pending");
  advance(5_000);
  assert.equal((await svc.poll(device, {})).command?.command_id, p);
});

test("H ré-annonce complète après mort du préfixe : pas de résurrection", async () => {
  const { svc, device, dispatch, status, queue } = await paired();
  const p = await dispatch("project_list"), q = await dispatch("preset_list");
  await svc.poll(device, { capabilities: PARTIAL });
  await assertFailedUnsupported(status, p, "project_list");
  const poll = await svc.poll(device, { capabilities: FULL });
  assert.equal(poll.command, null);
  await assertFailedUnsupported(status, p, "project_list");
  await assertFailedUnsupported(status, q, "preset_list");
  assert.deepEqual(await queue(), []);
});

test("I après annonce partielle, dispatch non annoncé refusé d'emblée", async () => {
  const { svc, device, dispatch } = await paired();
  const c = await dispatch("clip_split");
  await svc.poll(device, { capabilities: PARTIAL });
  await assert.rejects(
    svc.dispatch("user-a", "yourcut.project_list", {}, { waitMs: 0, grantedScopes: READ }),
    (err) => err.code === "unsupported_action");
  assert.ok(c);
});
