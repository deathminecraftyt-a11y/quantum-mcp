import { test } from "node:test";
import assert from "node:assert/strict";
import { TOOLS, runTool, validateToolArguments, toolByName, hasScope } from "../src/tools.js";
import { WikiWriteError, validateDraftPost, draftHash } from "../src/wiki-write.js";

const AUTHOR = "11111111-2222-4333-8444-555555555555";
const ARTICLE = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const CONFIG = {
  supabaseUrl: "https://example.supabase.co",
  publishableKey: "sb_publishable_test",
  wikiLink: {
    async resolveAccessToken() {
      return {
        url: "https://example.supabase.co", key: "sb_publishable_test",
        accessToken: "user-jwt", authorId: AUTHOR, generation: 1,
      };
    },
  },
};
const DRAFT = {
  approved: true,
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
    if (u.includes("/rest/v1/revisions") && (init.method ?? "GET") === "GET" && u.includes("status=in.")) return handlers.existingError ? reply(handlers.existingError, { message: "interne" }) : reply(200, handlers.existing ?? handlers.pending ?? []);
    if (u.includes("/rest/v1/rpc/publish_revision")) return handlers.publish ? handlers.publish(reply, calls.at(-1)) : reply(200, { status: "published", published: true, article_id: ARTICLE, revision_id: ARTICLE, slug: "les-volcans-expliques", lang: "fr", url_path: "/wiki/fr/les-volcans-expliques", deduplicated: false });
    if (u.includes("/rest/v1/revisions") && init.method === "POST") return handlers.insertRevision ? handlers.insertRevision(reply, calls.at(-1)) : reply(201, [{ id: ARTICLE, status: "pending" }]);
    if (u.includes("/rest/v1/revisions")) return reply(200, handlers.revisionStatus ?? [{ id: ARTICLE, title: DRAFT.title, status: "approved", lang: "fr", kind: "create", article_id: ARTICLE, slug: "les-volcans-expliques", comment: "[MCP Quantum] publication directe space:wiki mcp-hash:abc", created_at: "2026-12-20T00:00:00Z", updated_at: "2026-12-20T00:00:00Z", review_note: "Publication directe automatique", reviewed_at: "2026-12-20T00:00:00Z" }]);
    if (u.includes("/rest/v1/articles")) return reply(200, handlers.article === null ? [] : handlers.article ?? [{ id: ARTICLE, title: DRAFT.title, slug: "les-volcans-expliques", status: "published", lang: "fr", author_id: AUTHOR }]);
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
  for (const n of ["wiki.article_publish", "wiki.draft_post", "wiki.comment_post", "wiki.favorite_add", "wiki.favorite_remove"]) { // draft_status/favorites_list en read (audit 2026-12-23)
    const tool = toolByName(n);
    assert.ok(tool, n);
    assert.equal(tool.scope, "quantum:wiki:write");
    assert.ok(tool.outputSchema, `${n} outputSchema`);
    assert.ok(!hasScope(["quantum:wiki:read"], tool.scope));
    assert.ok(hasScope(["quantum:full"], tool.scope));
  }
});

test("wiki.article_publish: publication immédiate publique sourcée, ai_assisted, vérifiée", async () => {
  const { fetchImpl, calls } = fakeSupabase();
  const r = await runTool("wiki.article_publish", DRAFT, ctx(fetchImpl));
  assert.equal(r.status, "published");
  assert.equal(r.posted, true);
  assert.equal(r.published, true);
  assert.equal(r.article_id, ARTICLE);
  assert.equal(r.revision_id, ARTICLE);
  assert.equal(r.slug, "les-volcans-expliques");
  assert.equal(r.url, "https://wiki-ai.lovable.app/wiki/fr/les-volcans-expliques");
  assert.equal(r.admin_can_delete, true);
  const insert = calls.find((c) => c.url.includes("/rest/v1/revisions") && c.method === "POST");
  assert.equal(insert.body.status, "pending"); // staging interne seulement
  assert.equal(insert.body.author_id, AUTHOR);
  assert.equal(insert.body.ai_assisted, true);
  assert.equal(insert.body.kind, "create");
  assert.deepEqual(insert.body.refs, DRAFT.sources);
  assert.match(insert.body.comment, /publication directe/);
  assert.match(insert.body.comment, /mcp-hash:[0-9a-f]{64}/);
  assert.equal(insert.headers.apikey, "sb_publishable_test");
  assert.equal(insert.headers.authorization, "Bearer user-jwt");
  const rpc = calls.find((c) => c.url.includes("/rest/v1/rpc/publish_revision"));
  assert.deepEqual(rpc.body, { _id: ARTICLE });
});

