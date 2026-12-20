import { test } from "node:test";
import assert from "node:assert/strict";
import { TOOLS, SCOPES, runTool, validateToolArguments, toolByName, hasScope } from "../src/tools.js";

const ctx = {
  fetchImpl: async (url) => ({ ok: true, status: 200, text: async () => "<html><head><title>EduKids</title></head></html>", json: async () => ({}) }),
  skillsIndex: [], chatBase: "https://quantum-chat-8wlu.onrender.com", now: () => Date.now(), subject: "test", scopes: ["quantum:full"],
};

test("catalogue écosystème: 12 scopes, outils search/ecosystem/chat compte présents", () => {
  assert.equal(SCOPES.length, 12);
  assert.ok(TOOLS.length >= 35, `outils: ${TOOLS.length}`);
  for (const n of ["chat.features","wiki.spaces_list","wiki.space_read","wiki.draft_propose","search.status","search.capabilities","ecosystem.services","ecosystem.status"])
    assert.ok(toolByName(n), n);
  assert.ok(hasScope(["quantum:search:write"], "quantum:search:read"));
  assert.ok(hasScope(["quantum:full"], "quantum:ecosystem:read"));
  assert.ok(!hasScope(["quantum:wiki:read"], "quantum:wiki:write"));
});

test("wiki.spaces_list: 15 spaces dont EduKids et Wiki", async () => {
  const r = await runTool("wiki.spaces_list", {}, ctx);
  assert.equal(r.total, 15);
  assert.ok(r.spaces.some((s) => s.id === "edukids" && s.url.endsWith("/edukids")));
  assert.ok(r.spaces.some((s) => s.id === "wiki"));
});

test("wiki.space_read edukids + enum refusé", async () => {
  const r = await runTool("wiki.space_read", { space: "edukids" }, ctx);
  assert.equal(r.reachable, true);
  assert.equal(r.page_title, "EduKids");
  assert.match(validateToolArguments(toolByName("wiki.space_read"), { space: "nope" }), /must be one of/);
});

test("wiki.draft_propose: brouillon non publié, secret refusé, minLength", async () => {
  const r = await runTool("wiki.draft_propose", { title: "Test article", body: "Contenu de test assez long.", space: "edukids" }, ctx);
  assert.equal(r.published, false);
  assert.match(r.submit_url, /github\.com\/deathminecraftyt-a11y\/wiki-ai\/issues\/new/);
  await assert.rejects(() => runTool("wiki.draft_propose", { title: "x".repeat(5), body: "sk-1234567890abcdefghij" }, ctx), /secret/);
  assert.match(validateToolArguments(toolByName("wiki.draft_propose"), { title: "ab", body: "0123456789" }), /at least 3/);
});

test("search + ecosystem + chat.features", async () => {
  assert.equal((await runTool("search.status", {}, ctx)).device_linked, false);
  assert.ok((await runTool("search.capabilities", {}, ctx)).hard_blocks.length >= 3);
  assert.ok((await runTool("ecosystem.services", {}, ctx)).services.some((s) => s.id === "quantum-search"));
  const st = await runTool("ecosystem.status", {}, ctx);
  assert.ok(st.services.length >= 5 && st.services.every((s) => s.ok));
  assert.ok((await runTool("chat.features", {}, ctx)).models.length === 5);
});

test("guide obligatoire IA + parité + brouillon durci", async () => {
  const { ecosystemGuide, ecosystemParity, GUIDE_MARKDOWN } = await import("../src/guide.js");
  const g = ecosystemGuide();
  assert.equal(g.obligatoire, true);
  assert.ok(g.demarrage[0].includes("ecosystem.guide"));
  assert.ok(GUIDE_MARKDOWN.includes("OBLIGATOIRE") || GUIDE_MARKDOWN.includes("obligatoire"));
  const par = ecosystemParity();
  assert.deepEqual(par.projets.map(p=>p.id), ["quantum-ai","wiki-ai","quantum-search","hub-releases","ecosysteme"]);
  assert.ok(par.projets[1].spaces.includes("edukids"));
  const { wikiDraftPropose } = await import("../src/ecosystem.js");
  assert.throws(() => wikiDraftPropose({title:"Test titre", body:"corps assez long pour test", space:"admin"}), /interdite/);
  assert.throws(() => wikiDraftPropose({title:"Test titre", body:"github_pat_1234567890abcdefghij corps", space:"wiki"}), /secret/);
  const d = wikiDraftPropose({title:"Test titre", body:"corps secret du brouillon à ne pas mettre en URL", space:"edukids"});
  assert.equal(d.published, false); assert.equal(d.sent, false);
  assert.ok(!d.submit_url.includes("corps"));
});
