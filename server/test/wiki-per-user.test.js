// Sessions Wiki-AI par utilisateur : isolation A/B, cache, révocation,
// non-lié honnête (jamais le compte opérateur), community, cli.run, whoami.
// Fetch factice scripté : pont Chat + endpoint Wiki + PostgREST par URL.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWikiSessionResolver, WikiSessionError } from "../src/wiki-session.js";
import { runTool } from "../src/tools.js";

const BRIDGE_SECRET = "b".repeat(40);
const WIKI_A = "aaaaaaaa-1111-4333-8444-555555555555";
const WIKI_B = "bbbbbbbb-2222-4333-8444-555555555555";
const WIKI_OP = "cccccccc-3333-4333-8444-555555555555";
const ARTICLE = "dddddddd-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const SUPA = "https://example.supabase.co";
const CHAT = "https://chat.example";
const WIKI = "https://wiki.example";

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwtFor = (sub, expSec) =>
  `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ role: "authenticated", sub, exp: expSec })}.sig`;

const DRAFT = {
  approved: true, title: "Les volcans expliqués",
  summary: "Un résumé assez long pour la règle éditeur.",
  body: "Contenu structuré et sourcé, assez long pour passer la validation éditeur Wiki-AI.",
  space: "wiki", lang: "fr",
  sources: [{ title: "Source", url: "https://example.org/volcans" }],
};

