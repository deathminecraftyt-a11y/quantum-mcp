import { test } from "node:test";
import assert from "node:assert/strict";
import { TOOLS, SCOPES, runTool, validateToolArguments, toolByName, hasScope } from "../src/tools.js";

const ctx = {
  fetchImpl: async (url) => ({ ok: true, status: 200, text: async () => "<html><head><title>EduKids</title></head></html>", json: async () => ({}) }),
  skillsIndex: [], chatBase: "https://quantum-chat-8wlu.onrender.com", now: () => Date.now(), subject: "test", scopes: ["quantum:full"],
};

test("catalogue écosystème: 16 scopes (dont yourcut phase B + control), outils search/ecosystem/chat compte présents", () => {
  assert.equal(SCOPES.length, 16); // + quantum:control:read/write
  assert.ok(SCOPES.includes("quantum:yourcut:read") && SCOPES.includes("quantum:yourcut:write"));
  assert.ok(TOOLS.length >= 35, `outils: ${TOOLS.length}`);
  for (const n of ["chat.features","wiki.spaces_list","wiki.space_read","wiki.draft_propose","search.status","search.capabilities","ecosystem.services","ecosystem.status"])
    assert.ok(toolByName(n), n);
  assert.ok(hasScope(["quantum:search:write"], "quantum:search:read"));
  assert.ok(hasScope(["quantum:full"], "quantum:ecosystem:read"));
  assert.ok(!hasScope(["quantum:wiki:read"], "quantum:wiki:write"));
});

