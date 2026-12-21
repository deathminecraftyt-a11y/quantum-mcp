import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadSkillsIndex, runTool } from "../src/tools.js";
import { buildSkillsIndex, skillEntry } from "../scripts/build-skills-index.mjs";

// Bug 2026-12-21 : hub.skills_search renvoyait title/path = null et
// tags = [] pour les 688 skills, car server/data/skills-index.json ne
// contenait que name+description (export unique, aucun générateur).

test("index livré : chaque skill a title, path et tags non vides", () => {
  const index = loadSkillsIndex();
  assert.ok(index.length > 0, "index serveur vide");
  for (const s of index) {
    assert.ok(typeof s.name === "string" && s.name, `name vide: ${JSON.stringify(s)}`);
    assert.ok(typeof s.title === "string" && s.title, `title vide: ${s.name}`);
    assert.match(s.path ?? "", /^skills\/[^/]+\/[^/]+\/SKILL\.md$/, `path invalide: ${s.name}`);
    assert.ok(Array.isArray(s.tags) && s.tags.length > 0 && s.tags.every(Boolean),
      `tags vides: ${s.name}`);
    // Le domaine du chemin est toujours le premier tag.
    assert.equal(s.tags[0], s.path.split("/")[1], `tag domaine incohérent: ${s.name}`);
  }
  assert.equal(new Set(index.map((s) => s.name)).size, index.length, "noms en double");
});

test("hub.skills_search sur l'index réel : résultats complets, aucun null", async () => {
  const index = loadSkillsIndex();
  const r = await runTool("hub.skills_search", { query: "test", limit: 50 },
    { skillsIndex: index });
  assert.equal(r.index_size, index.length);
  assert.ok(r.total > 0);
  for (const s of r.results) {
    assert.ok(s.title, `title null: ${s.name}`);
    assert.ok(s.path, `path null: ${s.name}`);
    assert.ok(s.tags.length > 0, `tags vides: ${s.name}`);
  }
  // Recherche par tag/domaine et par chemin, pas seulement par description.
  const byTag = await runTool("hub.skills_search", { query: "marketing", limit: 5 },
    { skillsIndex: index });
  assert.ok(byTag.total > 0 && byTag.results.every((s) => s.tags.includes("marketing")
    || /marketing/i.test(`${s.name} ${s.title} ${s.description}`)));
});

test("hub.skills_search : titre replié sur le nom si l'index est partiel", async () => {
  const r = await runTool("hub.skills_search", { query: "demo" },
    { skillsIndex: [{ name: "demo-skill", description: "demo" }] });
  assert.equal(r.results[0].title, "demo-skill");
  assert.equal(r.results[0].path, null); // jamais inventé
  assert.deepEqual(r.results[0].tags, []);
});

test("générateur : frontmatter, H1, domaine et tags réels", () => {
  const e = skillEntry(
    "---\nname: motion-advanced\ndescription: >\n  Advanced motion\n  patterns.\ntags: [motion, animation]\n---\n\n# Motion Advanced\n",
    { domain: "video", dir: "motion-advanced" });
  assert.deepEqual(e, {
    name: "motion-advanced",
    title: "Motion Advanced",
    description: "Advanced motion patterns.",
    path: "skills/video/motion-advanced/SKILL.md",
    tags: ["video", "motion", "animation"],
  });
});

test("générateur : skill sans frontmatter (titre H1, 1er paragraphe, domaine)", () => {
  const e = skillEntry("# Root-Cause Debugger\n\nIsoler la cause racine.\n",
    { domain: "codage", dir: "root-cause-debugger" });
  assert.equal(e.name, "root-cause-debugger");
  assert.equal(e.title, "Root-Cause Debugger");
  assert.equal(e.description, "Isoler la cause racine.");
  assert.deepEqual(e.tags, ["codage"]);
});

test("générateur : scan d'un hub fixture, tri et doublons refusés", () => {
  const hub = mkdtempSync(join(tmpdir(), "hub-fixture-"));
  const write = (domain, dir, text) => {
    mkdirSync(join(hub, "skills", domain, dir), { recursive: true });
    writeFileSync(join(hub, "skills", domain, dir, "SKILL.md"), text);
  };
  write("design", "zeta", "---\nname: zeta\ndescription: Z.\n---\n# Zeta\n");
  write("codage", "alpha", "# Alpha\n\nPremier.\n");
  mkdirSync(join(hub, "skills", "_licences"), { recursive: true });
  const index = buildSkillsIndex(hub);
  assert.deepEqual(index.map((s) => s.name), ["alpha", "zeta"]);
  assert.ok(index.every((s) => s.title && s.path && s.tags.length));
  write("video", "alpha-bis", "---\nname: alpha\ndescription: doublon\n---\n# Alpha 2\n");
  assert.throws(() => buildSkillsIndex(hub), /double/);
});