// Backend factice complet. linked: { subQuantum: wikiUserId }.
// opts: wikiError(sub)->{status,error}|null, delayWikiSession: Promise,
//       badScopes, expiredToken, postgrest401Once
function fakeBackend({ linked = { "sub-A": WIKI_A, "sub-B": WIKI_B }, ...opts } = {}) {
  const calls = [];
  const revisions = []; // {id, author_id, comment, status, article_id}
  const docs = new Map(); // `${author}|${space}|${key}` -> row
  const addons = new Map(); // id -> {author, ...}
  let mintCount = 0;
  let postgrest401Left = opts.postgrest401Once ? 1 : 0;
  const reply = (status, data) => ({
    ok: status < 300, status,
    json: async () => data, text: async () => JSON.stringify(data),
  });
  const bearerAuthor = (init) => {
    const token = String(init.headers?.authorization ?? "").replace("Bearer ", "");
    try {
      const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
      return claims.sub;
    } catch { return null; }
  };
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url: u, method: init.method ?? "GET", headers: init.headers ?? {}, body });
    // Pont Chat
    if (u === `${CHAT}/api/mcp-bridge/action`) {
      assert.equal(body.action, "wiki.session_assertion");
      assert.equal(body.args.purpose, "wiki-mcp-session");
      assert.match(body.args.nonce, /^[A-Za-z0-9_-]{16,128}$/);
      const claims = JSON.parse(Buffer.from(body.assertion.split(".")[0], "base64url").toString());
      if (opts.chatError) return reply(opts.chatError.status, { error: { code: opts.chatError.code, message: "interne" } });
      return reply(200, {
        assertion: `assert-${claims.sub}-${body.args.wiki_scopes.join("+")}-${body.args.nonce}`,
        expires_in: 120,
      });
    }
    // Endpoint session Wiki
    if (u === `${WIKI}/api/mcp/wiki-session`) {
      assert.ok(!("origin" in (init.headers ?? {})), "aucun Origin");
      assert.ok(!("authorization" in (init.headers ?? {})), "aucun Authorization");
      assert.deepEqual(Object.keys(body).sort(), ["assertion", "nonce"]);
      if (opts.delayWikiSession) await opts.delayWikiSession;
      const m = /^assert-(.+)-(read|read\+write)-(.+)$/.exec(body.assertion);
      assert.ok(m, "assertion factice lisible");
      const [, sub, scopesRaw, nonce] = m;
      assert.equal(nonce, body.nonce);
      const forced = opts.wikiError?.(sub);
      if (forced) return reply(forced.status, { error: forced.error });
      const wikiUserId = linked[sub];
      if (!wikiUserId) return reply(404, { error: "wiki_not_linked" });
      mintCount += 1;
      const expMs = Date.now() + (opts.expiredToken ? -1000 : 3600_000);
      return reply(200, {
        access_token: jwtFor(wikiUserId, Math.floor(expMs / 1000)),
        expires_at: new Date(expMs).toISOString(),
        wiki_user_id: wikiUserId,
        revocation_epoch: opts.epoch ?? 1,
        scopes: opts.badScopes ? ["wiki:read"]
          : scopesRaw.split("+").map((s) => `wiki:${s}`),
      });
    }
    // PostgREST
    if (u.startsWith(`${SUPA}/rest/v1/`)) {
      if (postgrest401Left > 0) { postgrest401Left -= 1; return reply(401, { message: "jwt expired" }); }
      const author = bearerAuthor(init);
      const path = u.slice(`${SUPA}/rest/v1/`.length);
      if (path.startsWith("revisions?") && (init.method ?? "GET") === "GET") {
        const authorFilter = new URL(u).searchParams.get("author_id")?.replace("eq.", "");
        return reply(200, revisions.filter((r) => r.author_id === authorFilter));
      }
      if (path === "revisions" && init.method === "POST") {
        assert.equal(body.author_id, author, "author_id = porteur du jeton");
        const row = { id: `rev-${revisions.length + 1}`, status: "pending",
          article_id: null, slug: null, lang: body.lang, title: body.title,
          comment: body.comment, author_id: body.author_id };
        revisions.push(row);
        return reply(201, [row]);
      }
      if (path === "rpc/publish_revision") {
        const row = revisions.find((r) => r.id === body._id);
        row.status = "approved"; row.article_id = ARTICLE; row.slug = "les-volcans";
        return reply(200, { status: "published", published: true, article_id: ARTICLE,
          revision_id: row.id, slug: "les-volcans", lang: "fr" });
      }
      if (path.startsWith("articles?")) {
        const rev = revisions.find((r) => r.article_id === ARTICLE);
        return reply(200, [{ id: ARTICLE, title: DRAFT.title, slug: "les-volcans",
          status: "published", lang: "fr", author_id: rev?.author_id ?? null }]);
      }
      if (path.startsWith("favorites")) {
        if (init.method === "POST") return reply(201, [{ article_id: ARTICLE }]);
        return reply(200, [{ article_id: ARTICLE, articles: { id: ARTICLE, title: "T", slug: "s", lang: "fr" } }]);
      }
      if (path.startsWith("space_documents?")) {
        const q = new URL(u).searchParams;
        const userId = q.get("user_id")?.replace("eq.", "");
        assert.equal(userId, author, "documents filtrés sur le porteur");
        let rows = [...docs.values()].filter((d) => d.user_id === userId);
        if (q.get("space")) rows = rows.filter((d) => d.space === q.get("space").replace("eq.", ""));
        if (q.get("doc_key")) rows = rows.filter((d) => d.doc_key === q.get("doc_key").replace("eq.", ""));
        return reply(200, rows);
      }
      if (path === "rpc/space_doc_put") {
        const key = `${author}|${body.p_space}|${body.p_doc_key}`;
        const row = { user_id: author, space: body.p_space, doc_key: body.p_doc_key,
          payload: body.p_payload, version: body.p_base_version + 1,
          created_at: null, updated_at: null };
        docs.set(key, row);
        return reply(200, [row]);
      }
      if (path.startsWith("rpc/community_")) {
        const rpc = path.slice(4);
        if (rpc === "community_addons_catalog") {
          return reply(200, { total: addons.size,
            addons: [...addons.values()].map((a) => ({ ...a, installed: a.installedBy.has(author) })) });
        }
        if (rpc === "community_addon_publish") {
          const id = `addon-${addons.size + 1}`;
          const row = { addon_id: id, kind: body.p_kind, title: body.p_title,
            status: "published", author, installedBy: new Set(), published: true };
          addons.set(id, row);
          return reply(200, [row]);
        }
        if (rpc === "community_addon_withdraw") {
          const row = addons.get(body.p_addon_id);
          if (!row || row.author !== author) return reply(403, { message: "not author" });
          row.published = false; row.status = "withdrawn";
          return reply(200, [{ published: false, status: "withdrawn" }]);
        }
        return reply(200, [{ installed: true }]);
      }
      return reply(404, {});
    }
    return reply(404, {});
  };
  return { fetchImpl, calls, revisions, docs, addons, mints: () => mintCount };
}

