// Quantum Control : outils control.*, vie privée par compte, page
// glace Blanc neige par défaut, thèmes et persistance du choix.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createControlService, CONTROL_PROJECTS, CONTROL_AGENTS } from "../src/control.js";
import { renderControlPage, CONTROL_THEMES, CONTROL_DEFAULT_THEME } from "../src/control-page.js";
import { MemoryStore } from "../src/store.js";
import { TOOLS, toolByName, validateToolArguments, runTool, hasScope } from "../src/tools.js";
import { createLocalMcp, LOCAL_DEFAULT_SCOPES } from "../src/local-mcp.js";
import { createApp } from "../src/app.js";

const fakeFetch = async (url) => {
  if (String(url).includes("api.github.com")) {
    return { ok: true, status: 200, json: async () => [
      { name: "YourCut-ai", full_name: "deathminecraftyt-a11y/YourCut-ai",
        html_url: "https://github.com/deathminecraftyt-a11y/YourCut-ai",
        description: "YourCut", language: "Rust", pushed_at: "2026-12-28T18:49:00Z",
        stargazers_count: 0, open_issues_count: 2, homepage: "", fork: false, archived: false },
    ], body: { cancel: async () => {} } };
  }
  return { ok: true, status: 200, json: async () => ({}), body: { cancel: async () => {} } };
};
const svc = () => createControlService({ store: new MemoryStore(), fetchImpl: fakeFetch });

test("control: catalogue 10 projets, 4 agents, 7 outils scopés", () => {
  assert.equal(CONTROL_PROJECTS.length, 10);
  assert.deepEqual(CONTROL_AGENTS.map((a) => a.id),
    ["omni", "solarus", "rex-dividestrus", "claude-code"]);
  const defs = TOOLS.filter((t) => t.name.startsWith("control."));
  assert.equal(defs.length, 7);
  for (const t of defs) {
    assert.ok(["quantum:control:read", "quantum:control:write"].includes(t.scope), t.name);
    assert.ok(t.outputSchema?.properties && Object.keys(t.outputSchema.properties).length >= 1, t.name);
  }
  assert.ok(hasScope(["quantum:control:write"], "quantum:control:read"));
  assert.ok(!hasScope(["quantum:control:read"], "quantum:control:write"));
  assert.ok(LOCAL_DEFAULT_SCOPES.includes("quantum:control:read"));
  assert.ok(LOCAL_DEFAULT_SCOPES.includes("quantum:control:write"));
});

test("control: overview sourcé, GitHub relu, non branché honnête", async () => {
  const o = await svc().overview("compte-a");
  assert.equal(o.compteurs.projets, 10);
  assert.equal(o.compteurs.repos_publics_github, 1); // fake fetch : 1 repo
  assert.equal(o.vue_royalis.length, 4);
  assert.ok(o.vue_royalis.every((a) => a.etat === "aucun_rapport"));
  const yourcut = o.projets.find((p) => p.id === "yourcut");
  assert.equal(yourcut.repos[0].github.open_issues_and_prs, 2);
  assert.match(yourcut.repos[0].github_source, /API publique GitHub/);
  assert.equal(yourcut.sites[0].health.ok, true);
  assert.ok(o.donnees.non_branche.some((x) => x.includes("Vercel")));
  const offline = await svc().overview("compte-a", { live: false });
  assert.equal(offline.compteurs.repos_publics_github, null);
  assert.match(offline.note, /live=false/);
});

test("control: progress_report + review_add privés par compte", async () => {
  const s = svc();
  const r = await s.progressReport("compte-a", {
    agent_id: "omni", project_id: "quantum-mcp", status: "attend_test",
    percent: 90, summary: "Phase 1 codée, attend le test tablette.",
    proof: "tests verts, commit à pousser",
  });
  assert.equal(r.recorded, true);
  const agents = await s.agentsList("compte-a");
  assert.equal(agents.agents[0].etat, "attend_test");
  assert.equal(agents.agents[0].rapport.percent, 90);
  // Autre compte : rien ne fuit.
  const other = await s.agentsList("compte-b");
  assert.ok(other.agents.every((a) => a.etat === "aucun_rapport"));
  const rev = await s.reviewAdd("compte-a", {
    project_id: "quantum-mcp", kind: "decision",
    title: "Trancher l'URL officielle quantum-mcp", agent_id: "omni",
  });
  assert.equal(rev.recorded, true);
  const list = await s.reviewsList("compte-a", { status: "ouvert" });
  assert.equal(list.total, 1);
  assert.ok(list.github_issues_pr.some((g) => g.repo.endsWith("YourCut-ai")
    && g.open_issues_and_prs === 2));
  assert.equal((await s.reviewsList("compte-b", {})).total, 0);
});

