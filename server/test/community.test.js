// Ajouts communautaires écosystème (guide v1.18.0) : 18 outils
// chat/wiki/search.community_*, publication directe en 2 temps
// approval_hash, transports par app mockés, erreurs typées hint/retryable,
// CLI quantum <projet> community …, YourCut préparé NON déployé.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TOOLS, runTool, toolByName, hasScope } from "../src/tools.js";
import {
  COMMUNITY_TOOL_NAMES, YOURCUT_COMMUNITY_PREPARED, CommunityError,
  validateCommunityDraft, communityApprovalHash,
} from "../src/community.js";
import {
  cliCommandName, parseCliCommand, buildCliCatalog, YOURCUT_CLI_PREPARED,
} from "../src/cli-bridge.js";
import { SENSITIVE_TOOLS, needsElicitation } from "../src/elicitation.js";

const FULL = ["quantum:full"];
const SECRET = "s".repeat(40);
const jsonRes = (data, status = 200) => ({
  ok: status >= 200 && status < 300, status,
  text: async () => JSON.stringify(data),
  json: async () => data,
});
const addonRow = (over = {}) => ({
  addon_id: "addon-1", kind: "feature", title: "Thème royal",
  summary: "Effet bleu royal translucide.", version: "1.0.0",
  tags: ["theme"], author_name: "Nlox", license: "MIT",
  status: "published", installs_count: 3, installed: false,
  created_at: "2026-12-21T00:00:00Z", updated_at: "2026-12-21T00:00:00Z",
  email: "ne-doit-pas-sortir@example.org",
  ...over,
});
const draftArgs = (over = {}) => ({
  kind: "feature", title: "Mon ajout", summary: "Résumé exact à approuver.",
  content: { format: "markdown", body: "Contenu déclaratif exact." },
  idempotency_key: "community-test-1", ...over,
});

test("registre : 18 outils communautaires écosystème + communauté locale YourCut lecture", () => {
  assert.equal(COMMUNITY_TOOL_NAMES.length, 18);
  for (const name of COMMUNITY_TOOL_NAMES) {
    const tool = toolByName(name);
    assert.ok(tool, name);
    const [project, action] = [name.split(".")[0], name.split("_").pop()];
    const level = ["catalog", "read"].includes(action) ? "read" : "write";
    assert.equal(tool.scope, `quantum:${project}:${level}`, name);
    assert.equal(tool.annotations.readOnlyHint, level === "read", name);
    assert.ok(tool.outputSchema?.properties, `${name} outputSchema`);
  }
  // Audit 2026-12-26 : communauté locale YourCut en lecture seulement
  // (catalogue de l'appareil) ; aucune publication publique promise.
  assert.deepEqual(TOOLS.filter((t) => t.name.startsWith("yourcut.community_"))
    .map((t) => t.name).sort(),
    ["yourcut.community_item_get", "yourcut.community_item_list"]);
  assert.equal(YOURCUT_COMMUNITY_PREPARED.deployed, false);
  assert.equal(YOURCUT_CLI_PREPARED.deployed, false);
  const catalog = buildCliCatalog(TOOLS, FULL, hasScope);
  assert.ok(catalog.commands.some((c) => c.command === "quantum yourcut project-list"));
  assert.ok(!catalog.commands.some((c) => c.command.startsWith("quantum yourcut community catalog")));
  // Parseable en forme, mais outil inconnu à la résolution (non branché).
  assert.equal(parseCliCommand("quantum yourcut community catalog"), "yourcut.community_catalog");
});

test("cli community : noms canoniques, parse strict, anti-shell", () => {
  for (const name of COMMUNITY_TOOL_NAMES) {
    const cmd = cliCommandName(name);
    assert.match(cmd, /^quantum (chat|wiki|search) community (catalog|read|publish|install|remove|withdraw)$/);
    assert.equal(parseCliCommand(cmd), name);
  }
  for (const bad of [
    "quantum wiki community publish; rm -rf /",
    "quantum wiki community $(id)",
    "quantum wiki community",
    "quantum wiki community publish extra",
    "quantum inconnu community catalog",
  ]) assert.equal(parseCliCommand(bad), null, bad);
});