function setup(backendOpts = {}, resolverOpts = {}) {
  const backend = fakeBackend(backendOpts);
  let clock = Date.now();
  const resolver = createWikiSessionResolver({
    fetchImpl: backend.fetchImpl, chatBase: CHAT, wikiBase: WIKI,
    supabaseUrl: SUPA, publishableKey: "sb_publishable_test",
    bridgeSecret: BRIDGE_SECRET, now: () => clock, ...resolverOpts,
  });
  const wikiWrite = { supabaseUrl: SUPA, publishableKey: "sb_publishable_test",
    wikiSessions: resolver, wikiSessionMode: "per_user",
    wikiLink: { // opérateur lié : ne doit JAMAIS servir en per_user
      async resolveAccessToken() {
        throw new Error("opérateur utilisé en per_user !");
      },
      async status() { return { linked: true, generation: 7 }; },
    } };
  const ctx = (subject, scopes = ["quantum:wiki:write", "quantum:ecosystem:read"]) => ({
    fetchImpl: backend.fetchImpl, skillsIndex: [], chatBase: CHAT,
    now: () => clock, subject, scopes, authTime: 1000,
    wikiWrite, wikiSessions: resolver, wikiSessionMode: "per_user",
    bridgeSecret: BRIDGE_SECRET,
  });
  return { backend, resolver, ctx, advance: (ms) => { clock += ms; } };
}

test("isolation publication A/B : même contenu, deux auteurs, dédup par auteur", async () => {
  const { backend, ctx } = setup();
  const ra = await runTool("wiki.article_publish", DRAFT, ctx("sub-A"));
  assert.equal(ra.status, "published");
  assert.equal(ra.author_id, WIKI_A);
  assert.equal(ra.identity_source, "per_user");
  const rb = await runTool("wiki.article_publish", DRAFT, ctx("sub-B"));
  assert.equal(rb.status, "published");
  assert.equal(rb.author_id, WIKI_B);
  assert.equal(rb.deduplicated, false);
  const ra2 = await runTool("wiki.article_publish", DRAFT, ctx("sub-A"));
  assert.equal(ra2.deduplicated, true);
  assert.equal(backend.revisions.length, 2);
  assert.deepEqual(backend.revisions.map((r) => r.author_id), [WIKI_A, WIKI_B]);
});

test("non-lié : wiki_not_linked honnête, aucun PostgREST, opérateur jamais appelé", async () => {
  const { backend, ctx } = setup({ linked: { "sub-A": WIKI_A } });
  await assert.rejects(runTool("wiki.article_publish", DRAFT, ctx("sub-C")),
    (e) => e.code === "wiki_not_linked" && /Continuer avec Quantum/.test(e.message));
  assert.equal(backend.calls.filter((c) => c.url.includes("/rest/v1/")).length, 0);
  // cache négatif : 2e appel sans nouveau mint
  const mintsBefore = backend.calls.filter((c) => c.url.includes("wiki-session")).length;
  await assert.rejects(runTool("wiki.article_publish", DRAFT, ctx("sub-C")),
    (e) => e.code === "wiki_not_linked");
  assert.equal(backend.calls.filter((c) => c.url.includes("wiki-session")).length, mintsBefore);
});