test("wiki.spaces_list: 16 spaces dont EduKids et Wiki", async () => {
  const r = await runTool("wiki.spaces_list", {}, ctx);
  assert.equal(r.total, 16);
  assert.ok(r.spaces.some((s) => s.id === "skills" && s.url.endsWith("/skills-catalogue")));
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
  // Bug injection perçue : le résultat d'outil ne contient aucun texte
  // impératif ; la directive vit dans initialize.instructions. Seul un
  // champ structuré guide_version signale la version du guide en vigueur.
  const { GUIDE_VERSION } = await import("../src/guide.js");
  assert.equal(st.guide_version, GUIDE_VERSION);
  assert.deepEqual(Object.keys(st).sort(), ["cache_age_ms", "cached", "checked_at", "guide_version", "services"]);
  assert.equal(typeof st.cached, "boolean"); assert.ok(st.cache_age_ms >= 0);
  assert.doesNotMatch(JSON.stringify(st), /OBLIGATOIRE|lis d'abord|avant tout autre outil/i);
  const statusSchema = toolByName("ecosystem.status").outputSchema;
  assert.equal(statusSchema.properties.guide_version.type, "string");
  assert.ok(statusSchema.required.includes("guide_version"));
  assert.ok((await runTool("chat.features", {}, ctx)).models.length === 5);
});

test("guide obligatoire IA + parité + brouillon durci", async () => {
  const { ecosystemGuide, ecosystemParity, GUIDE_MARKDOWN } = await import("../src/guide.js");
  const g = ecosystemGuide();
  assert.equal(g.obligatoire, true);
  assert.ok(g.demarrage[0].includes("ecosystem.guide"));
  assert.ok(GUIDE_MARKDOWN.includes("OBLIGATOIRE") || GUIDE_MARKDOWN.includes("obligatoire"));
  const par = ecosystemParity();
  assert.deepEqual(par.projets.map(p=>p.id), ["quantum-ai","wiki-ai","quantum-search","hub-releases","yourcut","quantum-control","ecosysteme"]);
  assert.ok(par.projets[1].spaces.includes("edukids"));
  const { wikiDraftPropose } = await import("../src/ecosystem.js");
  assert.throws(() => wikiDraftPropose({title:"Test titre", body:"corps assez long pour test", space:"admin"}), /interdite/);
  assert.throws(() => wikiDraftPropose({title:"Test titre", body:"github_pat_1234567890abcdefghij corps", space:"wiki"}), /secret/);
  const d = wikiDraftPropose({title:"Test titre", body:"corps secret du brouillon à ne pas mettre en URL", space:"edukids"});
  assert.equal(d.published, false); assert.equal(d.sent, false);
  assert.ok(!d.submit_url.includes("corps"));
});

test("ecosystem.status: 403 Trustpilot = expected_blocked non-erreur, 500 reste erreur", async () => {
  const mkCtx = (trustpilotStatus) => ({
    ...ctx,
    fetchImpl: async (url) => {
      const status = String(url).includes("trustpilot.com") ? trustpilotStatus : 200;
      return { ok: status >= 200 && status < 300, status, text: async () => "", json: async () => ({}) };
    },
  });
  const blocked = await runTool("ecosystem.status", {}, mkCtx(403));
  const tp = blocked.services.find((s) => s.id === "trustpilot");
  assert.equal(tp.http_status, 403);
  assert.equal(tp.ok, true, "403 anti-bot Trustpilot ne doit pas être une erreur");
  assert.equal(tp.status, "expected_blocked");
  assert.match(tp.note, /anti-bot/);
  assert.ok(blocked.services.filter((s) => s.id !== "trustpilot").every((s) => s.ok && s.status === "ok"));

  const down = await runTool("ecosystem.status", {}, mkCtx(500));
  const tp500 = down.services.find((s) => s.id === "trustpilot");
  assert.equal(tp500.ok, false, "un vrai 500 Trustpilot doit rester signalé");
  assert.equal(tp500.status, "error");
});

test("ecosystem.services: textes honnêtes Lovable + Trustpilot (vérifiés 2026-12-21)", async () => {
  const { services } = await runTool("ecosystem.services", {}, ctx);
  const lovable = services.find((s) => s.id === "quantum-optimus");
  assert.match(lovable.access, /vitrine Quantum joignable/);
  assert.match(lovable.access, /pas l'app Quantum Chat actuelle/);
  assert.doesNotMatch(lovable.access, /publication Lovable en échec|ancienne version/);
  const tp = services.find((s) => s.id === "trustpilot");
  assert.match(tp.access, /403 anti-bot attendu/);
  assert.match(tp.access, /pas une panne Quantum/);
});

test("search.status: latest_known_release dynamique depuis Quantum-Releases, jamais codé en dur", async () => {
  const { parseLatestSearchRelease, SEARCH_RELEASE_FALLBACK } = await import("../src/ecosystem.js");
  const releases = [
    { tag_name: "quantum-search-android-0.3.0-93-release", published_at: "2026-12-17T14:22:41Z", prerelease: false, draft: false,
      assets: [{ name: "Quantum-0.3.0-93.apk", size: 2200000, digest: "sha256:" + "A".repeat(64), browser_download_url: "https://example.test/93.apk" }] },
    { tag_name: "quantum-search-android-0.3.0-117", published_at: "2026-12-22T00:34:00Z", prerelease: true, draft: false,
      assets: [{ name: "Quantum-0.3.0-117.apk", size: 21900000, digest: "sha256:" + "b".repeat(64), browser_download_url: "https://example.test/117.apk" }] },
    { tag_name: "brouillon-999", published_at: "2026-12-23T00:00:00Z", prerelease: true, draft: true,
      assets: [{ name: "Quantum-0.3.0-999.apk", browser_download_url: "https://example.test/999.apk" }] },
    { tag_name: "v1.0.2", published_at: "2026-12-13T00:00:00Z", prerelease: false, draft: false,
      assets: [{ name: "Quantum-Desktop-1.0.2.zip", browser_download_url: "https://example.test/desktop.zip" }] },
  ];
  const latest = parseLatestSearchRelease(releases);
  assert.equal(latest.build, 117);
  assert.equal(latest.version, "0.3.0");
  assert.equal(latest.published_at, "2026-12-22");
  assert.equal(latest.download, "https://example.test/117.apk");
  assert.equal(latest.prerelease, true);
  assert.equal(latest.channel, "prerelease");
  assert.equal(latest.size_bytes, 21900000);
  assert.equal(latest.sha256, "b".repeat(64));
  assert.equal(latest.latest_stable.build, 93);
  assert.equal(latest.latest_stable.channel, "stable");
  assert.equal(latest.latest_stable.sha256, "a".repeat(64));
  assert.match(latest.warning, /download_link sans tag.*STABLE.*93/);
  assert.equal(latest.source, "quantum-releases-github");
  const { parseLatestStableSearchRelease, normalizeSha256, searchReleaseUpdate, searchStatus } =
    await import("../src/ecosystem.js");
  assert.equal(parseLatestStableSearchRelease(releases).build, 93);
  assert.equal(normalizeSha256("sha256:" + "C".repeat(64)), "c".repeat(64));
  assert.equal(normalizeSha256("md5:abc"), null);
  assert.equal(normalizeSha256(null), null);
  assert.deepEqual(searchReleaseUpdate(latest, 114),
    { installed_build: 114, update_available: true, from_build: 114, to_build: 117, channel: "prerelease" });
  assert.equal(searchReleaseUpdate(latest, 117).update_available, false);
  assert.equal(searchReleaseUpdate(latest, null).update_available, null);
  const upd = await searchStatus(async () => ({ ok: true, status: 200, json: async () => releases }), 114);
  assert.equal(upd.latest_known_release.update_available, true);
  assert.equal(upd.latest_known_release.from_build, 114);
  assert.equal(parseLatestSearchRelease([]), null);
  assert.equal(parseLatestSearchRelease(null), null);

  const liveCtx = {
    ...ctx,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => releases, text: async () => "" }),
  };
  const st = await runTool("search.status", {}, liveCtx);
  assert.equal(st.latest_known_release.build, 117);
  assert.equal(st.latest_known_release.source, "quantum-releases-github");

  // GitHub injoignable : repli honnête et étiqueté, jamais l'ancien 93.
  const downCtx = {
    ...ctx,
    fetchImpl: async () => { throw new Error("network down"); },
  };
  const fallback = await runTool("search.status", {}, downCtx);
  assert.equal(fallback.latest_known_release.build, SEARCH_RELEASE_FALLBACK.build);
  assert.ok(fallback.latest_known_release.build >= 117);
  assert.equal(fallback.latest_known_release.source, "fallback-known");
  assert.equal(fallback.latest_known_release.channel, "prerelease");
  assert.equal(fallback.latest_known_release.size_bytes, null);
  assert.equal(fallback.latest_known_release.sha256, null);
  assert.equal(fallback.latest_known_release.update_available, null);
  assert.match(fallback.latest_known_release.warning, /fallback-known/);
});
