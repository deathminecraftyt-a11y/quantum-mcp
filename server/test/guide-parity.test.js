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
