// Lecture structurée Wiki-AI + quiz (lot spaces 2026-12-21) : surfaces
// serveur prouvées, champs sensibles jamais exposés.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runTool, toolByName, hasScope } from "../src/tools.js";

const AUTHOR = "11111111-2222-4333-8444-555555555555";
const ARTICLE = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const QUESTION = "12345678-1234-4234-8234-123456789abc";
const CONFIG = {
  wikiLink: {
    async resolveAccessToken() {
      return { url: "https://example.supabase.co", key: "sb_publishable_test",
        accessToken: "user-jwt", authorId: AUTHOR, generation: 1 };
    },
  },
};
const ctx = (fetchImpl, wikiWrite = CONFIG) => ({
  fetchImpl, skillsIndex: [], chatBase: "https://x", now: () => Date.now(),
  subject: "t", scopes: ["quantum:wiki:write"], wikiWrite,
});

function fake(handlers = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body) : null });
    const reply = (status, data) => ({ ok: status < 300, status, json: async () => data, text: async () => JSON.stringify(data) });
    if (u.includes("/rpc/get_quiz")) return reply(200, handlers.quiz ?? [
      { id: QUESTION, question: "2+2 ?", options: ["3", "4"], correct_index: 1, explanation: "secret" }]);
    if (u.includes("/rpc/submit_quiz")) return reply(200, handlers.submit ?? {
      score: 1, total: 1, first_attempt: true,
      results: [{ id: QUESTION, correct_index: 1, given: 1, explanation: "Parce que." }] });
    if (u.includes("/rest/v1/articles")) return reply(200, handlers.article === null ? [] : handlers.article ?? [{
      id: ARTICLE, title: "Volcans", summary: "Résumé", content: "Corps", refs: [{ url: "https://example.org" }],
      category_id: null, lang: "fr", slug: "volcans", version: 3, views: 42, status: "published",
      created_at: "2026-12-20T00:00:00Z", updated_at: "2026-12-21T00:00:00Z", author_id: AUTHOR }]);
    if (u.includes("/rest/v1/categories")) return reply(200, [{ id: ARTICLE, name_fr: "Sciences", name_en: "Science" }]);
    if (u.includes("/rest/v1/comments")) return reply(200, [
      { id: QUESTION, body: "Super", created_at: "2026-12-21T00:00:00Z", author_id: AUTHOR, hidden: false }]);
    if (u.includes("/rest/v1/favorites")) return reply(200, [
      { created_at: "2026-12-21T00:00:00Z", articles: { id: ARTICLE, slug: "volcans", lang: "fr", title: "Volcans", status: "published" } },
      { created_at: "2026-12-20T00:00:00Z", articles: { id: QUESTION, slug: "archive", lang: "fr", title: "Archivé", status: "archived" } }]);
    if (u.includes("/rest/v1/revisions")) return reply(200, [{
      id: QUESTION, kind: "edit", title: "Volcans", summary: "Résumé", author_name: "Nlox",
      ai_assisted: true, created_at: "2026-12-21T00:00:00Z", reviewed_at: "2026-12-21T01:00:00Z", comment: "mcp-hash:x" }]);
    if (u.includes("/rest/v1/media")) return reply(200, [{
      id: QUESTION, alt: "Photo", credit: "Nlox", size_bytes: 1234,
      created_at: "2026-12-21T00:00:00Z", owner_id: AUTHOR, storage_path: "secret/path.png" }]);
    if (u.includes("/rest/v1/profiles")) return reply(200, u.includes("display_name,bio")
      ? [{ id: AUTHOR, display_name: "Nlox", bio: "Bio", points: 99, created_at: "2026-12-01T00:00:00Z", banned: false, email: "x@example.org" }]
      : [{ id: AUTHOR, display_name: "Nlox" }]);
    return reply(404, {});
  };
  return { fetchImpl, calls };
}

test("catalogue lecture Wiki: scopes read/write corrects", () => {
  for (const n of ["wiki.article_read", "wiki.categories_list", "wiki.comments_list",
    "wiki.quiz_get", "wiki.article_history", "wiki.media_list", "wiki.profile_read"]) {
    assert.equal(toolByName(n).scope, "quantum:wiki:read", n);
    assert.equal(toolByName(n).annotations.readOnlyHint, true, n);
  }
  assert.equal(toolByName("wiki.favorites_list").scope, "quantum:wiki:read"); // audit 2026-12-23
  assert.equal(toolByName("wiki.favorites_list").annotations.readOnlyHint, true);
  assert.equal(toolByName("wiki.quiz_submit").scope, "quantum:wiki:write");
  assert.equal(toolByName("wiki.quiz_submit").annotations.readOnlyHint, false);
  assert.ok(hasScope(["quantum:wiki:write"], "quantum:wiki:read"));
});