test("wiki.draft_post: alias déprécié, même publication directe", async () => {
  const { fetchImpl } = fakeSupabase();
  const r = await runTool("wiki.draft_post", DRAFT, ctx(fetchImpl));
  assert.equal(r.published, true);
  assert.equal(r.deprecated_alias, "wiki.draft_post");
  assert.equal(r.use_instead, "wiki.article_publish");
});

test("wiki.article_publish: approbation explicite requise avant tout réseau", async () => {
  const { fetchImpl, calls } = fakeSupabase();
  await assert.rejects(() => runTool("wiki.article_publish", { ...DRAFT, approved: false }, ctx(fetchImpl)),
    (e) => e.code === "approval_required" && /publiquement/.test(e.message));
  assert.equal(calls.length, 0);
});

test("wiki.article_publish: idempotence, même hash déjà publié = aucun doublon", async () => {
  const hash = draftHash(validateDraftPost(DRAFT));
  const { fetchImpl, calls } = fakeSupabase({ existing: [{ id: ARTICLE, title: DRAFT.title, status: "approved", article_id: ARTICLE, slug: "les-volcans-expliques", lang: "fr", comment: `[MCP Quantum] mcp-hash:${hash}` }] });
  const r = await runTool("wiki.article_publish", DRAFT, ctx(fetchImpl));
  assert.equal(r.deduplicated, true);
  assert.equal(r.published, true);
  assert.ok(!calls.some((c) => c.method === "POST"));
});

test("wiki.article_publish: staging pending précédent publié au retry, sans doublon", async () => {
  const hash = draftHash(validateDraftPost(DRAFT));
  const { fetchImpl, calls } = fakeSupabase({ existing: [{ id: ARTICLE, title: DRAFT.title, status: "pending", article_id: null, comment: `[MCP Quantum] mcp-hash:${hash}` }] });
  const r = await runTool("wiki.article_publish", DRAFT, ctx(fetchImpl));
  assert.equal(r.deduplicated, true);
  assert.equal(r.published, true);
  assert.ok(!calls.some((c) => c.method === "POST" && c.url.includes("/rest/v1/revisions")));
  assert.ok(calls.some((c) => c.url.includes("/rpc/publish_revision")));
});

test("wiki.article_publish: article supprimé par admin jamais republié par retry", async () => {
  const hash = draftHash(validateDraftPost(DRAFT));
  const { fetchImpl, calls } = fakeSupabase({
    existing: [{ id: ARTICLE, title: DRAFT.title, status: "approved", article_id: ARTICLE, slug: "les-volcans-expliques", lang: "fr", comment: `[MCP Quantum] mcp-hash:${hash}` }],
    article: null,
  });
  const r = await runTool("wiki.article_publish", DRAFT, ctx(fetchImpl));
  assert.equal(r.status, "deleted");
  assert.equal(r.published, false);
  assert.equal(r.deduplicated, true);
  assert.ok(!calls.some((c) => c.method === "POST"));
});

test("wiki.article_publish: révision 'deleted' (admin_delete_article) jamais republiée", async () => {
  const hash = draftHash(validateDraftPost(DRAFT));
  const { fetchImpl, calls } = fakeSupabase({
    existing: [{ id: ARTICLE, title: DRAFT.title, status: "deleted", article_id: null, slug: "les-volcans-expliques", lang: "fr", comment: `[MCP Quantum] mcp-hash:${hash}` }],
    article: null,
  });
  const r = await runTool("wiki.article_publish", DRAFT, ctx(fetchImpl));
  assert.equal(r.status, "deleted");
  assert.equal(r.published, false);
  assert.equal(r.deduplicated, true);
  assert.ok(!calls.some((c) => c.method === "POST"));
  const lookup = calls.find((c) => c.url.includes("status=in."));
  assert.match(lookup.url, /status=in\.\(pending,approved,deleted\)/);
});