test("control: paramètres refusés (schéma + handler)", async () => {
  const tool = toolByName("control.progress_report");
  assert.match(validateToolArguments(tool, {
    agent_id: "omni", project_id: "quantum-mcp", status: "en_cours",
    percent: 101, summary: "x",
  }), /percent/);
  assert.match(validateToolArguments(tool, {
    agent_id: "inconnu", project_id: "quantum-mcp", status: "en_cours", summary: "x",
  }), /agent_id/);
  assert.match(validateToolArguments(toolByName("control.project_get"),
    { project_id: "nope" }), /project_id/);
  const s = svc();
  await assert.rejects(() => s.progressReport("a", {
    agent_id: "omni", project_id: "quantum-mcp", status: "en_cours",
    percent: -1, summary: "x",
  }), (e) => e.code === "invalid_percent");
  await assert.rejects(() => s.reviewAdd("a", {
    project_id: "quantum-mcp", kind: "decision", title: "x",
    url: "http://example.org/pas-https",
  }), (e) => e.code === "invalid_url");
  await assert.rejects(() => s.projectGet("a", "nope"),
    (e) => e.code === "unknown_project");
  // Sans service branché : refus typé, rien enregistré.
  await assert.rejects(() => runTool("control.overview", {}, { subject: "a" }),
    (e) => e.code === "control_unavailable");
});

test("control: appels MCP réels en local stdio (Claude Code)", async () => {
  const local = createLocalMcp({
    dataDir: mkdtempSync(join(tmpdir(), "quantum-control-local-")),
    env: {}, fetchImpl: fakeFetch,
  });
  const call = (id, name, args) => local.handleMessage({
    jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args },
  });
  const list = await local.handleMessage({ jsonrpc: "2.0", id: 0, method: "tools/list" });
  const names = list.result.tools.map((t) => t.name).filter((n) => n.startsWith("control."));
  assert.equal(names.length, 7);
  const report = await call(1, "control.progress_report", {
    agent_id: "claude-code", project_id: "yourcut", status: "en_cours",
    percent: 10, summary: "Test local Quantum Control.",
  });
  assert.equal(report.result.isError, false);
  const agents = await call(2, "control.agents_list", {});
  assert.equal(agents.result.structuredContent.agents
    .find((a) => a.id === "claude-code").etat, "en_cours");
  const overview = await call(3, "control.overview", { live: false });
  assert.equal(overview.result.structuredContent.compteurs.projets, 10);
});

test("control page: Blanc neige par défaut, thèmes, fond, aucun violet", async () => {
  assert.equal(CONTROL_DEFAULT_THEME, "blanc-neige");
  assert.equal(CONTROL_THEMES[0].name, "Blanc neige");
  assert.ok(CONTROL_THEMES.some((t) => t.id === "bleu-royal"));
  const data = await svc().publicOverview();
  const html = renderControlPage(data, { nonce: "test-nonce" });
  assert.match(html, /data-theme="blanc-neige"/);
  assert.match(html, /Blanc neige/);
  assert.match(html, /Paramètres — Apparence/);
  assert.match(html, /quantum-control-appearance-v1/); // persistance du choix
  assert.match(html, /localStorage/);
  assert.match(html, /indexedDB/); // fond photo/vidéo local
  assert.match(html, /accept="image\/\*,video\/\*"/);
  assert.match(html, /100 Mo/);
  assert.match(html, /prefers-reduced-motion/);
  assert.match(html, /backdrop-filter:blur/);
  for (const t of CONTROL_THEMES) assert.ok(html.includes(`data-set-theme="${t.id}"`), t.id);
  // Aucun violet / néon rose dans la page.
  assert.doesNotMatch(html, /violet|purple|#8b5cf6|#a855f7|#ec4899|fuchsia/i);
  // Vue publique : aucun rapport privé, mais les 4 écrans présents.
  for (const id of ["royalis", "projets", "revues", "donnees", "parametres"])
    assert.ok(html.includes(`id="${id}"`), id);
});

test("control routes: /control public sans fuite, API privée Bearer", async () => {
  const app = createApp({
    secret: "s".repeat(48), bridgeSecret: "b".repeat(48),
    store: new MemoryStore(), fetchImpl: fakeFetch,
    env: { QUANTUM_YOURCUT_ACCOUNT: "0" },
  });
  const page = await app.handle({
    method: "GET", url: "https://quantum-mcp.example/control",
    headers: { host: "quantum-mcp.example", accept: "text/html" },
  });
  assert.equal(page.status, 200);
  assert.match(page.body, /Quantum Control/);
  assert.match(page.body, /Blanc neige/);
  assert.match(page.headers["content-security-policy"], /script-src 'nonce-/);
  const api = await app.handle({
    method: "GET", url: "https://quantum-mcp.example/control/api/overview",
    headers: { host: "quantum-mcp.example" },
  });
  assert.equal(api.status, 401);
});
