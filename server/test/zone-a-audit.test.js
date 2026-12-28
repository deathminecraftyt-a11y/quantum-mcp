// Zone A audit 2026-12-23 (agents 01/02/04/13/14) : scopes honnêtes,
// whoami sans mint write, spaces 16, rendu canonique, élicitation
// fail-closed, device_revoke approved requis.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TOOLS, toolByName, runTool, hasScope, SCOPE_LABELS } from "../src/tools.js";
import { GUIDE, PARITY, GUIDE_VERSION } from "../src/guide.js";
import { SENSITIVE_TOOLS } from "../src/elicitation.js";
import { WIKI_SPACES } from "../src/ecosystem.js";

test("scopes: favorites/draft_status en read, hub.skills_install en write", () => {
  for (const n of ["wiki.favorites_list", "wiki.draft_status"]) {
    const t = toolByName(n);
    assert.equal(t.scope, "quantum:wiki:read", n);
    assert.equal(t.annotations.readOnlyHint, true, n);
    assert.match(t.description, /quantum:wiki:read/, n);
  }
  const install = toolByName("hub.skills_install");
  assert.equal(install.scope, "quantum:hub:write");
  assert.equal(install.annotations.readOnlyHint, false);
  assert.match(install.description, /quantum:hub:write/);
  assert.equal(hasScope(["quantum:hub:read"], install.scope), false);
  assert.equal(hasScope(["quantum:hub:write"], install.scope), true);
  assert.match(SCOPE_LABELS["quantum:wiki:read"], /favoris/);
  assert.match(SCOPE_LABELS["quantum:hub:write"], /Installer un skill/);
  // Invariant registre : readOnly => scope read, écriture => scope write,
  // sauf allowlist justifiée (chat.message_draft émet l'approbation,
  // cli.run re-contrôle le scope cible, wiki.draft_propose n'envoie rien
  // mais reste write, yourcut.plan_preview dry-run en write).
  const allowReadOnlyWrite = new Set(["chat.message_draft", "yourcut.plan_preview"]);
  const allowWriteRead = new Set(["cli.run"]);
  for (const t of TOOLS) {
    if (t.annotations.readOnlyHint === true && !allowReadOnlyWrite.has(t.name))
      assert.match(t.scope, /:read$/, `${t.name} readOnly mais scope ${t.scope}`);
    if (t.annotations.readOnlyHint === false && !allowWriteRead.has(t.name))
      assert.match(t.scope, /:write$/, `${t.name} écriture mais scope ${t.scope}`);
  }
});

test("whoami: wiki_scopes_granted honnête, aucun mint write", async () => {
  const needs = [];
  const sessions = { resolveAccessToken: async (authCtx, need) => {
    needs.push(need);
    return { wikiUserId: "wiki-user-1", wikiScopes: ["wiki:read"],
      revocationEpoch: 1, expiresAt: null, source: "per_user" };
  } };
  const base = { fetchImpl: async () => { throw new Error("offline"); },
    skillsIndex: [], chatBase: "https://example.invalid",
    now: () => Date.now(), subject: "user-1", clientId: "c1",
    wikiSessions: sessions, wikiSessionMode: "per_user" };
  const write = await runTool("ecosystem.whoami", {},
    { ...base, scopes: ["quantum:ecosystem:read", "quantum:wiki:write"] });
  const wiki = write.linked_services.wiki_ai;
  assert.deepEqual(wiki.wiki_scopes, ["wiki:read"]); // session diagnostic
  assert.equal(wiki.wiki_session_need, "read");
  assert.deepEqual(wiki.wiki_scopes_granted, ["wiki:read", "wiki:write"]);
  assert.equal(wiki.wiki_write_granted, true);
  assert.deepEqual(needs, ["read"]); // jamais de session write mintée
  const read = await runTool("ecosystem.whoami", {},
    { ...base, scopes: ["quantum:ecosystem:read", "quantum:wiki:read"] });
  assert.deepEqual(read.linked_services.wiki_ai.wiki_scopes_granted, ["wiki:read"]);
  assert.equal(read.linked_services.wiki_ai.wiki_write_granted, false);
  const none = await runTool("ecosystem.whoami", {},
    { ...base, scopes: ["quantum:ecosystem:read"] });
  assert.deepEqual(none.linked_services.wiki_ai.wiki_scopes_granted, []);
  assert.equal(none.linked_services.wiki_ai.error_code, "wiki_scope_not_granted");
});

