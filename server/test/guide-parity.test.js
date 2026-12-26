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
      walk(tool, schema.properties, key);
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
  assert.equal(explicites, TOOLS.length, `outputSchema détaillés: ${explicites}/${TOOLS.length}`);
  for (const t of TOOLS)
    assert.ok(Object.keys(t.outputSchema.properties ?? {}).length >= 1,
      `${t.name}: outputSchema sans champ nommé (générique interdit)`);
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

// --- Lot parité/guide 2026-12-20 soir (A3/A4) : défauts, exemples,
// pagination honnête, conformité retours locaux ↔ outputSchema. ---
test("défauts réels déclarés: chaque limit, model/effort, scroll, since_seq", () => {
  for (const t of TOOLS) {
    const limit = t.inputSchema?.properties?.limit;
    if (limit) assert.ok(Number.isInteger(limit.default),
      `${t.name}.limit: défaut serveur non déclaré`);
  }
  const def = (tool, prop) => toolByName(tool).inputSchema.properties[prop].default;
  assert.equal(def("releases.list", "limit"), 10);
  assert.equal(def("wiki.search", "limit"), 20);
  assert.equal(def("chat.conversations_list", "limit"), 20);
  assert.equal(def("chat.conversations_list", "archived"), false);
  assert.equal(def("search.live_events", "limit"), 100);
  assert.equal(def("search.live_events", "since_seq"), 0);
  assert.equal(def("search.history_search", "limit"), 50);
  assert.equal(def("search.page_scroll", "direction"), "down");
  assert.equal(def("search.page_scroll", "amount"), 600);
  assert.equal(def("chat.message_send", "model"), "zenith-4.2");
  assert.equal(def("chat.message_send", "effort"), "Normal");
  assert.equal(def("wiki.article_publish", "space"), "wiki");
  assert.equal(def("wiki.article_publish", "lang"), "fr");
  // Aucune pagination inventée : pas d'offset/cursor/page non honoré.
  // Exception honorée par son handler : hub.skills_list offset (catalogue).
  for (const t of TOOLS)
    for (const prop of ["offset", "cursor", "page", "per_page"]) {
      if (t.name === "hub.skills_list" && prop === "offset") continue;
      // Exception honorée par l'appareil YourCut : timeline_get offset
      // (curseur principal lots libres, next_offset jusqu'à épuisement).
      if (t.name === "yourcut.timeline_get" && prop === "offset") continue;
      assert.ok(!(prop in (t.inputSchema?.properties ?? {})),
        `${t.name}.${prop}: pagination déclarée mais non honorée par le handler`);
    }
});

test("exemples de propriétés piégeuses présents et au format réel", () => {
  let total = 0;
  for (const t of TOOLS)
    for (const [prop, schema] of Object.entries(t.inputSchema?.properties ?? {})) {
      if (!schema.examples) continue;
      total++;
      for (const ex of schema.examples) {
        if (schema.pattern) assert.ok(new RegExp(schema.pattern).test(ex), `${t.name}.${prop}: exemple hors pattern`);
        if (schema.enum) assert.ok(schema.enum.includes(ex), `${t.name}.${prop}: exemple hors enum`);
        if (schema.minLength) assert.ok(ex.length >= schema.minLength, `${t.name}.${prop}: exemple trop court`);
        if (schema.maxLength) assert.ok(ex.length <= schema.maxLength, `${t.name}.${prop}: exemple trop long`);
      }
    }
  assert.ok(total >= 40, `exemples de propriétés: ${total}`);
  for (const [tool, prop] of [["chat.message_send", "approval_hash"],
    ["wiki.comment_post", "article_id"], ["search.tab_read", "tab_id"],
    ["search.device_revoke", "device_id"], ["releases.download_link", "asset"]])
    assert.ok(toolByName(tool).inputSchema.properties[prop].examples?.length,
      `${tool}.${prop}: exemple manquant`);
});