test("cache : 1 mint par sujet+besoin, read et write séparés, expiration = re-mint", async () => {
  const { backend, resolver, advance } = setup();
  const a = { subject: "sub-A", scopes: ["quantum:wiki:write"], authTime: 1000 };
  await resolver.resolveAccessToken(a, "write");
  await resolver.resolveAccessToken(a, "write");
  assert.equal(backend.mints(), 1);
  await resolver.resolveAccessToken(a, "read");
  assert.equal(backend.mints(), 2);
  advance(31 * 60 * 1000); // au-delà du cache 30 min
  await resolver.resolveAccessToken(a, "write");
  assert.equal(backend.mints(), 3);
  // nonce différent à chaque mint
  const nonces = backend.calls.filter((c) => c.url.includes("wiki-session")).map((c) => c.body.nonce);
  assert.equal(new Set(nonces).size, nonces.length);
});

test("single-flight : 10 appels concurrents = 1 mint", async () => {
  const { backend, resolver } = setup();
  const a = { subject: "sub-A", scopes: ["quantum:wiki:write"], authTime: 1000 };
  const results = await Promise.all(
    Array.from({ length: 10 }, () => resolver.resolveAccessToken(a, "write")));
  assert.equal(backend.mints(), 1);
  assert.ok(results.every((r) => r.authorId === WIKI_A));
});

test("révocation : purge sujet, révocation pendant mint, purgeAll", async () => {
  const { backend, resolver } = setup();
  const a = { subject: "sub-A", scopes: ["quantum:wiki:write"], authTime: 1000 };
  const b = { subject: "sub-B", scopes: ["quantum:wiki:write"], authTime: 1000 };
  await resolver.resolveAccessToken(a, "write");
  await resolver.resolveAccessToken(b, "write");
  resolver.purgeSubject("sub-A");
  await resolver.resolveAccessToken(a, "write"); // re-mint
  await resolver.resolveAccessToken(b, "write"); // cache intact
  assert.equal(backend.mints(), 3);
  resolver.purgeAll();
  await resolver.resolveAccessToken(b, "write");
  assert.equal(backend.mints(), 4);

  // Révocation pendant un mint en vol : jeton ni caché ni rendu.
  let release;
  const gate = new Promise((r) => { release = r; });
  const slow = setup({ delayWikiSession: gate });
  const pending = slow.resolver.resolveAccessToken(a, "write");
  slow.resolver.purgeSubject("sub-A");
  release();
  await assert.rejects(pending, (e) => e.code === "wiki_link_revoked");
  assert.equal(slow.resolver.peek(a, "write"), null);
});

test("scopes et jetons invalides : fail-closed, rien en cache", async () => {
  const bad = setup({ badScopes: true });
  await assert.rejects(
    bad.resolver.resolveAccessToken({ subject: "sub-A", scopes: ["quantum:wiki:write"] }, "write"),
    (e) => e.code === "wiki_session_invalid");
  const expired = setup({ expiredToken: true });
  await assert.rejects(
    expired.resolver.resolveAccessToken({ subject: "sub-A", scopes: ["quantum:wiki:write"] }, "write"),
    (e) => e.code === "wiki_session_invalid");
  // read seul ne mint jamais write
  const { resolver } = setup();
  await assert.rejects(
    resolver.resolveAccessToken({ subject: "sub-A", scopes: ["quantum:wiki:read"] }, "write"),
    (e) => e.code === "wiki_forbidden");
  await assert.rejects(
    resolver.resolveAccessToken({ subject: "", scopes: ["quantum:wiki:write"] }, "write"),
    (e) => e.code === "wiki_account_not_linked");
});