test("wiki.article_publish: lookup idempotence filtré serveur par marqueur, fail-closed si lecture en erreur", async () => {
  const hash = draftHash(validateDraftPost(DRAFT));
  const down = fakeSupabase({ existingError: 503 });
  await assert.rejects(() => runTool("wiki.article_publish", DRAFT, ctx(down.fetchImpl)),
    (e) => e.code === "wiki_publish_unverified" && e.retryable === true && !e.message.includes("interne"));
  assert.ok(!down.calls.some((c) => c.method === "POST" && !c.url.includes("/auth/")), "aucune insertion sans lookup");
  const lookup = down.calls.find((c) => c.url.includes("status=in."));
  assert.ok(lookup.url.includes(`comment=ilike.*mcp-hash:${hash}*`), lookup.url);
});

test("wiki.article_publish: tombstone deleted prioritaire sur un pending plus récent du même hash", async () => {
  const hash = draftHash(validateDraftPost(DRAFT));
  const { fetchImpl, calls } = fakeSupabase({
    existing: [
      { id: ARTICLE, title: DRAFT.title, status: "pending", article_id: null, comment: `[MCP Quantum] mcp-hash:${hash}` },
      { id: ARTICLE, title: DRAFT.title, status: "deleted", article_id: null, slug: "les-volcans-expliques", lang: "fr", comment: `[MCP Quantum] mcp-hash:${hash}` },
    ],
    article: null,
  });
  const r = await runTool("wiki.article_publish", DRAFT, ctx(fetchImpl));
  assert.equal(r.status, "deleted");
  assert.equal(r.published, false);
  assert.ok(!calls.some((c) => c.url.includes("/rpc/publish_revision")), "pending jamais publié malgré tombstone");
});

test("wiki.article_publish: RPC published=false archivé ou refus 55000 = état réel, pas un retry", async () => {
  const archived = fakeSupabase({ publish: (reply) => reply(200, { status: "archived", published: false, article_id: ARTICLE, revision_id: ARTICLE, slug: "les-volcans-expliques", lang: "fr", deduplicated: true }) });
  const r = await runTool("wiki.article_publish", DRAFT, ctx(archived.fetchImpl));
  assert.equal(r.status, "archived");
  assert.equal(r.published, false);
  assert.equal(r.deduplicated, true);
  assert.equal(r.url, null);
  const refused = fakeSupabase({ publish: (reply) => reply(400, { code: "55000", message: "interne" }) });
  const r2 = await runTool("wiki.article_publish", DRAFT, ctx(refused.fetchImpl));
  assert.equal(r2.status, "deleted");
  assert.equal(r2.published, false);
  assert.equal(r2.deduplicated, true);
});

test("wiki.article_publish: RPC absente = wiki_publish_unavailable honnête, rien de public", async () => {
  const { fetchImpl } = fakeSupabase({ publish: (reply) => reply(404, { message: "function not found interne" }) });
  await assert.rejects(() => runTool("wiki.article_publish", DRAFT, ctx(fetchImpl)),
    (e) => e.code === "wiki_publish_unavailable" && e.retryable === true && !e.message.includes("interne"));
});

test("wiki.article_publish: non lié = wiki_not_linked honnête, aucun appel réseau", async () => {
  let called = false;
  const fetchImpl = async () => { called = true; throw new Error("ne doit pas être appelé"); };
  await assert.rejects(() => runTool("wiki.article_publish", DRAFT, ctx(fetchImpl, {})),
    (e) => e instanceof WikiWriteError && e.code === "wiki_not_linked" && e.retryable === false);
  assert.equal(called, false);
});

