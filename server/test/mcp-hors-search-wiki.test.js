// Lot 2026-12-21 (hors Search/Wiki spaces) : bugs constatés en live via
// le connecteur Muse — hub sans pertinence, releases.latest champs
// incohérents avec list/download_link, total conversations trompeur,
// chat.features pont « non déployé » périmé, ecosystem.status double
// fetch de la même URL, getMany (MGET) pour le chemin d'auth.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runTool, toolByName } from "../src/tools.js";
import { MemoryStore, UpstashStore } from "../src/store.js";

const baseCtx = {
  skillsIndex: [], chatBase: "https://quantum-chat-8wlu.onrender.com",
  now: () => Date.now(), subject: "test", scopes: ["quantum:full"],
  fetchImpl: async () => ({ ok: true, status: 200, text: async () => "", json: async () => ({}) }),
};

test("hub.skills_search: pertinence déterministe, accents ignorés, AND conservé", async () => {
  const skillsIndex = [
    { name: "angular-developer", title: "Angular Developer", description: "Angular", path: "skills/video/angular-developer/SKILL.md", tags: ["video"] },
    { name: "video-montage", title: "Montage vidéo", description: "Monter", path: "skills/video/video-montage/SKILL.md", tags: ["video"] },
    { name: "video", title: "Video", description: "Exact", path: "skills/video/video/SKILL.md", tags: [] },
    { name: "article-writing", title: "Article", description: "Écrire une vidéo", path: "skills/video/article-writing/SKILL.md", tags: ["video"] },
  ];
  const ctx = { ...baseCtx, skillsIndex };
  const r = await runTool("hub.skills_search", { query: "video", limit: 10 }, ctx);
  assert.equal(r.sort, "relevance");
  assert.equal(r.total, 4);
  assert.deepEqual(r.results.map((x) => x.name),
    ["video", "video-montage", "angular-developer", "article-writing"]);
  assert.ok(r.results[0].relevance > r.results[1].relevance);
  assert.ok(r.results[1].relevance > r.results[2].relevance);
  // Accents : « vidéo » matche le titre accentué et les noms sans accent.
  const acc = await runTool("hub.skills_search", { query: "vidéo montage", limit: 10 }, ctx);
  assert.deepEqual(acc.results.map((x) => x.name), ["video-montage"]);
  // AND : un terme absent exclut tout.
  const none = await runTool("hub.skills_search", { query: "video zzz-absent", limit: 10 }, ctx);
  assert.equal(none.total, 0);
  // Requête vide : tout l'index, tri alphabétique stable.
  const all = await runTool("hub.skills_search", { query: "", limit: 2 }, ctx);
  assert.equal(all.total, 4);
  assert.deepEqual(all.results.map((x) => x.name), ["angular-developer", "article-writing"]);
});

test("releases.latest: champs unifiés list/download_link + alias snake_case", async () => {
  const fetchImpl = async () => ({
    ok: true, status: 200,
    json: async () => [{
      tag_name: "v9.9.9", name: "Quantum 9.9.9", published_at: "2026-12-21T00:00:00Z",
      prerelease: false, draft: false, html_url: "https://github.com/x/y/releases/tag/v9.9.9",
      assets: [{
        name: "quantum.apk", size: 123, download_count: 7, digest: "sha256:abc",
        browser_download_url: "https://github.com/x/y/releases/download/v9.9.9/quantum.apk",
      }],
    }],
    text: async () => "",
  });
  const r = await runTool("releases.latest", { limit: 1 }, { ...baseCtx, fetchImpl });
  assert.equal(r.repository, r.repo);
  const rel = r.releases[0];
  assert.equal(rel.publishedAt, rel.published_at);
  assert.equal(rel.draft, false);
  const asset = rel.assets[0];
  assert.equal(asset.sizeBytes, 123);
  assert.equal(asset.size, 123);
  assert.equal(asset.downloadCount, 7);
  assert.equal(asset.digest, "sha256:abc");
  assert.equal(asset.downloadUrl, asset.download_url);
  const schema = toolByName("releases.latest").outputSchema;
  for (const k of ["repo"]) assert.ok(k in schema.properties, k);
});

test("chat.features: pont déployé/vérifié, plus de « tant que non déployé »", async () => {
  const r = await runTool("chat.features", {}, baseCtx);
  assert.match(r.mcp_access, /déployé et vérifié/);
  assert.doesNotMatch(r.mcp_access, /tant que Chat n'a pas déployé/);
});

test("ecosystem.status: URL partagée fetchée une fois, identités distinctes", async () => {
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(String(url));
    return { ok: true, status: 200, text: async () => "", json: async () => ({}) };
  };
  const st = await runTool("ecosystem.status", {}, { ...baseCtx, fetchImpl });
  const releasesUrl = "https://github.com/deathminecraftyt-a11y/Quantum-Releases";
  assert.equal(seen.filter((u) => u === releasesUrl).length, 1, "double fetch même URL");
  const ids = st.services.map((s) => s.id);
  assert.ok(ids.includes("quantum-search") && ids.includes("releases"));
  assert.equal(new Set(ids).size, ids.length, "identités dupliquées");
  assert.ok(st.services.every((s) => s.ok && (s.status === "ok" || s.status === "local_backend_not_linked")));
});

test("store.getMany: mémoire + Upstash MGET en un aller-retour", async () => {
  const mem = new MemoryStore();
  await mem.set("a", { x: 1 }, 60);
  assert.deepEqual(await mem.getMany(["a", "absent"]), [{ x: 1 }, null]);
  assert.deepEqual(await mem.getMany([]), []);

  const commands = [];
  const upstash = new UpstashStore({
    url: "https://upstash.example", token: "test-token",
    fetchImpl: async (url, init) => {
      const args = JSON.parse(init.body);
      commands.push(args);
      return { ok: true, status: 200, json: async () => ({ result: ['{"x":1}', null] }) };
    },
  });
  assert.deepEqual(await upstash.getMany(["a", "absent"]), [{ x: 1 }, null]);
  assert.equal(commands.length, 1, "MGET doit être un seul aller-retour");
  assert.equal(commands[0][0], "MGET");
  assert.equal(commands[0].length, 3);
});
