// Cycle16 agent-07 — F3–F6 serveur (copie isolée work-07, aucun secret réel :
// pepper de test ci-dessous, comme yourcut-l2-l4.test.js).
// Ordre agent-04 cycle15 : F6, F3, F4 (F5 = ops, pas de code).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createYourcutDeviceService } from "../src/yourcut-device.js";
import { createStore } from "../src/store.js";

const PEPPER = "pepper-test-0123456789-0123456789-abcd";
const READ = ["quantum:yourcut:read"];
const WRITE = ["quantum:yourcut:read", "quantum:yourcut:write"];

async function pairedSvc() {
  // Horloge simulée (résolution combinée cycle17) : le double poll
  // +5 s exige un premier poll d'horodatage puis une seconde
  // vérification ; pollServed fait les deux sans affaiblir les
  // assertions d'origine (service, scopes, échecs terminaux).
  let t = Date.now();
  const advance = (ms) => { t += ms; };
  const store = createStore({ storeMemory: true, now: () => t });
  const svc = createYourcutDeviceService({ store, subjectPepper: PEPPER, now: () => t });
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

test("F6 cycle16 : scopes valides en ordre permuté servis, doublon/inconnu refusés", async () => {
  const { store, svc, device, advance } = await pairedSvc();
  const pending = await svc.dispatch("user-a", "yourcut.project_list", {},
    { waitMs: 0, grantedScopes: WRITE });
  const cmd = await store.get(`yourcut-command:${pending.command_id}`);
  // Même ensemble, ordre inverse de l'ordre canonique read/write/full.
  await store.set(`yourcut-command:${pending.command_id}`,
    { ...cmd, grantedScopes: [...WRITE].reverse() }, 3600);
  const poll = await pollServed(svc, device, advance);
  assert.equal(poll.command?.command_id, pending.command_id);
  assert.deepEqual(poll.command.granted_scopes, WRITE); // servi en ordre canonique
  // Non-régression : doublon et scope inconnu restent malformed.
  for (const [label, scopes] of [
    ["doublon", [...READ, ...READ]],
    ["inconnu", [...READ, "quantum:wiki:write"]],
    ["non-tableau", "quantum:yourcut:read"],
  ]) {
    const p = await svc.dispatch("user-a", "yourcut.project_list", {},
      { waitMs: 0, grantedScopes: READ });
    const c = await store.get(`yourcut-command:${p.command_id}`);
    await store.set(`yourcut-command:${p.command_id}`,
      { ...c, grantedScopes: scopes }, 3600);
    assert.equal((await svc.poll(device, {})).command, null, label);
    const st = await svc.commandStatus("user-a", p.command_id);
    assert.equal(st.status, "failed", label);
    assert.equal(st.error.code, "command_malformed", label);
  }
});

test("F3 cycle16 : capacité retirée après dispatch = non servie, échec typé", async () => {
  const { store, svc, claim, device, advance } = await pairedSvc();
  const pending = await svc.dispatch("user-a", "yourcut.project_list", {},
    { waitMs: 0, grantedScopes: READ });
  // Ré-annonce non vide SANS project_list : retrait explicite.
  const poll = await svc.poll(device, { capabilities: ["clip_split"] });
  assert.equal(poll.command, null);
  const st = await svc.commandStatus("user-a", pending.command_id);
  assert.equal(st.status, "failed");
  assert.equal(st.error.code, "unsupported_action");
  assert.equal(st.error.action, "project_list");
  assert.deepEqual(await store.get(`yourcut-queue:${claim.device_id}`), []);
  // Non-régression 1 : capacité toujours annoncée = servie.
  const p2 = await svc.dispatch("user-a", "yourcut.clip_split", {},
    { waitMs: 0, grantedScopes: WRITE });
  assert.equal((await pollServed(svc, device, advance,
    { capabilities: ["clip_split", "project_list"] })).command?.command_id, p2.command_id);
  // Non-régression 2 : liste vide ignorée (empty_ignored), pas un retrait.
  const p3 = await svc.dispatch("user-a", "yourcut.project_list", {},
    { waitMs: 0, grantedScopes: READ });
  const poll3 = await pollServed(svc, device, advance, { capabilities: [] });
  assert.equal(poll3.capabilities_warning, "empty_ignored");
  assert.equal(poll3.command?.command_id, p3.command_id);
  // Non-régression 3 : poll sans champ capabilities = inchangé.
  const p4 = await svc.dispatch("user-a", "yourcut.project_list", {},
    { waitMs: 0, grantedScopes: READ });
  assert.equal((await pollServed(svc, device, advance)).command?.command_id, p4.command_id);
});

test("F4 cycle16 : commande altérée dans le store jamais servie ni done", async () => {
  const { store, svc, device, advance } = await pairedSvc();
  const tamper = async (patch) => {
    const p = await svc.dispatch("user-a", "yourcut.project_list",
      { project_id: "p1", nested: { b: 2, a: 1 } },
      { waitMs: 0, grantedScopes: READ });
    const cmd = await store.get(`yourcut-command:${p.command_id}`);
    await store.set(`yourcut-command:${p.command_id}`, { ...cmd, ...patch(cmd) }, 3600);
    return p.command_id;
  };
  const cases = [
    ["args", () => ({ args: { project_id: "p2", nested: { b: 2, a: 1 } } })],
    ["tool+action cohérents", () => ({ tool: "yourcut.clip_split", action: "clip_split" })],
    ["scopes élargis", () => ({ grantedScopes: WRITE })],
    ["expiresAt +60", (c) => ({ expiresAt: c.expiresAt + 60 })],
    ["commandHash absent (legacy)", () => ({ commandHash: undefined })],
    ["commandHash tronqué", (c) => ({ commandHash: String(c.commandHash ?? "").slice(0, 16) })],
  ];
  for (const [label, patch] of cases) {
    const id = await tamper(patch);
    assert.equal((await svc.poll(device, {})).command, null, label);
    const st = await svc.commandStatus("user-a", id);
    assert.equal(st.status, "failed", label);
    assert.equal(st.error.code, "command_malformed", label);
  }
  // Intacte, clés args réordonnées dans le store : servie (canonique stable),
  // puis altération APRÈS service : résultat jamais done.
  const p = await svc.dispatch("user-a", "yourcut.project_list",
    { project_id: "p1", nested: { b: 2, a: 1 } }, { waitMs: 0, grantedScopes: READ });
  const cmd = await store.get(`yourcut-command:${p.command_id}`);
  assert.match(cmd.commandHash ?? "", /^[0-9a-f]{64}$/);
  await store.set(`yourcut-command:${p.command_id}`,
    { ...cmd, args: { nested: { a: 1, b: 2 }, project_id: "p1" } }, 3600);
  assert.equal((await pollServed(svc, device, advance)).command?.command_id, p.command_id);
  const served = await store.get(`yourcut-command:${p.command_id}`);
  await store.set(`yourcut-command:${p.command_id}`,
    { ...served, args: { project_id: "p9" } }, 3600);
  const res = await svc.reportResult(device, p.command_id,
    { ok: true, result: { projects: [] } });
  assert.equal(res.status, "failed");
  assert.equal(res.error.code, "command_malformed");
  // Flux intact complet : servie + done accepté.
  const ok = await svc.dispatch("user-a", "yourcut.project_list", {},
    { waitMs: 0, grantedScopes: READ });
  assert.equal((await pollServed(svc, device, advance)).command?.command_id, ok.command_id);
  assert.equal((await svc.reportResult(device, ok.command_id,
    { ok: true, result: { projects: [] } })).status, "done");
  // Args non JSON rejetés au dispatch, rien mis en file.
  const circular = {}; circular.self = circular;
  for (const bad of [circular, { n: 10n }, { f: () => 1 }, { u: undefined }, { x: NaN }])
    await assert.rejects(
      svc.dispatch("user-a", "yourcut.project_list", bad,
        { waitMs: 0, grantedScopes: READ }),
      (e) => e.code === "command_malformed");
  assert.equal((await svc.poll(device, {})).command, null);
});