test("guide: placeholders, exceptions readOnly/scope-write, pairing approuvé, pagination", () => {
  assert.match(GUIDE.exemples_regle, /placeholders/);
  assert.match(GUIDE.exemples_regle, /jamais exécutables tels quels/);
  assert.ok(GUIDE_MARKDOWN.includes(GUIDE.exemples_regle));
  const texte = JSON.stringify(GUIDE.decouverte) + JSON.stringify(GUIDE.approbations);
  for (const n of ["chat.message_draft"])
    assert.ok(texte.includes(n), `exception readOnly non nommée: ${n}`);
  assert.match(GUIDE.erreurs.device_not_linked, /après approbation explicite/);
  assert.match(JSON.stringify(GUIDE.workflows.quantum_search), /après approbation explicite/);
  assert.match(JSON.stringify(GUIDE.decouverte), /aucun offset/);
  assert.match(JSON.stringify(GUIDE.decouverte), /since_seq/);
  assert.match(JSON.stringify(GUIDE.mise_a_jour), /CONNECTOR\.md/);
  // L'exception réelle restante est bien readOnly + scope write ;
  // favorites/draft_status sont repassés en scope read (audit 2026-12-23).
  for (const n of ["wiki.favorites_list", "wiki.draft_status"])
    assert.equal(toolByName(n).scope, "quantum:wiki:read", n);
  for (const n of ["chat.message_draft"]) {
    const t = toolByName(n);
    assert.equal(t.annotations.readOnlyHint, true, n);
    assert.match(t.scope, /:write$/, n);
  }
});

test("retours locaux conformes aux required de leur outputSchema", async () => {
  const ctx = { fetchImpl: async () => { throw new Error("offline"); }, skillsIndex: [],
    chatBase: "https://example.invalid", now: () => Date.now(), subject: "u1",
    scopes: ["quantum:full"] };
  const cas = [
    ["hub.skills_search", {}], ["chat.models", {}], ["chat.features", {}],
    ["wiki.spaces_list", {}],
    ["wiki.draft_propose", { title: "Titre test", body: "Corps de test assez long." }],
    ["ecosystem.services", {}], ["ecosystem.guide", {}], ["ecosystem.parity", {}],
    ["ecosystem.whoami", {}],
    ["search.status", {}], ["search.capabilities", {}],
    ["search.device_status", {}], ["search.pairing_start", {}],
    ["search.live_events", {}], ["search.tabs_list", {}],
    ["search.command_status", { command_id: "cmd-test" }],
  ];
  for (const [name, args] of cas) {
    const data = await runTool(name, args, ctx);
    const schema = toolByName(name).outputSchema;
    for (const r of schema.required ?? [])
      assert.ok(r in data, `${name}: champ requis absent du retour réel: ${r}`);
    for (const [k, v] of Object.entries(data)) {
      const prop = schema.properties?.[k];
      if (!prop?.type || v === null) continue;
      const types = Array.isArray(prop.type) ? prop.type : [prop.type];
      const reel = Array.isArray(v) ? "array" : typeof v;
      assert.ok(types.includes(reel) || (reel === "number" && types.includes("integer")),
        `${name}.${k}: type réel ${reel} hors schéma ${types}`);
    }
  }
});