test("wiki.article_publish: legacy env-token ignoré sans liaison /wiki/link", async () => {
  let called = false;
  const fetchImpl = async () => { called = true; throw new Error("ne doit pas être appelé"); };
  await assert.rejects(
    () => runTool("wiki.draft_post", DRAFT, ctx(fetchImpl, {
      supabaseUrl: "https://example.supabase.co",
      publishableKey: "sb_publishable_test",
      refreshToken: "legacy-ignore",
    })),
    (e) => e.code === "wiki_not_linked");
  assert.equal(called, false);
});

test("zones interdites et spaces locaux refusés avant tout réseau", async () => {
  const { fetchImpl, calls } = fakeSupabase();
  for (const space of ["admin", "settings", "signature", "approvals", "chat", "browser"]) {
    await assert.rejects(() => runTool("wiki.article_publish", { ...DRAFT, space }, ctx(fetchImpl)), (e) => e.code === "forbidden_space", space);
  }
  await assert.rejects(() => runTool("wiki.article_publish", { ...DRAFT, space: "store" }, ctx(fetchImpl)), (e) => e.code === "space_not_postable");
  assert.equal(calls.length, 0);
});

test("validation: sources https requises, EduKids age_range, secrets refusés", async () => {
  const { fetchImpl } = fakeSupabase();
  await assert.rejects(() => runTool("wiki.article_publish", { ...DRAFT, sources: [] }, ctx(fetchImpl)), (e) => e.code === "sources_required");
  await assert.rejects(() => runTool("wiki.article_publish", { ...DRAFT, sources: [{ url: "http://example.org" }] }, ctx(fetchImpl)), (e) => e.code === "validation");
  await assert.rejects(() => runTool("wiki.article_publish", { ...DRAFT, sources: [{ url: "https://user:pass@example.org" }] }, ctx(fetchImpl)), (e) => e.code === "validation");
  await assert.rejects(() => runTool("wiki.article_publish", { ...DRAFT, space: "edukids" }, ctx(fetchImpl)), (e) => e.code === "validation");
  const ok = await runTool("wiki.article_publish", { ...DRAFT, space: "edukids", age_range: "9-11" }, ctx(fetchImpl));
  assert.equal(ok.space, "edukids");
  await assert.rejects(() => runTool("wiki.article_publish", { ...DRAFT, body: `${DRAFT.body} sb_secret_abcdefgh` }, ctx(fetchImpl)), (e) => e.code === "secret_detected");
  // Validateur MCP: tableau sources typé
  assert.match(validateToolArguments(toolByName("wiki.article_publish"), { ...DRAFT, sources: [{ url: 42 }] }), /sources\.url must be a string/);
  assert.equal(validateToolArguments(toolByName("wiki.article_publish"), DRAFT), null);
});

test("erreurs amont typées sans fuite du corps Supabase", async () => {
  const { fetchImpl } = fakeSupabase();
  const expired = {
    ...CONFIG,
    wikiLink: {
      async resolveAccessToken() {
        const e = new Error("session Wiki-AI révoquée ou expirée");
        e.code = "wiki_link_revoked"; e.safe = true; e.retryable = false;
        throw e;
      },
    },
  };
  await assert.rejects(() => runTool("wiki.article_publish", DRAFT, ctx(fetchImpl, expired)),
    (e) => e.code === "wiki_link_revoked" && !e.message.includes("détail interne"));
  const down = fakeSupabase({ insertRevision: (reply) => reply(503, { message: "interne" }) });
  await assert.rejects(() => runTool("wiki.article_publish", DRAFT, ctx(down.fetchImpl)),
    (e) => e.code === "wiki_upstream_unavailable" && e.retryable === true && !e.message.includes("interne"));
});