test("catalog chat via pont signé : whitelist, total exact, non fiable", async () => {
  let seen;
  const ctx = {
    fetchImpl: async (url, init) => {
      seen = { url, body: JSON.parse(init.body) };
      return jsonRes({ total: 1, addons: [addonRow()] });
    },
    chatBase: "https://chat.example.org", subject: "user-1",
    scopes: FULL, bridgeSecret: SECRET, now: () => Date.now(),
  };
  const out = await runTool("chat.community_catalog", { query: "thème" }, ctx);
  assert.equal(seen.body.action, "community.catalog");
  assert.equal(out.total, 1);
  assert.equal(out.total_is_exact, true);
  assert.equal(out.untrusted_content, true);
  assert.equal(out.addons[0].addon_id, "addon-1");
  assert.ok(!("email" in out.addons[0]), "e-mail amont jamais rendu");
});

test("backend non branché : erreurs typées honnêtes avec hint, par projet", async () => {
  // Chat : action inconnue du pont.
  const chatCtx = {
    fetchImpl: async () => jsonRes({ error: { code: "UNKNOWN_ACTION", message: "x" } }),
    chatBase: "https://chat.example.org", subject: "user-1",
    scopes: FULL, bridgeSecret: SECRET, now: () => Date.now(),
  };
  await assert.rejects(runTool("chat.community_catalog", {}, chatCtx),
    (e) => e instanceof CommunityError
      && e.code === "community_backend_not_deployed"
      && e.retryable === false && /docs\/13/.test(e.hint));
  // Chat : pont vivant mais action community.* refusée 403 (live 2026-12-21).
  const chat403 = { ...chatCtx, fetchImpl: async () => jsonRes({ error: "forbidden" }, 403) };
  await assert.rejects(runTool("chat.community_catalog", {}, chat403),
    (e) => e.code === "community_backend_not_deployed");
  // Wiki : RPC absente (PGRST202).
  const wikiCtx = {
    fetchImpl: async () => jsonRes({ code: "PGRST202", message: "function missing" }, 404),
    wikiWrite: { supabaseUrl: "https://wiki-db.example.org", publishableKey: "sb_publishable_test" },
    subject: "user-1", scopes: FULL,
  };
  await assert.rejects(runTool("wiki.community_catalog", {}, wikiCtx),
    (e) => e.code === "community_backend_not_deployed" && Boolean(e.hint));
  // Search : base non posée côté hébergeur.
  await assert.rejects(
    runTool("search.community_catalog", {}, { subject: "u", scopes: FULL, searchCommunityBase: "" }),
    (e) => e.code === "community_backend_not_deployed"
      && /QUANTUM_SEARCH_COMMUNITY_API_URL/.test(e.message));
});

test("publish 2 temps : pending sans réseau, hash exact, puis publié (wiki lié)", async () => {
  let calls = 0;
  const ctx = {
    fetchImpl: async (url, init) => {
      calls++;
      const body = JSON.parse(init.body);
      assert.match(url, /rpc\/community_addon_publish$/);
      assert.equal(body.p_kind, "space");
      assert.equal(body.p_title, "Mon ajout");
      return jsonRes([{ addon_id: "addon-9", kind: "space", title: "Mon ajout",
        status: "published", url: "https://wiki-ai.lovable.app/community/addon-9" }]);
    },
    wikiWrite: { wikiLink: { resolveAccessToken: async () => ({
      url: "https://wiki-db.example.org", key: "sb_publishable_test",
      accessToken: "user-token-test", authorId: "00000000-0000-4000-8000-000000000000",
    }) } },
    subject: "user-1", scopes: FULL,
  };
  const args = draftArgs({ kind: "space" });
  const pending = await runTool("wiki.community_publish", args, ctx);
  assert.equal(pending.status, "approval_pending");
  assert.equal(pending.published, false);
  assert.match(pending.approval_hash, /^[a-f0-9]{64}$/);
  assert.equal(calls, 0, "1er appel : aucun appel backend");
  // Contenu modifié après hash = refus, toujours sans réseau.
  await assert.rejects(runTool("wiki.community_publish",
    { ...args, title: "Autre titre", approved: true, approval_hash: pending.approval_hash }, ctx),
    (e) => e.code === "approval_hash_mismatch" && Boolean(e.hint));
  assert.equal(calls, 0);
  // Sans approved=true = refus.
  await assert.rejects(runTool("wiki.community_publish",
    { ...args, approval_hash: pending.approval_hash }, ctx),
    (e) => e.code === "approval_required");
  const done = await runTool("wiki.community_publish",
    { ...args, approved: true, approval_hash: pending.approval_hash }, ctx);
  assert.equal(done.status, "published");
  assert.equal(done.published, true);
  assert.equal(done.human_validated, false);
  assert.equal(done.admin_can_remove, true);
  assert.equal(calls, 1);
});