test("erreurs amont typées, aucun secret/assertion dans les messages", async () => {
  const cases = [
    [{ wikiError: () => ({ status: 403, error: "link_revoked" }) }, "wiki_link_revoked"],
    [{ wikiError: () => ({ status: 403, error: "banned" }) }, "wiki_forbidden"],
    [{ wikiError: () => ({ status: 401, error: "assertion_replayed" }) }, "wiki_session_rejected"],
    [{ wikiError: () => ({ status: 429, error: "rate_limited" }) }, "wiki_rate_limited"],
    [{ wikiError: () => ({ status: 503, error: "unavailable" }) }, "wiki_upstream_unavailable"],
    [{ chatError: { status: 404, code: "NOT_FOUND" } }, "wiki_session_not_deployed"],
  ];
  for (const [opts, code] of cases) {
    const { resolver } = setup(opts);
    await assert.rejects(
      resolver.resolveAccessToken({ subject: "sub-A", scopes: ["quantum:wiki:write"] }, "write"),
      (e) => e instanceof WikiSessionError && e.code === code &&
        !/assert-|nonce|Bearer/.test(e.message), code);
  }
});

test("401 PostgREST : invalidation, appel suivant re-mint", async () => {
  const { backend, ctx } = setup({ postgrest401Once: true });
  await assert.rejects(runTool("wiki.favorites_list", {}, ctx("sub-A")),
    (e) => e.code === "wiki_auth_expired");
  const mints = backend.mints();
  const r = await runTool("wiki.favorites_list", {}, ctx("sub-A"));
  assert.ok(Array.isArray(r.favorites ?? r.items ?? []));
  assert.equal(backend.mints(), mints + 1);
});

test("documents spaces A/B isolés + cli.run sous le bon sujet", async () => {
  const { ctx } = setup();
  const writeArgs = { space: "office", doc_key: "notes", payload: { text: "A" }, base_version: 0 };
  const pending = await runTool("wiki.space_documents_write", writeArgs, ctx("sub-A"));
  assert.equal(pending.status, "approval_pending");
  const written = await runTool("wiki.space_documents_write",
    { ...writeArgs, approved: true, approval_hash: pending.approval_hash }, ctx("sub-A"));
  assert.equal(written.status, "written");
  const listB = await runTool("wiki.space_documents_list", {}, ctx("sub-B"));
  assert.equal(listB.total, 0);
  await assert.rejects(
    runTool("wiki.space_documents_read", { space: "office", doc_key: "notes" }, ctx("sub-B")),
    (e) => e.code === "document_not_found");
  // cli.run : même sujet, publication sous B
  const cli = await runTool("cli.run",
    { command: "quantum wiki article-publish", arguments: DRAFT }, ctx("sub-B"));
  assert.equal(cli.result.author_id, WIKI_B);
});

test("community Wiki : publish sous A, withdraw par B refusé, catalog non-lié = anon", async () => {
  const { backend, ctx } = setup({ linked: { "sub-A": WIKI_A, "sub-B": WIKI_B } });
  const draftArgs = { kind: "feature", title: "Effet test",
    summary: "Résumé exact à approuver.",
    content: { format: "markdown", body: "Contenu déclaratif exact." },
    idempotency_key: "test-key-1234" };
  const pending = await runTool("wiki.community_publish", draftArgs, ctx("sub-A"));
  assert.equal(pending.status, "approval_pending");
  const published = await runTool("wiki.community_publish",
    { ...draftArgs, approved: true, approval_hash: pending.approval_hash }, ctx("sub-A"));
  assert.equal(published.status, "published");
  await assert.rejects(
    runTool("wiki.community_withdraw", { addon_id: published.addon_id, approved: true }, ctx("sub-B")),
    (e) => typeof e.code === "string");
  // Catalogue par un non-lié : anon publishable, jamais opérateur.
  const catalog = await runTool("wiki.community_catalog", {}, ctx("sub-C"));
  assert.equal(catalog.total, 1);
  const catalogCall = backend.calls.filter((c) => c.url.includes("community_addons_catalog")).at(-1);
  assert.equal(catalogCall.headers.authorization, "Bearer sb_publishable_test");
  // Écriture par un non-lié : wiki_not_linked avec hint Continuer avec Quantum.
  const pendingC = await runTool("wiki.community_publish",
    { ...draftArgs, idempotency_key: "test-key-5678" }, ctx("sub-C"));
  await assert.rejects(
    runTool("wiki.community_publish",
      { ...draftArgs, idempotency_key: "test-key-5678", approved: true,
        approval_hash: pendingC.approval_hash }, ctx("sub-C")),
    (e) => e.code === "wiki_not_linked" && /Continuer avec Quantum/.test(e.hint ?? ""));
});

