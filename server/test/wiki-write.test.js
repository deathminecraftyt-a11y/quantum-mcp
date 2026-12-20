import { test } from "node:test";
import assert from "node:assert/strict";
import { TOOLS, runTool, validateToolArguments, toolByName, hasScope } from "../src/tools.js";
import { WikiWriteError, validateDraftPost, draftHash } from "../src/wiki-write.js";

const AUTHOR = "11111111-2222-4333-8444-555555555555";
const ARTICLE = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const CONFIG = {
  supabaseUrl: "https://example.supabase.co",
  publishableKey: "sb_publishable_test",
  refreshToken: "refresh-test",
  accessToken: "",
};
const DRAFT = {
  title: "Les volcans expliqués",
  summary: "Un résumé assez long pour la règle éditeur.",
  body: "Contenu structuré et sourcé, assez long pour passer la validation éditeur Wiki-AI.",
  space: "wiki",
  lang: "fr",
  sources: [{ title: "Source", url: "https://example.org/volcans" }],
};

// Fake Supabase: auth refresh + PostgREST, records every call.
function fakeSupabase(handlers = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, method: init.method ?? "GET", headers: init.headers ?? {}, body: init.body ? JSON.parse(init.body) : null });
    const reply = (status, data) => ({ ok: status < 300, status, json: async () => data, text: async () => JSON.stringify(data) });
    if (u.includes("/auth/v1/token")) return handlers.auth ? handlers.auth(reply) : reply(200, { access_token: "user-jwt", refresh_token: "refresh-rotated", expires_in: 3600, user: { id: AUTHOR } });
    if (u.includes("/rest/v1/revisions") && (init.method ?? "GET") === "GET" && u.includes("status=eq.pending")) return reply(200, handlers.pending ?? []);
    if (u.includes("/rest/v1/revisions") && init.method === "POST") return handlers.insertRevision ? handlers.insertRevision(reply, calls.at(-1)) : reply(201, [{ id: ARTICLE, status: "pending" }]);
    if (u.includes("/rest/v1/revisions")) return reply(200, handlers.revisionStatus ?? [{ id: ARTICLE, title: DRAFT.title, status: "pending", lang: "fr", kind: "create", created_at: "2026-12-20T00:00:00Z", updated_at: "2026-12-20T00:00:00Z", review_note: "", reviewed_at: null }]);
    if (u.includes("/rest/v1/articles")) return reply(200, handlers.article ?? [{ id: ARTICLE, title: "Article", status: "published", lang: "fr" }]);
    if (u.includes("/rest/v1/comments")) return reply(201, [{ id: ARTICLE, hidden: false }]);
    if (u.includes("/rest/v1/favorites") && init.method === "POST") return reply(201, handlers.favoriteInsert ?? [{ article_id: ARTICLE }]);
    if (u.includes("/rest/v1/favorites") && init.method === "DELETE") return reply(200, [{ article_id: ARTICLE }]);
    return reply(404, {});
  };
  return { fetchImpl, calls };
}
const ctx = (fetchImpl, wikiWrite = CONFIG) => ({ fetchImpl, skillsIndex: [], chatBase: "https://x", now: () => Date.now(), subject: "t", scopes: ["quantum:wiki:write"], wikiWrite });

test("catalogue: écriture Wiki sous quantum:wiki:write/full seulement", () => {
  assert.ok(TOOLS.length >= 25);
  for (const n of ["wiki.draft_post", "wiki.draft_status", "wiki.comment_post", "wiki.favorite_add", "wiki.favorite_remove"]) {
    const tool = toolByName(n);
    assert.ok(tool, n);
    assert.equal(tool.scope, "quantum:wiki:write");
    assert.ok(tool.outputSchema, `${n} outputSchema`);
    assert.ok(!hasScope(["quantum:wiki:read"], tool.scope));
    assert.ok(hasScope(["quantum:full"], tool.scope));
  }
});

test("wiki.draft_post: révision pending sourcée, ai_assisted, jamais publiée", async () => {
  const { fetchImpl, calls } = fakeSupabase();
  const r = await runTool("wiki.draft_post", DRAFT, ctx(fetchImpl));
  assert.equal(r.status, "pending");
  assert.equal(r.posted, true);
  assert.equal(r.published, false);
  assert.equal(r.revision_id, ARTICLE);
  const insert = calls.find((c) => c.url.includes("/rest/v1/revisions") && c.method === "POST");
  assert.equal(insert.body.status, "pending");
  assert.equal(insert.body.author_id, AUTHOR);
  assert.equal(insert.body.ai_assisted, true);
  assert.equal(insert.body.kind, "create");
  assert.deepEqual(insert.body.refs, DRAFT.sources);
  assert.match(insert.body.comment, /mcp-hash:[0-9a-f]{64}/);
  assert.equal(insert.headers.apikey, "sb_publishable_test");
  assert.equal(insert.headers.authorization, "Bearer user-jwt");
});

test("wiki.draft_post: idempotence, même hash déjà pending = aucun doublon", async () => {
  const hash = draftHash(validateDraftPost(DRAFT));
  const { fetchImpl, calls } = fakeSupabase({ pending: [{ id: ARTICLE, title: DRAFT.title, status: "pending", comment: `[MCP Quantum] mcp-hash:${hash}` }] });
  const r = await runTool("wiki.draft_post", DRAFT, ctx(fetchImpl));
  assert.equal(r.deduplicated, true);
  assert.ok(!calls.some((c) => c.method === "POST" && c.url.includes("/rest/v1/revisions")));
});

