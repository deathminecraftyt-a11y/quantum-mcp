import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { runTool, loadSkillsIndex, loadSkillsContent, toolByName, validateToolArguments } from "../src/tools.js";

const index = loadSkillsIndex();
const ctx = { skillsIndex: index };

test("hub.skills_list: catalogue 731, domaines, pagination, filtre", async () => {
  const all = await runTool("hub.skills_list", { limit: 5, offset: 0 }, ctx);
  assert.equal(all.total, 731);
  assert.equal(all.index_size, 731);
  assert.equal(all.returned, 5);
  assert.equal(all.domains.reduce((a, d) => a + d.count, 0), 731);
  const design = await runTool("hub.skills_list", { domain: "design", limit: 200 }, ctx);
  assert.ok(design.total > 0 && design.skills.every((s) => s.domain === "design"));
  const page2 = await runTool("hub.skills_list", { limit: 5, offset: 5 }, ctx);
  assert.notEqual(page2.skills[0].name, all.skills[0].name);
});

test("hub.skills_read: contenu complet, sha256, avertissement, restreints", async () => {
  const r = await runTool("hub.skills_read", { name: "design-premium" }, ctx);
  assert.match(r.content, /design-premium/);
  assert.equal(r.sha256, createHash("sha256").update(r.content, "utf8").digest("hex"));
  assert.equal(r.untrusted_content, true);
  assert.match(r.warning, /non fiable/i);
  assert.equal(r.requires_nlox_agreement_to_run, false);
  const byPath = await runTool("hub.skills_read", { name: r.path }, ctx);
  assert.equal(byPath.sha256, r.sha256);
  for (const restricted of ["real-sfx", "last30days"]) {
    const x = await runTool("hub.skills_read", { name: restricted }, ctx);
    assert.equal(x.requires_nlox_agreement_to_run, true, restricted);
    assert.match(x.warning, /Nlox/);
  }
});

test("hub.skills_read/install: skill_not_found avec suggestions", async () => {
  await assert.rejects(runTool("hub.skills_read", { name: "design" }, ctx),
    (e) => e.code === "skill_not_found" && /design-premium/.test(e.message));
  await assert.rejects(runTool("hub.skills_install", { name: "zzz-absent", approved: true }, ctx),
    (e) => e.code === "skill_not_found");
});

test("hub.skills_install: approved=false refusé, paquet honnête si approuvé", async () => {
  await assert.rejects(runTool("hub.skills_install", { name: "design-premium", approved: false }, ctx),
    (e) => e.code === "approval_required");
  const read = await runTool("hub.skills_read", { name: "design-premium" }, ctx);
  const pkg = await runTool("hub.skills_install", { name: "design-premium", approved: true }, ctx);
  assert.equal(pkg.files.length, 1);
  assert.equal(pkg.files[0].path, "design-premium/SKILL.md");
  assert.equal(pkg.files[0].content, read.content);
  assert.equal(pkg.sha256, read.sha256);
  assert.equal(pkg.scripts_included, false);
  assert.equal(pkg.executed, false);
  assert.equal(pkg.written_by_mcp, false);
  assert.match(pkg.install_instructions.claude_code, /~\/\.claude\/skills\/design-premium\/SKILL\.md/);
  assert.equal(toolByName("hub.skills_install").annotations.readOnlyHint, false);
  assert.equal(toolByName("hub.skills_install").scope, "quantum:hub:write"); // audit 2026-12-23 : écriture chez le client
});

test("bundle contenus: 731/731 alignés sur l'index, noms uniques", () => {
  const contents = loadSkillsContent();
  assert.equal(Object.keys(contents).length, 731);
  for (const s of index) assert.equal(typeof contents[s.path], "string", s.path);
  assert.equal(new Set(index.map((s) => s.name)).size, 731);
});

test("validation arguments des nouveaux outils", () => {
  assert.ok(validateToolArguments(toolByName("hub.skills_list"), { limit: 0 }));
  assert.ok(validateToolArguments(toolByName("hub.skills_list"), { offset: -1 }));
  assert.ok(validateToolArguments(toolByName("hub.skills_read"), {}));
  assert.ok(validateToolArguments(toolByName("hub.skills_install"), { name: "x" }));
  assert.equal(validateToolArguments(toolByName("hub.skills_install"), { name: "x", approved: true }), null);
});

test("nouveaux skills 2026-12-27: cherchables et lisibles (731)", async () => {
  for (const name of ["web-quality-audit", "source-driven-development", "code-simplification",
    "api-and-interface-design", "motion-design-video", "yourcut-video-creation",
    "quantum-mcp-feature-registry", "software-mission-verification"]) {
    const r = await runTool("hub.skills_read", { name }, ctx);
    assert.equal(r.name, name);
    assert.ok(r.content.length > 100, name);
  }
});
