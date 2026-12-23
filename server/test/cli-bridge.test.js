// CLI Quantum derrière le MCP : catalogue par projet, dispatch allowlist,
// re-contrôle scope, aucun shell. Méthode CLI-Anything réimplémentée en
// propre (aucun code tiers, aucune installation, aucun subprocess).
import { test } from "node:test";
import assert from "node:assert/strict";
import { TOOLS, runTool, hasScope, validateToolArguments } from "../src/tools.js";
import { cliCommandName, parseCliCommand, buildCliCatalog, resolveCliRun } from "../src/cli-bridge.js";

const FULL = ["quantum:full"];
const ctx = (scopes) => ({
  fetchImpl: async () => { throw new Error("offline test"); },
  skillsIndex: [], chatBase: "https://example.invalid", now: () => Date.now(),
  subject: "user-test", scopes,
});

test("cli: chaque outil MCP a une commande quantum <projet> <commande> unique", () => {
  const names = TOOLS.map((t) => cliCommandName(t.name));
  assert.ok(names.every(Boolean));
  assert.equal(new Set(names).size, TOOLS.length);
  for (const t of TOOLS) assert.equal(parseCliCommand(cliCommandName(t.name)), t.name);
});

test("cli.catalog: tous les projets Quantum présents, filtré par scopes", async () => {
  const full = await runTool("cli.catalog", {}, ctx(FULL));
  assert.equal(full.shell, false);
  // Compte honnête : cli.catalog/cli.run non dispatchables via cli.run.
  assert.equal(full.total, TOOLS.length - 2);
  assert.equal(full.total_dispatchable, full.total);
  assert.equal(full.excluded_non_dispatchable, 2);
  assert.ok(full.commands.every((c) => c.dispatchable === true && !c.tool.startsWith("cli.")));
  for (const p of ["chat", "wiki", "search", "hub", "releases", "ecosystem"])
    assert.ok(full.projects.some((x) => x.project === p && x.commands >= 1), p);
  const ecoOnly = await runTool("cli.catalog", {}, ctx(["quantum:ecosystem:read"]));
  assert.ok(ecoOnly.commands.every((c) => c.scope === "quantum:ecosystem:read"));
  assert.ok(!ecoOnly.commands.some((c) => c.tool === "wiki.article_publish"));
  const wiki = await runTool("cli.catalog", { project: "wiki" }, ctx(FULL));
  assert.ok(wiki.commands.length >= 20 && wiki.commands.every((c) => c.project === "wiki"));
});

test("cli.run: dispatch réel vers le handler MCP (lecture)", async () => {
  const out = await runTool("cli.run",
    { command: "quantum ecosystem services", arguments: {} }, ctx(FULL));
  assert.equal(out.tool, "ecosystem.services");
  assert.equal(out.shell, false);
  assert.ok(out.result && typeof out.result === "object");
  const models = await runTool("cli.run",
    { command: "quantum chat models", arguments: {} }, ctx(FULL));
  assert.equal(models.tool, "chat.models");
  assert.ok(Array.isArray(models.result.models) && models.result.models.length >= 5);
});

test("cli.run: scope cible re-contrôlé, pas de contournement", async () => {
  await assert.rejects(
    runTool("cli.run", { command: "quantum wiki search", arguments: { query: "Quantum" } },
      ctx(["quantum:ecosystem:read"])),
    (e) => e.code === "insufficient_scope");
  await assert.rejects(
    runTool("cli.run", { command: "quantum wiki article-publish", arguments: {} },
      ctx(["quantum:ecosystem:read", "quantum:wiki:read"])),
    (e) => e.code === "insufficient_scope");
});

test("cli.run: shell, récursion, inconnu et arguments invalides refusés", async () => {
  for (const bad of ["quantum wiki search; rm -rf /", "quantum wiki $(id)",
    "wiki search", "quantum wiki", "quantum inconnu search", "quantum wiki Search"])
    await assert.rejects(runTool("cli.run", { command: bad, arguments: {} }, ctx(FULL)),
      (e) => e.code === "cli_command_invalid", bad);
  await assert.rejects(
    runTool("cli.run", { command: "quantum cli run", arguments: {} }, ctx(FULL)),
    (e) => e.code === "cli_recursion_forbidden");
  await assert.rejects(
    runTool("cli.run", { command: "quantum wiki inexistant", arguments: {} }, ctx(FULL)),
    (e) => e.code === "cli_command_unknown");
  await assert.rejects(
    runTool("cli.run", { command: "quantum wiki search", arguments: { query: 42 } }, ctx(FULL)),
    (e) => e.code === "cli_arguments_invalid");
});

test("cli: resolveCliRun/buildCliCatalog purs (allowlist = registre TOOLS)", () => {
  const cat = buildCliCatalog(TOOLS, FULL, hasScope);
  assert.equal(cat.total, TOOLS.length - 2);
  assert.equal(cat.commands.length, cat.total);
  const { tool } = resolveCliRun("quantum search page-snapshot",
    { tab_id: "onglet-1" },
    { tools: TOOLS, grantedScopes: FULL, hasScope, validateToolArguments });
  assert.equal(tool.name, "search.page_snapshot");
});

test("cli: arguments non-objets refusés, espaces de bord refusés, catalogue robuste", () => {
  for (const badArgs of ["x", 42, ["a"], null])
    assert.throws(() => resolveCliRun("quantum chat models", badArgs,
      { tools: TOOLS, grantedScopes: FULL, hasScope, validateToolArguments }),
      (e) => e.code === "cli_arguments_invalid");
  assert.equal(parseCliCommand(" quantum chat models"), null);
  assert.equal(parseCliCommand("quantum chat models "), null);
  const weird = buildCliCatalog([
    { name: "inconnu.chose", scope: "quantum:full", inputSchema: { properties: {} } },
    { name: "wiki.search", scope: "quantum:wiki:read", inputSchema: { properties: {} } },
    { name: "wiki.search", scope: "quantum:wiki:read", inputSchema: { properties: {} } },
  ], FULL, hasScope);
  assert.equal(weird.total, 1);
  assert.equal(weird.skipped_invalid, 2);
});