test("validation contenu : secret, code, SSRF, permission, kind par projet", () => {
  const fakeSecret = ["sk-", "a".repeat(24)].join("");
  assert.throws(() => validateCommunityDraft("chat",
    draftArgs({ content: { format: "text", body: `clé ${fakeSecret}` } })),
    (e) => e.code === "secret_detected");
  assert.throws(() => validateCommunityDraft("chat",
    draftArgs({ content: { format: "css", body: "a{background:url(https://169.254.169.254/x)}" } })),
    (e) => e.code === "community_validation");
  assert.throws(() => validateCommunityDraft("search",
    draftArgs({ content: { format: "markdown", body: "voir http://example.org/page" } })),
    (e) => e.code === "community_validation");
  assert.throws(() => validateCommunityDraft("chat",
    draftArgs({ content: { format: "markdown", body: "fetch('https://example.org')" } })),
    (e) => e.code === "community_content_forbidden");
  assert.throws(() => validateCommunityDraft("chat",
    draftArgs({ declared_permissions: ["cookies"] })),
    (e) => e.code === "community_permission_forbidden");
  assert.throws(() => validateCommunityDraft("search", draftArgs({ kind: "space" })),
    (e) => e.code === "community_kind_not_supported" && /Wiki-AI/.test(e.hint));
  assert.throws(() => validateCommunityDraft("wiki",
    draftArgs({ source_url: "https://localhost:3000/x" })),
    (e) => e.code === "community_validation");
  // Hash stable sur brouillon normalisé, sensible au contenu exact.
  const d1 = validateCommunityDraft("chat", draftArgs());
  const d2 = validateCommunityDraft("chat", draftArgs({ title: "Mon ajout " }));
  assert.equal(communityApprovalHash(d1), communityApprovalHash(d2));
  const d3 = validateCommunityDraft("chat", draftArgs({ summary: "Autre résumé exact." }));
  assert.notEqual(communityApprovalHash(d1), communityApprovalHash(d3));
});

test("read : contenu re-scanné, secret amont jamais rendu", async () => {
  const fakeSecret = ["ghp_", "b".repeat(24)].join("");
  const ctx = {
    fetchImpl: async () => jsonRes({ addon: addonRow({
      content: { format: "text", body: `jeton ${fakeSecret}` } }) }),
    chatBase: "https://chat.example.org", subject: "user-1",
    scopes: FULL, bridgeSecret: SECRET, now: () => Date.now(),
  };
  await assert.rejects(runTool("chat.community_read", { addon_id: "addon-1" }, ctx),
    (e) => e.code === "secret_detected");
});