test("wiki.article_read: structuré publié, slug ou id exclusifs", async () => {
  const { fetchImpl, calls } = fake();
  const r = await runTool("wiki.article_read", { slug: "volcans", lang: "fr" }, ctx(fetchImpl));
  assert.equal(r.article_id, ARTICLE);
  assert.equal(r.content, "Corps");
  assert.equal(r.url, "https://wiki-ai.lovable.app/wiki/fr/volcans");
  assert.equal(r.untrusted_content, true);
  assert.ok(!("author_id" in r));
  assert.match(calls[0].url, /status=eq\.published/);
  await assert.rejects(runTool("wiki.article_read", {}, ctx(fetchImpl)), /exactement un/);
  await assert.rejects(
    runTool("wiki.article_read", { article_id: ARTICLE, slug: "volcans" }, ctx(fetchImpl)), /exactement un/);
  const { fetchImpl: f2 } = fake({ article: null });
  await assert.rejects(runTool("wiki.article_read", { slug: "absent" }, ctx(f2)),
    (e) => e.code === "article_not_found");
});

test("wiki.categories_list + comments_list (non masqués, auteur nommé)", async () => {
  const { fetchImpl, calls } = fake();
  const cats = await runTool("wiki.categories_list", {}, ctx(fetchImpl));
  assert.deepEqual(cats.categories, [{ id: ARTICLE, name_fr: "Sciences", name_en: "Science" }]);
  const com = await runTool("wiki.comments_list", { article_id: ARTICLE }, ctx(fetchImpl));
  assert.equal(com.total, 1);
  assert.equal(com.comments[0].author, "Nlox");
  assert.ok(!("author_id" in com.comments[0]));
  assert.ok(calls.some((c) => c.url.includes("hidden=eq.false")));
});

test("wiki.favorites_list: publiés seulement, compte lié", async () => {
  const { fetchImpl, calls } = fake();
  const r = await runTool("wiki.favorites_list", {}, ctx(fetchImpl));
  assert.equal(r.total, 1);
  assert.equal(r.favorites[0].slug, "volcans");
  assert.ok(calls[0].url.includes(`user_id=eq.${AUTHOR}`));
});

test("wiki.quiz_get: jamais la bonne réponse; quiz_submit approuvé seulement", async () => {
  const { fetchImpl, calls } = fake();
  const q = await runTool("wiki.quiz_get", { article_id: ARTICLE }, ctx(fetchImpl));
  assert.equal(q.total, 1);
  assert.deepEqual(q.questions[0], { id: QUESTION, question: "2+2 ?", options: ["3", "4"] });
  assert.ok(!JSON.stringify(q).includes("correct_index"));
  await assert.rejects(
    runTool("wiki.quiz_submit", { article_id: ARTICLE, answers: { [QUESTION]: 1 }, approved: false }, ctx(fetchImpl)),
    (e) => e.code === "approval_required");
  await assert.rejects(
    runTool("wiki.quiz_submit", { article_id: ARTICLE, answers: { pasUnUuid: 1 }, approved: true }, ctx(fetchImpl)),
    /UUID de question/);
  const r = await runTool("wiki.quiz_submit",
    { article_id: ARTICLE, answers: { [QUESTION]: 1 }, approved: true }, ctx(fetchImpl));
  assert.equal(r.score, 1);
  assert.equal(r.first_attempt, true);
  assert.equal(r.results[0].correct_index, 1);
  const rpc = calls.find((c) => c.url.includes("/rpc/submit_quiz"));
  assert.deepEqual(rpc.body, { _article: ARTICLE, _answers: { [QUESTION]: 1 } });
});

test("wiki.article_history/media_list/profile_read: champs sensibles jamais exposés", async () => {
  const { fetchImpl, calls } = fake();
  const h = await runTool("wiki.article_history", { article_id: ARTICLE }, ctx(fetchImpl));
  assert.equal(h.revisions[0].author_name, "Nlox");
  assert.ok(!JSON.stringify(h).includes("reviewed_at"));
  assert.ok(!calls.some((c) => c.url.includes("reviewed_at")));
  const m = await runTool("wiki.media_list", {}, ctx(fetchImpl));
  assert.equal(m.media[0].alt, "Photo");
  assert.ok(!JSON.stringify(m).includes("storage_path"));
  assert.ok(!JSON.stringify(m).includes(AUTHOR));
  const p = await runTool("wiki.profile_read", { user_id: AUTHOR }, ctx(fetchImpl));
  assert.equal(p.profile.display_name, "Nlox");
  assert.equal(p.profile.points, 99);
  assert.ok(!JSON.stringify(p).includes("banned"));
  assert.ok(!JSON.stringify(p).includes("example.org"));
});

test("lecture structurée sans liaison: wiki_not_linked honnête", async () => {
  const { fetchImpl } = fake();
  await assert.rejects(runTool("wiki.categories_list", {}, ctx(fetchImpl, {})),
    (e) => e.code === "wiki_not_linked");
  await assert.rejects(runTool("wiki.favorites_list", {}, ctx(fetchImpl, {})),
    (e) => e.code === "wiki_not_linked");
});
