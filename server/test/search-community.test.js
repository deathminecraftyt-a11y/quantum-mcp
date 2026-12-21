// Backend communautaire Quantum Search hébergé dans le MCP (2026-12-21) :
// cycle complet publish 2 temps -> catalog/read -> install/remove ->
// withdraw -> retry refusé, auteur seul, CLI quantum search community …,
// catalogue public sans author_subject.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runTool } from "../src/tools.js";
import { MemoryStore } from "../src/store.js";
import { createSearchCommunityBackend } from "../src/search-community.js";

const FULL = ["quantum:full"];
const draft = (over = {}) => ({
  kind: "visual_effect", title: "Thème bleu royal Search",
  summary: "Effet bleu royal translucide pour Quantum Search.",
  tags: ["theme", "bleu-royal"], license: "MIT",
  content: { format: "css", body: ".quantum { color: #1D4ED8; }" },
  idempotency_key: "search-community-test-1", ...over,
});
const makeCtx = (subject = "user-1") => {
  const store = new MemoryStore();
  const backend = createSearchCommunityBackend({
    store, publicBase: "https://quantum-mcp.example.org" });
  return { store, backend,
    ctx: { subject, scopes: FULL, searchCommunity: backend } };
};

test("search branché : cycle complet réversible + retry jamais republié", async () => {
  const { ctx, backend } = makeCtx();
  const empty = await runTool("search.community_catalog", {}, ctx);
  assert.equal(empty.total, 0);
  assert.equal(empty.total_is_exact, true);

  const pending = await runTool("search.community_publish", draft(), ctx);
  assert.equal(pending.status, "approval_pending");
  assert.equal((await runTool("search.community_catalog", {}, ctx)).total, 0,
    "pending : rien publié");

  const published = await runTool("search.community_publish",
    { ...draft(), approved: true, approval_hash: pending.approval_hash }, ctx);
  assert.equal(published.status, "published");
  assert.equal(published.published, true);
  assert.equal(published.human_validated, false);
  assert.match(published.url, /\/community\/search\/addons\//);
  const id = published.addon_id;

  // Retry même clé + même contenu : dédupliqué, pas de doublon.
  const retry = await runTool("search.community_publish",
    { ...draft(), approved: true, approval_hash: pending.approval_hash }, ctx);
  assert.equal(retry.deduplicated, true);
  assert.equal(retry.addon_id, id);

  const catalog = await runTool("search.community_catalog",
    { query: "bleu royal" }, ctx);
  assert.equal(catalog.total, 1);
  assert.equal(catalog.addons[0].installed, false);
  assert.equal(catalog.addons[0].author_name, null);

  const read = await runTool("search.community_read", { addon_id: id }, ctx);
  assert.equal(read.addon.content.body, ".quantum { color: #1D4ED8; }");

  const installed = await runTool("search.community_install",
    { addon_id: id, approved: true }, ctx);
  assert.equal(installed.installed, true);
  assert.equal(installed.device_applied, null, "appareil non confirmé = null honnête");
  const again = await runTool("search.community_install",
    { addon_id: id, approved: true }, ctx);
  assert.equal(again.already, true);
  assert.equal((await runTool("search.community_catalog", {}, ctx))
    .addons[0].installs_count, 1, "compteur honnête, pas de double compte");
  assert.equal((await runTool("search.community_catalog", {}, ctx))
    .addons[0].installed, true);

  const removed = await runTool("search.community_remove",
    { addon_id: id, approved: true }, ctx);
  assert.equal(removed.removed, true);
  assert.equal((await runTool("search.community_catalog", {}, ctx))
    .addons[0].installs_count, 0);

  // Catalogue public (synchro app) : publié visible, aucun author_subject.
  const pub = await backend.publicCatalog({});
  assert.equal(pub.total, 1);
  assert.ok(!JSON.stringify(pub).includes("author_subject"));
  assert.ok(!JSON.stringify(pub).includes("user-1"));
  const pubRead = await backend.publicRead(id);
  assert.equal(pubRead.content.format, "css");
  assert.ok(!("author_subject" in pubRead));

  const withdrawn = await runTool("search.community_withdraw",
    { addon_id: id, approved: true }, ctx);
  assert.equal(withdrawn.status, "withdrawn");
  assert.equal((await runTool("search.community_catalog", {}, ctx)).total, 0);
  assert.equal((await backend.publicCatalog({})).total, 0);
  assert.equal(await backend.publicRead(id), null);
  await assert.rejects(runTool("search.community_read", { addon_id: id }, ctx),
    (e) => e.code === "community_not_found");
  // Retry même clé après retrait : refusé, jamais republié.
  await assert.rejects(runTool("search.community_publish",
    { ...draft(), approved: true, approval_hash: pending.approval_hash }, ctx),
    (e) => e.code === "community_withdrawn");
  assert.equal((await runTool("search.community_catalog", {}, ctx)).total, 0);
});

test("search branché : retrait auteur seul, install inconnu refusé", async () => {
  const { ctx, backend } = makeCtx("auteur-1");
  const pending = await runTool("search.community_publish", draft(), ctx);
  const published = await runTool("search.community_publish",
    { ...draft(), approved: true, approval_hash: pending.approval_hash }, ctx);
  const other = { subject: "autre-2", scopes: FULL, searchCommunity: backend };
  await assert.rejects(runTool("search.community_withdraw",
    { addon_id: published.addon_id, approved: true }, other),
    (e) => e.code === "community_forbidden");
  await assert.rejects(runTool("search.community_install",
    { addon_id: "inconnu-123", approved: true }, ctx),
    (e) => e.code === "community_not_found");
  // L'autre compte peut installer (catalogue public), compteur = 1.
  const installed = await runTool("search.community_install",
    { addon_id: published.addon_id, approved: true }, other);
  assert.equal(installed.installed, true);
});

test("cli quantum search community : dispatch allowlist, shell false", async () => {
  const { ctx } = makeCtx();
  const out = await runTool("cli.run",
    { command: "quantum search community catalog", arguments: { limit: 5 } }, ctx);
  assert.equal(out.tool, "search.community_catalog");
  assert.equal(out.shell, false);
  assert.equal(out.result.total, 0);
  const pending = await runTool("cli.run",
    { command: "quantum search community publish", arguments: draft() }, ctx);
  assert.equal(pending.result.status, "approval_pending");
  const published = await runTool("cli.run",
    { command: "quantum search community publish",
      arguments: { ...draft(), approved: true,
        approval_hash: pending.result.approval_hash } }, ctx);
  assert.equal(published.result.status, "published");
});