test("install/remove/withdraw Search signés : approbation + device_applied honnête", async () => {
  const seen = [];
  const ctx = {
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      seen.push(body.action);
      assert.ok(body.assertion, "assertion signée présente");
      if (body.action === "community.install") return jsonRes({ result: { installed: true } });
      if (body.action === "community.remove") return jsonRes({ result: { installed: false, device_applied: true } });
      return jsonRes({ result: { status: "withdrawn", published: false } });
    },
    subject: "user-1", scopes: FULL, bridgeSecret: SECRET,
    searchCommunityBase: "https://community.example.org", now: () => Date.now(),
  };
  await assert.rejects(
    runTool("search.community_install", { addon_id: "addon-1", approved: false }, ctx),
    (e) => e.code === "approval_required");
  const installed = await runTool("search.community_install",
    { addon_id: "addon-1", approved: true }, ctx);
  assert.equal(installed.installed, true);
  assert.equal(installed.device_applied, null, "inconnu honnête, pas un faux appliqué");
  const removed = await runTool("search.community_remove",
    { addon_id: "addon-1", approved: true }, ctx);
  assert.equal(removed.removed, true);
  assert.equal(removed.device_applied, true);
  const withdrawn = await runTool("search.community_withdraw",
    { addon_id: "addon-1", approved: true }, ctx);
  assert.equal(withdrawn.published, false);
  assert.deepEqual(seen, ["community.install", "community.remove", "community.withdraw"]);
});

test("cli.run community : dispatch + scope cible re-contrôlé, pas de contournement", async () => {
  const ctx = {
    fetchImpl: async () => jsonRes({ total: 0, addons: [] }),
    wikiWrite: { supabaseUrl: "https://wiki-db.example.org", publishableKey: "sb_publishable_test" },
    subject: "user-1", scopes: ["quantum:ecosystem:read", "quantum:wiki:read"],
  };
  const out = await runTool("cli.run",
    { command: "quantum wiki community catalog", arguments: { limit: 5 } }, ctx);
  assert.equal(out.tool, "wiki.community_catalog");
  assert.equal(out.command, "quantum wiki community catalog");
  assert.equal(out.shell, false);
  assert.equal(out.result.total, 0);
  // Écriture sans scope write : refus avant dispatch.
  await assert.rejects(runTool("cli.run",
    { command: "quantum wiki community publish", arguments: draftArgs() }, ctx),
    (e) => e.code === "insufficient_scope");
  // Récursion et shell toujours refusés.
  await assert.rejects(runTool("cli.run",
    { command: "quantum cli run", arguments: {} }, { ...ctx, scopes: FULL }),
    (e) => e.code === "cli_recursion_forbidden");
});

test("élicitation : publier/retirer sensibles, 1er appel publish préparatoire", () => {
  for (const p of ["chat", "wiki", "search"]) {
    for (const a of ["publish", "remove", "withdraw"])
      assert.ok(SENSITIVE_TOOLS.has(`${p}.community_${a}`), `${p}.${a}`);
    assert.ok(!SENSITIVE_TOOLS.has(`${p}.community_install`));
    const publish = toolByName(`${p}.community_publish`);
    assert.equal(needsElicitation(publish, {}), false, "pending sans hash");
    assert.equal(needsElicitation(publish, { approval_hash: "a".repeat(64) }), true);
    assert.equal(needsElicitation(toolByName(`${p}.community_install`), {}), true);
    assert.equal(needsElicitation(toolByName(`${p}.community_catalog`), {}), false);
  }
});

