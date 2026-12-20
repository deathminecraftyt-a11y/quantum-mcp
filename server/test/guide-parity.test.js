// Anti-dérive guide/parité ↔ outils réels : tout nouvel outil MCP doit
// être documenté dans le guide servi (commandes + parité) et dans
// docs/guide-ia-obligatoire/ dans le même lot, et le guide ne doit
// jamais citer un outil inexistant (pas de promesse non implémentée).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { TOOLS } from "../src/tools.js";
import { GUIDE, PARITY, GUIDE_MARKDOWN, GUIDE_VERSION } from "../src/guide.js";

const nomsReels = TOOLS.map((t) => t.name).sort();
const commandesGuide = Object.values(GUIDE.commandes).flat().sort();
const disponibleParite = PARITY.projets.flatMap((p) => p.disponible_mcp).sort();

test("guide: commandes = exactement les outils réels", () => {
  assert.deepEqual(commandesGuide, nomsReels);
});

test("parité: disponible_mcp = exactement les outils réels (rien de promis en trop)", () => {
  assert.deepEqual(disponibleParite, nomsReels);
  assert.match(PARITY.etat_reel, /pas encore disponible|PAS encore/);
});

test("guide: exemples et workflows ne citent que des outils réels", () => {
  for (const e of GUIDE.exemples) assert.ok(nomsReels.includes(e.outil), e.outil);
  const texte = JSON.stringify(GUIDE.workflows);
  for (const m of texte.matchAll(/\b(?:ecosystem|chat|wiki|search|hub|releases)\.[a-z_]+\b/g))
    assert.ok(nomsReels.includes(m[0]), `workflow cite un outil inexistant: ${m[0]}`);
});

test("guide: chaque outil d'écriture réel est nommé dans approbations", () => {
  const ecriture = TOOLS.filter((t) => t.annotations?.readOnlyHint === false).map((t) => t.name);
  assert.ok(ecriture.length >= 1);
  for (const n of ecriture)
    assert.ok(GUIDE.approbations.some((a) => a.includes(n)), `écriture non couverte par approbations: ${n}`);
  assert.ok(GUIDE.interdits_absolus.length >= 4);
  assert.ok(GUIDE.mise_a_jour.some((a) => a.includes("tools/list")));
});

test("docs/guide-ia-obligatoire: chaque outil réel y est documenté", () => {
  const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "docs", "guide-ia-obligatoire");
  const texte = readdirSync(dir).filter((f) => f.endsWith(".md"))
    .map((f) => readFileSync(join(dir, f), "utf8")).join("\n");
  for (const n of nomsReels) assert.ok(texte.includes(n), `outil absent des docs: ${n}`);
  assert.ok(texte.includes(GUIDE_VERSION), "version du guide absente des docs");
});

test("markdown servi: complet (workflows, exemples, erreurs, interdits)", () => {
  for (const s of ["Workflows", "Exemples", "Approbations", "Interdits absolus", "Erreurs", "insufficient_scope", "Mise à jour", GUIDE_VERSION])
    assert.ok(GUIDE_MARKDOWN.includes(s), s);
});

// --- Anti-dérive renforcée (lot parité/guide 2026-12-20 soir) ---
import { validateToolArguments, toolByName, runTool } from "../src/tools.js";
import { ECOSYSTEM_SERVICES, searchCapabilities } from "../src/ecosystem.js";

test("guide: un exemple par outil réel, arguments valides contre l'inputSchema", () => {
  assert.deepEqual(GUIDE.exemples.map((e) => e.outil).sort(), nomsReels,
    "chaque outil doit avoir exactement un exemple dans le guide");
  for (const e of GUIDE.exemples) {
    const err = validateToolArguments(toolByName(e.outil), e.arguments);
    assert.equal(err, null, `exemple invalide ${e.outil}: ${err} (placeholders au format réel requis)`);
  }
});