test("guide: 16 spaces = WIKI_SPACES, skills inclus, version bumpée", () => {
  const wiki = PARITY.projets.find((p) => p.id === "wiki-ai");
  assert.deepEqual(wiki.spaces, WIKI_SPACES.map((s) => s.id));
  assert.equal(wiki.spaces.length, 16);
  assert.ok(wiki.spaces.includes("skills"));
  assert.deepEqual(
    toolByName("wiki.space_read").inputSchema.properties.space.enum,
    WIKI_SPACES.map((s) => s.id));
  assert.equal(GUIDE_VERSION, "1.56.0"); // Quantum Control 2026-12-28
  assert.match(JSON.stringify(GUIDE.workflows.yourcut_montage),
    /render_create \(rendu unique\)/);
  assert.match(JSON.stringify(GUIDE.workflows.yourcut_montage),
    /transitions_not_applied/);
});

test("rendu: descriptions canoniques, transitions_not_applied signalé", async () => {
  for (const n of ["yourcut.export_preview", "yourcut.job_start",
      "yourcut.render_batch_create"]) {
    const d = toolByName(n).description;
    assert.match(d, /render_batch_create/, n);
    assert.doesNotMatch(d, /reste render_create|dédié approuvé \(render_create\)|mêmes paramètres que render_create/, n);
  }
  assert.match(toolByName("yourcut.render_batch_create").description,
    /transitions_not_applied/);
  const ctx = { subject: "u1", scopes: ["quantum:yourcut:write"], clientApproval: { source: "mcp_elicitation", decision: "accept_once" },
    yourcutDevice: {
      deviceStatus: async () => ({ device_linked: true, devices: [{ device_id: "d1" }] }),
      dispatch: async () => ({ status: "pending", command_id: "cmd-1" }),
      commandStatus: async () => ({ status: "done", tool: "yourcut.render_batch_create",
        result: { artifact_id: "a1" } }),
    } };
  const dispatched = await runTool("yourcut.render_batch_create",
    { project_id: "p1", items: [{ preset_id: "yourcut-shorts" }],
      expected_revision: 1, idempotency_key: "k1" }, ctx);
  assert.equal(dispatched.transitions_not_applied, true);
  assert.match(dispatched.transitions_warning, /transitions/);
  const status = await runTool("yourcut.command_status", { command_id: "cmd-1" }, ctx);
  assert.equal(status.transitions_not_applied, true);
});

test("élicitation fail-closed: sensible sans canal = refus, approved auto ne suffit pas", async () => {
  assert.ok(SENSITIVE_TOOLS.has("hub.skills_install"));
  const noChannel = { fetchImpl: async () => { throw new Error("offline"); },
    skillsIndex: [], subject: "u1", scopes: ["quantum:full"],
    clientApproval: null };
  await assert.rejects(
    runTool("wiki.article_publish",
      { approved: true, title: "T", summary: "S", body: "B",
        space: "wiki", sources: [{ url: "https://example.org/" }] }, noChannel),
    (err) => err.code === "approval_channel_required" && err.safe === true);
  await assert.rejects(
    runTool("hub.skills_install", { name: "design-premium", approved: true }, noChannel),
    (err) => err.code === "approval_channel_required");
  await assert.rejects(
    runTool("search.device_revoke", { device_id: "d1", approved: true }, noChannel),
    (err) => err.code === "approval_channel_required");
  // 1er temps 2-temps (sans hash) : préparation seulement, pas bloqué.
  const prep = await runTool("wiki.space_documents_delete",
    { space: "office", doc_key: "notes", base_version: 1 },
    { ...noChannel, wikiWrite: {}, wikiSessionMode: "off" }).catch((e) => e);
  assert.notEqual(prep?.code, "approval_channel_required");
});

test("device_revoke: approved requis schéma + handler (search et yourcut)", async () => {
  for (const n of ["search.device_revoke", "yourcut.device_revoke"]) {
    const t = toolByName(n);
    assert.ok(t.inputSchema.required.includes("approved"), n);
    assert.equal(t.inputSchema.properties.approved.type, "boolean", n);
  }
  const elicited = { subject: "u1",
    clientApproval: { source: "mcp_elicitation", decision: "accept_once" },
    searchDevice: { revokeDevice: async () => ({ revoked: true }) },
    yourcutDevice: {
      deviceStatus: async () => ({ device_linked: true, devices: [{ device_id: "d1" }] }),
      revokeDevice: async () => ({ revoked: true }),
    } };
  await assert.rejects(runTool("search.device_revoke", { device_id: "d1" }, elicited),
    (err) => err.code === "approval_required");
  await assert.rejects(runTool("yourcut.device_revoke", { device_id: "d1" }, elicited),
    (err) => err.code === "approval_required");
  assert.equal((await runTool("search.device_revoke",
    { device_id: "d1", approved: true }, elicited)).revoked, true);
  assert.equal((await runTool("yourcut.device_revoke",
    { device_id: "d1", approved: true }, elicited)).revoked, true);
  // Exemples du guide alignés sur le schéma.
  for (const n of ["search.device_revoke", "yourcut.device_revoke"]) {
    const ex = GUIDE.exemples.find((e) => e.outil === n);
    assert.equal(ex.arguments.approved, true, n);
  }
});