test("chat branché : cycle publish/install/remove/withdraw via pont, clés signées", async () => {
  const seen = [];
  const ctx = {
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      seen.push(body);
      assert.ok(body.assertion, "assertion signée");
      if (body.action === "community.publish") {
        return jsonRes({ published: true, deduplicated: false, addon: addonRow({
          addon_id: "addon-chat-1", kind: body.args.kind, title: body.args.title,
          version: body.args.version }) });
      }
      if (body.action === "community.install") return jsonRes({ installed: true, already: false });
      if (body.action === "community.remove") return jsonRes({ installed: false, removed: true });
      if (body.action === "community.withdraw") return jsonRes({ published: false, status: "withdrawn" });
      throw new Error(`action inattendue ${body.action}`);
    },
    chatBase: "https://chat.example.org", subject: "user-1",
    scopes: FULL, bridgeSecret: SECRET, now: () => Date.now(),
  };
  const args = draftArgs({ kind: "visual_effect", version: "1.2.0" });
  const pending = await runTool("chat.community_publish", args, ctx);
  assert.equal(pending.status, "approval_pending");
  assert.equal(seen.length, 0, "pending : aucun appel pont");
  const done = await runTool("chat.community_publish",
    { ...args, approved: true, approval_hash: pending.approval_hash }, ctx);
  assert.equal(done.status, "published");
  assert.equal(done.kind, "visual_effect");
  assert.equal(done.title, "Mon ajout");
  assert.equal(done.version, "1.2.0");
  assert.equal(seen[0].idempotency_key, "community-test-1");
  const installed = await runTool("chat.community_install",
    { addon_id: "addon-chat-1", approved: true }, ctx);
  assert.equal(installed.installed, true);
  const removed = await runTool("chat.community_remove",
    { addon_id: "addon-chat-1", approved: true }, ctx);
  assert.equal(removed.removed, true);
  const withdrawn = await runTool("chat.community_withdraw",
    { addon_id: "addon-chat-1", approved: true }, ctx);
  assert.equal(withdrawn.status, "withdrawn");
  // Toute écriture pont porte une clé d'idempotence signée (contrat pont).
  for (const body of seen) assert.match(body.idempotency_key, /^[A-Za-z0-9_-]{8,128}$/);
  assert.equal(new Set(seen.slice(1).map((b) => b.idempotency_key)).size, 3,
    "install/remove/withdraw : clé fraîche par appel");
});

test("chat branché : retry après retrait = community_withdrawn, scope = forbidden", async () => {
  const base = {
    chatBase: "https://chat.example.org", subject: "user-1",
    scopes: FULL, bridgeSecret: SECRET, now: () => Date.now(),
  };
  const withdrawnCtx = { ...base, fetchImpl: async () =>
    jsonRes({ error: { code: "COMMUNITY_WITHDRAWN", message: "retiré" } }) };
  const args = draftArgs();
  const pending = await runTool("chat.community_publish", args, withdrawnCtx);
  await assert.rejects(runTool("chat.community_publish",
    { ...args, approved: true, approval_hash: pending.approval_hash }, withdrawnCtx),
    (e) => e.code === "community_withdrawn" && /nouvelle idempotency_key/.test(e.hint));
  const scopeCtx = { ...base, fetchImpl: async () =>
    jsonRes({ error: { code: "SCOPE_REQUIRED", message: "scope" } }, 403) };
  await assert.rejects(runTool("chat.community_catalog", {}, scopeCtx),
    (e) => e.code === "community_forbidden");
  const secretCtx = { ...base, fetchImpl: async () =>
    jsonRes({ error: { code: "SECRET_DETECTED", message: "secret" } }) };
  await assert.rejects(runTool("chat.community_publish",
    { ...args, approved: true, approval_hash: pending.approval_hash }, secretCtx),
    (e) => e.code === "secret_detected");
});

test("catalog vide : note UX honnête (pas une panne, comment publier) + filtres", async () => {
  const mkCtx = (payload) => ({
    fetchImpl: async () => jsonRes(payload),
    chatBase: "https://chat.example.org", subject: "user-1",
    scopes: FULL, bridgeSecret: SECRET, now: () => Date.now(),
  });
  const empty = await runTool("chat.community_catalog", {}, mkCtx({ total: 0, addons: [] }));
  assert.equal(empty.total, 0);
  assert.equal(empty.empty, true);
  assert.match(empty.note, /Catalogue vide pour l'instant/);
  assert.match(empty.note, /pas une panne/);
  assert.match(empty.note, /chat\.community_publish en 2 temps/);
  assert.match(empty.note, /immédiate et publique, sans modération préalable/);
  const filtered = await runTool("chat.community_catalog", { query: "zzz" }, mkCtx({ total: 0, addons: [] }));
  assert.match(filtered.note, /Aucun résultat pour ces filtres/);
  // Lignes invalides filtrées comptées, valides après la limite conservées.
  const mixed = await runTool("chat.community_catalog", { limit: 1 },
    mkCtx({ total: 2, addons: [{ addon_id: "!!bad" }, addonRow()] }));
  assert.equal(mixed.returned, 1);
  assert.equal(mixed.filtered_invalid, 1);
  assert.equal(mixed.addons[0].addon_id, "addon-1");
});