test("wiki.draft_status: état réel publié/supprimé, UUID validé", async () => {
  const { fetchImpl } = fakeSupabase();
  const r = await runTool("wiki.draft_status", { revision_id: ARTICLE }, ctx(fetchImpl));
  // Statut public normalisé : jamais « approved » (état interne RPC),
  // jamais reviewed_at/review_note (feraient croire à une relecture).
  assert.equal(r.status, "published");
  assert.equal(r.revision_status, "approved");
  assert.equal(r.human_validated, false);
  assert.equal(r.moderation, "direct_publication_no_prior_human_review");
  assert.ok(!("reviewed_at" in r) && !("review_note" in r) && !("comment" in r));
  assert.match(r.note, /sans relecture humaine/);
  assert.match(r.note, /approved ≠ validé par un humain/);
  assert.equal(r.published, true);
  assert.equal(r.article_status, "published");
  assert.equal(r.url, "https://wiki-ai.lovable.app/wiki/fr/les-volcans-expliques");
  const gone = fakeSupabase({ article: null });
  const r2 = await runTool("wiki.draft_status", { revision_id: ARTICLE }, ctx(gone.fetchImpl));
  assert.equal(r2.status, "deleted");
  assert.equal(r2.published, false);
  assert.equal(r2.article_status, "deleted");
  assert.equal(r2.url, null);
  await assert.rejects(() => runTool("wiki.draft_status", { revision_id: "pas-un-uuid" }, ctx(fetchImpl)), (e) => e.code === "validation");
});

test("wiki.draft_status: révision deleted = supprimé admin explicite, jamais republié", async () => {
  const { fetchImpl } = fakeSupabase({
    revisionStatus: [{ id: ARTICLE, title: DRAFT.title, status: "deleted", lang: "fr", kind: "create", article_id: null, slug: "les-volcans-expliques", comment: "[MCP Quantum] mcp-hash:abc", created_at: "2026-12-20T00:00:00Z", updated_at: "2026-12-20T00:00:00Z", review_note: null, reviewed_at: null }],
    article: null,
  });
  const r = await runTool("wiki.draft_status", { revision_id: ARTICLE }, ctx(fetchImpl));
  assert.equal(r.status, "deleted");
  assert.equal(r.revision_status, "deleted");
  assert.equal(r.human_validated, false);
  assert.equal(r.article_status, "deleted");
  assert.equal(r.published, false);
  assert.equal(r.url, null);
  assert.match(r.note, /supprimé par un admin/);
});

test("wiki.draft_status: pending/archived normalisés, origine non-MCP = validation inconnue", async () => {
  const base = { id: ARTICLE, title: DRAFT.title, lang: "fr", kind: "create", slug: "x", created_at: "2026-12-20T00:00:00Z", updated_at: "2026-12-20T00:00:00Z" };
  const pending = fakeSupabase({
    revisionStatus: [{ ...base, status: "pending", article_id: null, comment: "[MCP Quantum] mcp-hash:abc" }],
    article: null,
  });
  const rp = await runTool("wiki.draft_status", { revision_id: ARTICLE }, ctx(pending.fetchImpl));
  assert.equal(rp.status, "pending");
  assert.equal(rp.published, false);
  assert.equal(rp.human_validated, false);

  const archived = fakeSupabase({
    revisionStatus: [{ ...base, status: "approved", article_id: ARTICLE, comment: "[MCP Quantum] mcp-hash:abc" }],
    article: [{ id: ARTICLE, title: DRAFT.title, slug: "x", status: "archived", lang: "fr", author_id: AUTHOR }],
  });
  const ra = await runTool("wiki.draft_status", { revision_id: ARTICLE }, ctx(archived.fetchImpl));
  assert.equal(ra.status, "archived");
  assert.equal(ra.published, false);
  assert.equal(ra.url, null);

  // Révision web sans marqueur MCP : ne pas prétendre human_validated.
  const web = fakeSupabase({
    revisionStatus: [{ ...base, status: "approved", article_id: ARTICLE, comment: "via éditeur web", reviewed_at: "2026-12-20T00:00:00Z" }],
  });
  const rw = await runTool("wiki.draft_status", { revision_id: ARTICLE }, ctx(web.fetchImpl));
  assert.equal(rw.status, "published");
  assert.equal(rw.human_validated, null);
  assert.equal(rw.moderation, "unknown");
  assert.ok(!("reviewed_at" in rw));
  assert.match(rw.note, /ne pas conclure/);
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