test("whoami per-user : lié / non lié / opérateur seul voit operator_link", async () => {
  const { ctx } = setup({ linked: { "sub-A": WIKI_A } });
  const scopes = ["quantum:wiki:read", "quantum:ecosystem:read"];
  const a = await runTool("ecosystem.whoami", {}, ctx("sub-A", scopes));
  assert.equal(a.linked_services.wiki_ai.linked, true);
  assert.equal(a.linked_services.wiki_ai.wiki_user_id, WIKI_A);
  assert.equal(a.linked_services.wiki_ai.link_scope, "per_user_quantum_account");
  assert.equal(a.linked_services.wiki_ai.operator_link, undefined);
  assert.ok(!JSON.stringify(a).includes("Bearer"));
  const c = await runTool("ecosystem.whoami", {}, ctx("sub-C", scopes));
  assert.equal(c.linked_services.wiki_ai.linked, false);
  assert.equal(c.linked_services.wiki_ai.status_known, true);
  const opCtx = { ...ctx("sub-A", scopes), wikiOperatorAllowed: true };
  const op = await runTool("ecosystem.whoami", {}, opCtx);
  assert.equal(op.linked_services.wiki_ai.operator_link.linked, true);
});

test("break-glass : seulement sujet listé, source visible, défaut aucun repli", async () => {
  const backend = fakeBackend({ linked: {} });
  const resolver = createWikiSessionResolver({
    fetchImpl: backend.fetchImpl, chatBase: CHAT, wikiBase: WIKI,
    supabaseUrl: SUPA, publishableKey: "sb_publishable_test",
    bridgeSecret: BRIDGE_SECRET,
    operatorFallback: { subjects: new Set(["sub-OP"]),
      resolve: async () => ({ url: SUPA, key: "sb_publishable_test",
        accessToken: jwtFor(WIKI_OP, Math.floor(Date.now() / 1000) + 3600),
        authorId: WIKI_OP }) },
  });
  const auth = await resolver.resolveAccessToken(
    { subject: "sub-OP", scopes: ["quantum:wiki:write"] }, "write");
  assert.equal(auth.source, "operator_fallback");
  assert.equal(auth.authorId, WIKI_OP);
  await assert.rejects(
    resolver.resolveAccessToken({ subject: "sub-A", scopes: ["quantum:wiki:write"] }, "write"),
    (e) => e.code === "wiki_not_linked");
});

test("app: mode Wiki par défaut per_user exposé en health, operator/off explicites", async () => {
  const { createApp } = await import("../src/app.js");
  const mk = (opts) => createApp({ secret: "test-secret-0123456789-0123456789-abcd", baseUrl: "https://quantum-mcp.example", fetchImpl: async () => { throw new Error("no fetch"); }, skillsIndex: [], ...opts });
  for (const [opts, mode] of [[{}, "per_user"], [{ wikiSessionMode: "operator" }, "operator"], [{ wikiSessionMode: "off" }, "off"], [{ wikiSessionMode: "nimporte" }, "per_user"]]) {
    const res = await mk(opts).handle({ method: "GET", url: "/healthz", headers: { host: "quantum-mcp.example", "x-forwarded-proto": "https" } });
    assert.equal(JSON.parse(res.body).wiki_session_mode, mode);
  }
});