test("guide v1.54.0: sessions Wiki par utilisateur + long-poll Search + Wiki structuré/quiz + whoami + YourCut phase B", () => {
  assert.equal(GUIDE_VERSION, "1.54.0");
  const textePerUser = JSON.stringify(GUIDE) + JSON.stringify(PARITY);
  assert.match(textePerUser, /Continuer avec Quantum/);
  assert.match(textePerUser, /jamais un compte opérateur partagé|aucun repli sur le compte opérateur/);
  assert.match(textePerUser, /wiki\.link_start = opérateur serveur/);
  assert.ok(GUIDE.commandes.quantum_search.includes("search.page_snapshot"));
  assert.ok(GUIDE.exemples.some((e) => e.outil === "search.page_snapshot" && e.arguments.tab_id));
  assert.match(JSON.stringify(GUIDE.workflows.quantum_search), /search\.page_snapshot/);
  assert.match(PARITY.etat_reel, /search\.page_snapshot/);
  assert.match(PARITY.etat_reel, /live-view lecture seule branchés/);
  for (const n of ["search.pairing_status","search.live_view_token","wiki.space_documents_list","wiki.space_documents_read","wiki.space_documents_write","wiki.space_documents_delete"]) assert.ok(GUIDE.exemples.some((e) => e.outil === n), `exemple ${n}`);
  for (const n of ["wiki.article_read","wiki.categories_list","wiki.comments_list","wiki.favorites_list","wiki.quiz_get","wiki.quiz_submit","wiki.article_history","wiki.media_list","wiki.profile_read"]) {
    assert.ok(GUIDE.commandes.wiki_ai.includes(n), n);
    assert.ok(GUIDE.exemples.some((e) => e.outil === n), `exemple ${n}`);
  }
  assert.ok(!PARITY.projets[1].parite_cible.some((c) => /lister ses favoris/.test(c)), "favoris encore en cible");
  assert.ok(GUIDE.commandes.ecosysteme.includes("ecosystem.whoami"));
  assert.ok(GUIDE.exemples.some((e) => e.outil === "ecosystem.whoami"));
  const texteGuide = JSON.stringify(GUIDE) + JSON.stringify(PARITY);
  for (const s of ["account.whoami", "models.list", "quantum_chat_bridge", "sort=relevance",
    "human_validated=false", "direct_publication_no_prior_human_review", "mcp_token_only"])
    assert.ok(texteGuide.includes(s), `guide: ${s} absent`);
  const texte = JSON.stringify(GUIDE) + JSON.stringify(PARITY) + GUIDE_MARKDOWN;
  for (const n of ["chat.image_status", "chat.video_status"]) {
    assert.ok(GUIDE.commandes.quantum_ai.includes(n), n);
    assert.ok(PARITY.projets[0].disponible_mcp.includes(n), n);
    assert.ok(GUIDE.exemples.some((e) => e.outil === n && e.arguments.job_id), `exemple ${n}`);
  }
  assert.match(JSON.stringify(GUIDE.workflows.quantum_ai), /chat\.video_status/);
  assert.match(JSON.stringify(GUIDE.workflows.quantum_ai), /Ne relance jamais la génération/);
  assert.ok(!/aucun outil de statut\/polling/i.test(texte), "état périmé: aucun polling");
  assert.ok(!/aucun polling MCP/i.test(texte), "état périmé: aucun polling MCP");
  assert.ok(!PARITY.projets[0].parite_cible.some((c) => /statut\/polling d'un job/.test(c)),
    "polling encore en parité cible alors qu'il est disponible");
  // Ajouts communautaires v1.20.0 : 18 outils, Chat/Wiki/Search branchés
  // (Search hébergé dans le MCP), YourCut absent.
  for (const proj of ["chat", "wiki", "search"])
    for (const action of ["catalog", "read", "publish", "install", "remove", "withdraw"]) {
      const name = `${proj}.community_${action}`;
      assert.ok(GUIDE.exemples.some((e) => e.outil === name), `exemple ${name}`);
    }
  assert.match(PARITY.etat_reel, /community_backend_not_deployed/);
  assert.match(PARITY.etat_reel, /backends des 3 projets BRANCHÉS/);
  assert.match(PARITY.etat_reel, /Quantum Search \(backend hébergé dans ce serveur MCP/);
  assert.match(PARITY.etat_reel, /Wiki-AI \(RPC Supabase community_\*/);
  assert.ok(GUIDE.erreurs.community_withdrawn);
  assert.match(JSON.stringify(GUIDE.workflows.ajouts_communautaires), /approval_pending/);
  assert.ok(GUIDE.erreurs.community_backend_not_deployed);
  assert.equal(nomsReels.filter((n) => n.startsWith("yourcut.")).length, 124, "124 yourcut.* au registre (7 méta + 117 branchés)");
  for (const present of ["yourcut.voice_generate", "yourcut.render_create", "yourcut.export_interchange", "yourcut.audio_session_update"])
    assert.ok(nomsReels.includes(present), `${present} branché, doit être présent`);
  assert.deepEqual(nomsReels.filter((n) => n.startsWith("yourcut.community_")).sort(), ["yourcut.community_item_get", "yourcut.community_item_list"], "communauté locale YourCut lecture seule");
  assert.match(PARITY.etat_reel, /QUANTUM_YOURCUT_ACCOUNT/);
  assert.ok(GUIDE.commandes.yourcut.includes("yourcut.project_list"));
});