test("tools/list: chaque propriété d'entrée et de sortie explicite est décrite", () => {
  const walk = (tool, props, prefix = "") => {
    for (const [name, schema] of Object.entries(props ?? {})) {
      const key = prefix ? `${prefix}.${name}` : name;
      assert.ok(typeof schema.description === "string" && schema.description.length >= 8,
        `${tool}.${key}: description manquante (ajouter à PROPERTY_DESCRIPTIONS)`);
      assert.ok(!/^Field [a-z_]+\.$/.test(schema.description),
        `${tool}.${key}: description générique interdite (ajouter à PROPERTY_DESCRIPTIONS)`);
      walk(tool, schema.items?.properties, key);
    }
  };
  for (const t of TOOLS) {
    assert.ok(t.description.length >= 20, `${t.name}: description outil trop courte`);
    walk(t.name, t.inputSchema?.properties);
    walk(t.name, t.outputSchema?.properties);
  }
});

test("outputSchema explicites bien formés (requis ⊆ propriétés, objet)", () => {
  let explicites = 0;
  for (const t of TOOLS) {
    if (!t.outputSchema) continue; // repli générique {type:object} dans app.js tools/list
    explicites++;
    assert.equal(t.outputSchema.type, "object", t.name);
    for (const r of t.outputSchema.required ?? [])
      assert.ok(r in (t.outputSchema.properties ?? {}), `${t.name}: requis sans propriété: ${r}`);
  }
  assert.ok(explicites >= 16, `outputSchema détaillés: ${explicites}`);
  assert.match(JSON.stringify(GUIDE.decouverte), /outputSchema/);
});

test("ecosystem.services + search.capabilities: catalogue = outils réels", () => {
  const catalogue = ECOSYSTEM_SERVICES.flatMap((s) => s.mcp).sort();
  assert.deepEqual(catalogue, nomsReels,
    "ecosystem.services doit lister exactement les outils réels (aucun oubli Search)");
  const cap = searchCapabilities();
  assert.deepEqual([...cap.tools_read, ...cap.tools_write].sort(),
    nomsReels.filter((n) => n.startsWith("search.")),
    "search.capabilities tools_read+tools_write = outils search.* réels");
  for (const planned of cap.planned)
    assert.ok(!nomsReels.includes(planned), `planifié déjà réel, retirer de planned: ${planned}`);
});

test("search.capabilities: device_linked reflète l'appareil réel, pas un false figé", async () => {
  const ctx = { fetchImpl: async () => { throw new Error("offline"); }, skillsIndex: [],
    chatBase: "https://example.invalid", now: () => Date.now(), subject: "u1", scopes: ["quantum:full"],
    searchDevice: { deviceStatus: async () => ({ device_linked: true, devices: [{ device_id: "d1" }], session: null }) } };
  assert.equal((await runTool("search.capabilities", {}, ctx)).device_linked, true);
});

test("guide/docs: aucun état périmé (Search lecture seulement, appairage futur)", () => {
  const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const docsDir = join(dir, "docs", "guide-ia-obligatoire");
  const texte = readdirSync(docsDir).filter((f) => f.endsWith(".md"))
    .map((f) => readFileSync(join(docsDir, f), "utf8")).join("\n")
    + JSON.stringify(GUIDE) + JSON.stringify(PARITY);
  for (const perime of [/lecture seulement/i, /appairage futur/i, /aucun pilotage possible pour l'instant/i])
    assert.ok(!perime.test(texte), `état périmé dans guide/docs: ${perime}`);
  // Version du guide synchronisée README du dossier + SKILL.md.
  for (const f of ["README.md", "SKILL.md"])
    assert.ok(readFileSync(join(docsDir, f), "utf8").includes(GUIDE_VERSION),
      `${f}: version du guide ${GUIDE_VERSION} absente`);
  // README racine: nombre d'outils annoncé = réel.
  const readme = readFileSync(join(dir, "README.md"), "utf8");
  assert.ok(readme.includes(`${TOOLS.length} outils`),
    `README racine: annoncer ${TOOLS.length} outils`);
});