test("wiki.draft_post: non lié = wiki_not_linked honnête, aucun appel réseau", async () => {
  let called = false;
  const fetchImpl = async () => { called = true; throw new Error("ne doit pas être appelé"); };
  await assert.rejects(() => runTool("wiki.draft_post", DRAFT, ctx(fetchImpl, {})),
    (e) => e instanceof WikiWriteError && e.code === "wiki_not_linked" && e.retryable === false);
  assert.equal(called, false);
});

test("wiki.draft_post: clé secret refusée (RLS obligatoire)", async () => {
  const { fetchImpl } = fakeSupabase();
  await assert.rejects(() => runTool("wiki.draft_post", DRAFT, ctx(fetchImpl, { ...CONFIG, publishableKey: "sb_secret_nope" })),
    (e) => e.code === "wiki_config_invalid");
});

test("zones interdites et spaces locaux refusés avant tout réseau", async () => {
  const { fetchImpl, calls } = fakeSupabase();
  for (const space of ["admin", "settings", "signature", "approvals", "chat", "browser"]) {
    await assert.rejects(() => runTool("wiki.draft_post", { ...DRAFT, space }, ctx(fetchImpl)), (e) => e.code === "forbidden_space", space);
  }
  await assert.rejects(() => runTool("wiki.draft_post", { ...DRAFT, space: "store" }, ctx(fetchImpl)), (e) => e.code === "space_not_postable");
  assert.equal(calls.length, 0);
});

test("validation: sources https requises, EduKids age_range, secrets refusés", async () => {
  const { fetchImpl } = fakeSupabase();
  await assert.rejects(() => runTool("wiki.draft_post", { ...DRAFT, sources: [] }, ctx(fetchImpl)), (e) => e.code === "sources_required");
  await assert.rejects(() => runTool("wiki.draft_post", { ...DRAFT, sources: [{ url: "http://example.org" }] }, ctx(fetchImpl)), (e) => e.code === "validation");
  await assert.rejects(() => runTool("wiki.draft_post", { ...DRAFT, sources: [{ url: "https://user:pass@example.org" }] }, ctx(fetchImpl)), (e) => e.code === "validation");
  await assert.rejects(() => runTool("wiki.draft_post", { ...DRAFT, space: "edukids" }, ctx(fetchImpl)), (e) => e.code === "validation");
  const ok = await runTool("wiki.draft_post", { ...DRAFT, space: "edukids", age_range: "9-11" }, ctx(fetchImpl));
  assert.equal(ok.space, "edukids");
  await assert.rejects(() => runTool("wiki.draft_post", { ...DRAFT, body: `${DRAFT.body} sb_secret_abcdefgh` }, ctx(fetchImpl)), (e) => e.code === "secret_detected");
  // Validateur MCP: tableau sources typé
  assert.match(validateToolArguments(toolByName("wiki.draft_post"), { ...DRAFT, sources: [{ url: 42 }] }), /sources\.url must be a string/);
  assert.equal(validateToolArguments(toolByName("wiki.draft_post"), DRAFT), null);
});

test("erreurs amont typées sans fuite du corps Supabase", async () => {
  const { fetchImpl } = fakeSupabase({ auth: (reply) => reply(401, { message: "détail interne secret" }) });
  await assert.rejects(() => runTool("wiki.draft_post", DRAFT, ctx(fetchImpl, { ...CONFIG, refreshToken: "refresh-expired" })),
    (e) => e.code === "wiki_auth_expired" && !e.message.includes("détail interne"));
  const down = fakeSupabase({ insertRevision: (reply) => reply(503, { message: "interne" }) });
  await assert.rejects(() => runTool("wiki.draft_post", DRAFT, ctx(down.fetchImpl)),
    (e) => e.code === "wiki_upstream_unavailable" && e.retryable === true && !e.message.includes("interne"));
});

test("wiki.draft_status: statut pending lu, UUID validé", async () => {
  const { fetchImpl } = fakeSupabase();
  const r = await runTool("wiki.draft_status", { revision_id: ARTICLE }, ctx(fetchImpl));
  assert.equal(r.status, "pending");
  assert.equal(r.published, false);
  await assert.rejects(() => runTool("wiki.draft_status", { revision_id: "pas-un-uuid" }, ctx(fetchImpl)), (e) => e.code === "validation");
});

test("commentaire: approbation explicite requise, article publié seulement", async () => {
  const { fetchImpl, calls } = fakeSupabase();
  await assert.rejects(() => runTool("wiki.comment_post", { article_id: ARTICLE, body: "Bravo", approved: false }, ctx(fetchImpl)),
    (e) => e.code === "approval_required");
  assert.ok(!calls.some((c) => c.url.includes("/comments")));
  const r = await runTool("wiki.comment_post", { article_id: ARTICLE, body: "Bravo, source claire.", approved: true }, ctx(fetchImpl));
  assert.equal(r.posted, true);
  const draft = fakeSupabase({ article: [{ id: ARTICLE, title: "x", status: "draft", lang: "fr" }] });
  await assert.rejects(() => runTool("wiki.comment_post", { article_id: ARTICLE, body: "Bravo", approved: true }, ctx(draft.fetchImpl)),
    (e) => e.code === "article_not_published");
});

test("favoris: ajout idempotent et retrait", async () => {
  const { fetchImpl } = fakeSupabase();
  assert.deepEqual(await runTool("wiki.favorite_add", { article_id: ARTICLE }, ctx(fetchImpl)), { favorite: true, article_id: ARTICLE, already: false });
  const again = fakeSupabase({ favoriteInsert: [] });
  assert.equal((await runTool("wiki.favorite_add", { article_id: ARTICLE }, ctx(again.fetchImpl))).already, true);
  assert.deepEqual(await runTool("wiki.favorite_remove", { article_id: ARTICLE }, ctx(fetchImpl)), { favorite: false, article_id: ARTICLE, removed: true });
});
