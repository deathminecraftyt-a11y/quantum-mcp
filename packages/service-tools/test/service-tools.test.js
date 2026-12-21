import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { createServiceTools, registerServiceTools, SCOPES, WRITE_SCOPES, FULL_SCOPE, SCOPE_LABELS, scopeGrants } from "../src/index.js";
import { createGatewayServer } from "../../gateway/src/index.js";

const ALL_SCOPES = Object.values(SCOPES);
const ctx = (scopes = ALL_SCOPES, subject = "nlox") => ({ subject, scopes });

function fakeResponse(body, { status = 200, url = "", contentType = "application/json" } = {}) {
  const buf = Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
  return {
    ok: status >= 200 && status < 300,
    status,
    url,
    headers: { get: (k) => (k === "content-length" ? String(buf.length) : contentType) },
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
  };
}

function fakeFetch(routes, calls = []) {
  return async (url) => {
    calls.push(String(url));
    for (const [needle, reply] of routes) {
      if (String(url).includes(needle)) {
        return typeof reply === "function" ? reply(String(url)) : fakeResponse(reply.body, { ...reply, url: String(url) });
      }
    }
    return fakeResponse({ message: "not found" }, { status: 404, url: String(url) });
  };
}

async function hubFixture() {
  const dir = await mkdtemp(path.join(tmpdir(), "quantum-hub-"));
  await mkdir(path.join(dir, "skills", "demo"), { recursive: true });
  await mkdir(path.join(dir, "agents"), { recursive: true });
  await mkdir(path.join(dir, "commands"), { recursive: true });
  await writeFile(path.join(dir, "skills", "demo", "SKILL.md"),
    "---\nname: demo-skill\ndescription: Skill de démonstration\n---\n# Demo\nContenu.\n");
  await writeFile(path.join(dir, "agents", "revue.md"), "---\nname: revue\ndescription: Agent revue\n---\n");
  await writeFile(path.join(dir, "commands", "go.md"), "# go\n");
  await writeFile(path.join(dir, "secret.txt"), "ne doit jamais sortir");
  return dir;
}

const RELEASE = {
  tag_name: "v1.2.3", name: "Quantum 1.2.3", published_at: "2026-12-20T00:00:00Z",
  prerelease: false, draft: false,
  html_url: "https://github.com/deathminecraftyt-a11y/Quantum-Releases/releases/tag/v1.2.3",
  assets: [{ name: "Quantum-1.2.3.apk", size: 123, download_count: 4, digest: "sha256:abc",
    browser_download_url: "https://github.com/deathminecraftyt-a11y/Quantum-Releases/releases/download/v1.2.3/Quantum-1.2.3.apk" }],
};

function routes() {
  return [
    ["/releases/latest", { body: RELEASE }],
    ["/releases?per_page=", { body: [RELEASE, { ...RELEASE, tag_name: "draft", draft: true }] }],
    ["quantum-chat-8wlu.onrender.com/api/config", { body: { appTitle: "Quantum", registrationEnabled: false, emailLoginEnabled: true, turnstileSiteKey: "NE-PAS-EXPOSER" } }],
    ["quantum-chat-8wlu.onrender.com/api/models", { body: { message: "No auth token" }, status: 401 }],
    ["wiki-ai.lovable.app/sitemap.xml", { body: `<?xml version="1.0"?><urlset><url><loc>https://wiki-ai.lovable.app/</loc></url><url><loc>https://wiki-ai.lovable.app/wiki/fr</loc></url><url><loc>https://evil.example/x</loc></url></urlset>` }],
    ["wiki-ai.lovable.app/wiki/fr", { body: `<html><head><title>Wiki FR</title><meta name="description" content="Encyclopédie"></head><body><script>alert(1)</script><p>Bonjour &amp; bienvenue</p></body></html>` }],
    ["wiki-ai.lovable.app/", { body: `<html><head><title>Wiki AI</title></head><body>Accueil</body></html>` }],
  ];
}

async function makeTools(extra = {}) {
  const journal = [];
  const calls = [];
  const tools = await createServiceTools({
    hubDir: await hubFixture(),
    fetchImpl: fakeFetch(routes(), calls),
    journal: { record: (e) => journal.push(e) },
    ...extra,
  });
  return { tools, journal, calls, byName: Object.fromEntries(tools.map((t) => [t.name, t])) };
}

test("outils namespacés lecture seule avec scopes par service", async () => {
  const { tools } = await makeTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    "chat.models_list", "chat.status",
    "hub.agents_list", "hub.commands_list", "hub.skill_read", "hub.skills_search",
    "releases.download_link", "releases.latest", "releases.list",
    "wiki.page_read", "wiki.search", "wiki.status",
  ]);
  for (const tool of tools) {
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(tool.annotations.destructiveHint, false);
    assert.equal(tool.metadata.risk, "read");
    assert.deepEqual(tool.requiredScopes, [SCOPES[tool.name.split(".")[0]]]);
  }
  // Sans compte lié : pas d'outils conversations exposés.
  assert.ok(!tools.some((t) => t.name.startsWith("chat.conversations")));
});

test("hub : recherche, agents, commandes, lecture + anti-traversée", async () => {
  const { byName } = await makeTools();
  const found = await byName["hub.skills_search"].handler({ query: "demo" }, ctx());
  assert.equal(found.total, 1);
  assert.equal(found.skills[0].name, "demo-skill");
  assert.equal((await byName["hub.agents_list"].handler({}, ctx())).total, 1);
  assert.equal((await byName["hub.commands_list"].handler({}, ctx())).total, 1);
  const read = await byName["hub.skill_read"].handler({ path: "demo-skill" }, ctx());
  assert.match(read.content, /Contenu/);
  assert.equal(read.untrustedContent, true);
  await assert.rejects(byName["hub.skill_read"].handler({ path: "../secret.txt" }, ctx()),
    (e) => e.code === "INVALID_ARGUMENT");
  await assert.rejects(byName["hub.skill_read"].handler({ path: "secret.txt" }, ctx()),
    (e) => e.code === "INVALID_ARGUMENT");
});

test("releases : liste sans brouillons, latest, lien asset validé", async () => {
  const { byName } = await makeTools();
  const list = await byName["releases.list"].handler({ limit: 5 }, ctx());
  assert.equal(list.releases.length, 1);
  assert.equal(list.releases[0].tag, "v1.2.3");
  const link = await byName["releases.download_link"].handler({ asset: ".apk" }, ctx());
  assert.match(link.downloadUrl, /^https:\/\/github\.com\/.+\/releases\/download\//);
  await assert.rejects(byName["releases.download_link"].handler({ asset: "absent.exe" }, ctx()),
    (e) => e.code === "NOT_FOUND" && e.details.available.length === 1);
});

test("chat : status assaini, modèles en repli catalogue honnête sur 401 amont", async () => {
  const { byName } = await makeTools();
  const status = await byName["chat.status"].handler({}, ctx());
  assert.equal(status.config.registrationEnabled, false);
  assert.ok(!JSON.stringify(status).includes("NE-PAS-EXPOSER"));
  // Bug 2026-12-21 : /api/models sans auth -> 401 « No auth token » en live.
  // Plus d'erreur opaque : catalogue maison statique, explicitement signalé.
  const models = await byName["chat.models_list"].handler({}, ctx());
  assert.equal(models.source, "static_catalogue_fallback");
  assert.equal(models.upstream_available, false);
  assert.deepEqual(models.upstream_error, { code: "AUTH_REQUIRED", http_status: 401 });
  assert.deepEqual(models.models.map((m) => m.model), ["nano", "zenith-4.2", "k3-pro", "ultra", "astra"]);
  assert.ok(models.models.every((m) => m.quantum_model === m.model && m.model_kind === "quantum_catalogue"));
  assert.match(models.note, /pas la liste amont/);
});

test("chat compte lié : conversations via fetcher hôte, aucun secret ici", async () => {
  const seen = [];
  const { byName } = await makeTools({
    chatAuthenticatedFetch: async (p) => {
      seen.push(p);
      if (p.startsWith("/api/convos?")) return { conversations: [{ conversationId: "c1", title: "Salut", model: "zenith", user: "secret-user" }] };
      if (p === "/api/convos/c1") return { conversationId: "c1", title: "Salut", model: "zenith" };
      if (p === "/api/messages/c1") return [{ isCreatedByUser: true, text: "Bonjour" }];
      if (p === "/api/models") return { openrouter: ["modele-a"] };
      throw new Error("unexpected " + p);
    },
  });
  assert.ok(byName["chat.conversations_list"]);
  const list = await byName["chat.conversations_list"].handler({}, ctx());
  assert.equal(list.conversations[0].id, "c1");
  assert.ok(!JSON.stringify(list).includes("secret-user"));
  const read = await byName["chat.conversation_read"].handler({ id: "c1" }, ctx());
  assert.equal(read.messages[0].text, "Bonjour");
  assert.equal(read.untrustedContent, true);
  // "zenith" n'est pas un id maison : aucun alias inventé.
  assert.equal(list.conversations[0].model, null);
  assert.equal(list.conversations[0].upstream_model, "zenith");
  assert.equal(list.conversations[0].model_kind, "upstream_provider");
  const live = await byName["chat.models_list"].handler({}, ctx());
  assert.equal(live.total, 1);
  assert.equal(live.source, "quantum_chat_api");
  assert.equal(live.upstream_available, true);
  assert.equal(live.models[0].quantum_model, null);
  assert.equal(live.models[0].model_kind, "upstream_provider");
  await assert.rejects(byName["chat.conversation_read"].handler({ id: "../etc" }, ctx()),
    (e) => e.code === "INVALID_ARGUMENT");
});

test("wiki : sitemap même origine, recherche, page assainie", async () => {
  const { byName } = await makeTools();
  const search = await byName["wiki.search"].handler({ query: "wiki fr" }, ctx());
  assert.deepEqual(search.pages.map((p) => p.path), ["/wiki/fr"]);
  const page = await byName["wiki.page_read"].handler({ path: "/wiki/fr" }, ctx());
  assert.equal(page.title, "Wiki FR");
  assert.match(page.text, /Bonjour & bienvenue/);
  assert.ok(!page.text.includes("alert"));
  await assert.rejects(byName["wiki.page_read"].handler({ path: "//evil.example/x" }, ctx()),
    (e) => e.code === "INVALID_ARGUMENT" || e.code === "UPSTREAM_ERROR");
  await assert.rejects(byName["wiki.page_read"].handler({ path: "/../secret" }, ctx()),
    (e) => e.code === "INVALID_ARGUMENT");
});

test("wiki.search : articles publiés via index /wiki/fr+/wiki/en (sitemap sans articles)", async () => {
  // Régression 2026-12-21 : le sitemap public ne liste que 16 pages
  // statiques, wiki.search rendait 0 pour « quantum »/« test » alors que
  // les articles publiés existent sur les index SSR /wiki/fr et /wiki/en.
  const card = (path, title) =>
    `<a class="group" href="${path}"><div><h3 class="t">${title}</h3></div><p>Extrait</p></a>`;
  const wikiRoutes = (indexes) => [
    ["wiki-ai.lovable.app/sitemap.xml", { body: `<?xml version="1.0"?><urlset><url><loc>https://wiki-ai.lovable.app/</loc></url><url><loc>https://wiki-ai.lovable.app/encyclopedia</loc></url><url><loc>https://wiki-ai.lovable.app/wiki/fr</loc></url></urlset>` }],
    ...indexes,
  ];
  const makeSearch = async (indexes) => {
    const tools = await createServiceTools({
      hubDir: false, chatBaseUrl: false, releasesRepo: false, rateLimit: false,
      fetchImpl: fakeFetch(wikiRoutes(indexes)),
    });
    return tools.find((t) => t.name === "wiki.search").handler;
  };
  const search = await makeSearch([
    ["wiki-ai.lovable.app/wiki/fr", { body: `<html><body>${card("/wiki/fr/mecanique-quantique", "Mécanique quantique")}${card("/wiki/fr/test-mcp-quantum-publication-directe-2026-12-20-22h56", "Test MCP Quantum — publication directe")}${card("/wiki/fr/mecanique-quantique", "Doublon")}</body></html>` }],
    ["wiki-ai.lovable.app/wiki/en", { body: `<html><body>${card("/wiki/en/quantum-mechanics", "Quantum mechanics")}</body></html>` }],
  ]);
  const quantum = await search({ query: "quantum" }, ctx());
  // Tri pertinence : début de titre (« Quantum mechanics ») avant titre
  // contenant (« Test MCP Quantum … »), quel que soit l'ordre des index.
  assert.equal(quantum.sort, "relevance");
  assert.deepEqual(quantum.pages.map((p) => p.path), [
    "/wiki/en/quantum-mechanics",
    "/wiki/fr/test-mcp-quantum-publication-directe-2026-12-20-22h56",
  ]);
  assert.deepEqual(quantum.pages.map((p) => [p.kind, p.relevance]),
    [["article", "title_prefix"], ["article", "title_contains"]]);
  assert.equal(quantum.pages[1].title, "Test MCP Quantum — publication directe");
  assert.equal((await search({ query: "test" }, ctx())).total, 1);
  // Insensible aux accents, sur le titre comme sur le slug.
  assert.deepEqual((await search({ query: "mecanique quantique" }, ctx())).pages.map((p) => p.path),
    ["/wiki/fr/mecanique-quantique"]);
  // Pages statiques du sitemap toujours trouvables, doublons fusionnés.
  assert.deepEqual((await search({ query: "encyclopedia" }, ctx())).pages.map((p) => p.path),
    ["/encyclopedia"]);
  const all = await search({ query: "", limit: 100 }, ctx());
  assert.equal(all.total, 6); // 3 articles + /, /encyclopedia, /wiki/fr
  // Index injoignables : repli sitemap seul, pas d'erreur ni de faux article.
  const sitemapOnly = await makeSearch([]);
  assert.equal((await sitemapOnly({ query: "quantum" }, ctx())).total, 0);
  assert.equal((await sitemapOnly({ query: "encyclopedia" }, ctx())).total, 1);
  // Aucune source ne répond : erreur amont typée (jamais un faux 0).
  const dead = await createServiceTools({
    hubDir: false, chatBaseUrl: false, releasesRepo: false, rateLimit: false,
    fetchImpl: fakeFetch([]),
  });
  await assert.rejects(
    dead.find((t) => t.name === "wiki.search").handler({ query: "quantum" }, ctx()),
    (e) => e.code === "NOT_FOUND");
});

test("wiki.search : tri pertinence déterministe exact>début>contient>slug, article>statique, alpha fr", async () => {
  const card = (path, title) =>
    `<a class="group" href="${path}"><div><h3 class="t">${title}</h3></div><p>Extrait</p></a>`;
  // Ordre d'index volontairement inverse du tri attendu.
  const fr = [
    card("/wiki/fr/les-volcans", "Les volcans du monde"),          // slug sans volcan? titre contient
    card("/wiki/fr/volcanologie", "Autre sujet"),                  // slug
    card("/wiki/fr/un-volcan-endormi", "Un volcan endormi"),       // titre contient
    card("/wiki/fr/volcans-actifs", "Volcans actifs"),             // début (phrase "volcan" préfixe)
    card("/wiki/fr/volcan", "Volcan"),                             // exact
    card("/wiki/fr/zoo-volcan", "Zoo volcan"),                     // contient, alpha après Un
    card("/wiki/fr/ecole-volcan", "École volcan"),                 // contient, alpha fr avant Un/Zoo
  ].join("");
  const tools = await createServiceTools({
    hubDir: false, chatBaseUrl: false, releasesRepo: false, rateLimit: false,
    fetchImpl: fakeFetch([
      ["wiki-ai.lovable.app/sitemap.xml", { body: `<?xml version="1.0"?><urlset><url><loc>https://wiki-ai.lovable.app/volcan</loc></url><url><loc>https://wiki-ai.lovable.app/encyclopedia</loc></url></urlset>` }],
      ["wiki-ai.lovable.app/wiki/fr", { body: `<html><body>${fr}</body></html>` }],
      ["wiki-ai.lovable.app/wiki/en", { body: "<html><body></body></html>" }],
    ]),
  });
  const search = tools.find((t) => t.name === "wiki.search").handler;
  const r = await search({ query: "volcan", limit: 100 }, ctx());
  assert.equal(r.sort, "relevance");
  assert.deepEqual(r.pages.map((p) => [p.path, p.kind, p.relevance]), [
    ["/wiki/fr/volcan", "article", "title_exact"],
    ["/wiki/fr/volcans-actifs", "article", "title_prefix"],
    ["/wiki/fr/ecole-volcan", "article", "title_contains"],
    ["/wiki/fr/les-volcans", "article", "title_contains"],
    ["/wiki/fr/un-volcan-endormi", "article", "title_contains"],
    ["/wiki/fr/zoo-volcan", "article", "title_contains"],
    ["/wiki/fr/volcanologie", "article", "slug"],
    ["/volcan", "page", "slug"],
  ]);
  // Requête vide : articles d'abord, alpha fr, relevance=all.
  const all = await search({ query: "", limit: 100 }, ctx());
  assert.ok(all.pages.slice(0, 7).every((p) => p.kind === "article" && p.relevance === "all"));
  assert.ok(all.pages.slice(7).every((p) => p.kind === "page"));
  assert.equal(all.pages[0].title, "Autre sujet");
});

test("scope refusé, journal sans arguments, rate-limit", async () => {
  const { byName, journal } = await makeTools({ rateLimit: { windowMs: 60_000, max: 2 } });
  await assert.rejects(byName["hub.skills_search"].handler({ query: "requete-privee" }, ctx([])),
    (e) => e.code === "FORBIDDEN_SCOPE");
  await byName["wiki.status"].handler({}, ctx());
  await byName["wiki.status"].handler({}, ctx());
  await assert.rejects(byName["wiki.status"].handler({}, ctx()), (e) => e.code === "RATE_LIMITED");
  assert.ok(journal.length >= 4);
  assert.ok(!JSON.stringify(journal).includes("requete-privee"));
  assert.deepEqual(journal.map((j) => j.outcome), ["forbidden", "ok", "ok", "rate_limited"]);
});

test("wildcard quantum:hub:* accepté, autre service refusé", async () => {
  const { byName } = await makeTools();
  assert.ok(await byName["hub.agents_list"].handler({}, ctx(["quantum:hub:*"])));
  await assert.rejects(byName["wiki.status"].handler({}, ctx(["quantum:hub:*"])),
    (e) => e.code === "FORBIDDEN_SCOPE");
});

test("sources invalides refusées : http public, secret dans URL", async () => {
  await assert.rejects(createServiceTools({ hubDir: false, chatBaseUrl: "http://example.com" }),
    (e) => e.code === "INVALID_ARGUMENT");
  await assert.rejects(createServiceTools({ hubDir: false, wikiBaseUrl: "https://example.com/?token=abc" }),
    (e) => e.code === "INVALID_ARGUMENT");
});

test("intégration passerelle : tools/list filtré par scope + tools/call réel", async () => {
  const journal = [];
  const tools = await createServiceTools({
    hubDir: await hubFixture(),
    fetchImpl: fakeFetch(routes()),
    journal: { record: (e) => journal.push(e) },
  });
  const gateway = createGatewayServer({
    tools,
    tokens: { "jeton-test": { subject: "nlox", scopes: ["quantum:releases:read"] } },
  });
  const address = await gateway.listen(0, "127.0.0.1");
  try {
    const call = async (method, params) => {
      const res = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer jeton-test" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      return res.json();
    };
    const listed = await call("tools/list", {});
    assert.deepEqual(listed.result.tools.map((t) => t.name).sort(),
      ["releases.download_link", "releases.latest", "releases.list"]);
    const result = await call("tools/call", { name: "releases.latest", arguments: {} });
    assert.equal(result.result.structuredContent.release.tag, "v1.2.3");
    const denied = await call("tools/call", { name: "wiki.status", arguments: {} });
    assert.equal(denied.error.code, -32003);
    assert.ok(journal.some((j) => j.tool === "releases.latest" && j.outcome === "ok"));
  } finally {
    await gateway.close();
  }
});

test("registre protocole : requiredScopes préservés à l'enregistrement", async () => {
  const proto = await import("../../protocol/src/index.js");
  const registry = proto.createRegistry();
  await registerServiceTools(registry, {
    hubDir: false, chatBaseUrl: false, wikiBaseUrl: false, fetchImpl: fakeFetch(routes()),
  });
  const listed = Object.fromEntries(registry.list().map((t) => [t.name, t]));
  assert.deepEqual(listed["releases.latest"].requiredScopes, ["quantum:releases:read"]);
  const result = await registry.call("releases.latest", {}, ctx(["quantum:releases:read"]));
  assert.equal(result.release.tag, "v1.2.3");
  await assert.rejects(registry.call("releases.latest", {}, ctx([])),
    (e) => e.code === "FORBIDDEN_SCOPE");
});

test("registerServiceTools branche dans un registre simple", async () => {
  const registered = [];
  const names = await registerServiceTools(
    { register: (t) => registered.push(t) },
    { hubDir: false, chatBaseUrl: false, wikiBaseUrl: false, fetchImpl: fakeFetch(routes()) },
  );
  assert.deepEqual(names.sort(), ["releases.download_link", "releases.latest", "releases.list"]);
  assert.equal(registered.length, 3);
});

test("write/full impliquent les outils lecture du service / de tous les services", async () => {
  assert.equal(WRITE_SCOPES.hub, "quantum:hub:write");
  assert.equal(FULL_SCOPE, "quantum:full");
  assert.match(SCOPE_LABELS["quantum:full"], /Accès complet Quantum/);
  assert.equal(scopeGrants("quantum:wiki:write", "quantum:wiki:read"), true);
  assert.equal(scopeGrants("quantum:wiki:write", "quantum:hub:read"), false);
  assert.equal(scopeGrants("quantum:full", "quantum:chat:write"), true);
  const { byName } = await makeTools();
  assert.ok(await byName["hub.agents_list"].handler({}, ctx(["quantum:hub:write"])));
  await assert.rejects(byName["wiki.status"].handler({}, ctx(["quantum:hub:write"])),
    (e) => e.code === "FORBIDDEN_SCOPE");
  assert.ok(await byName["wiki.status"].handler({}, ctx(["quantum:full"])));
  assert.ok(await byName["releases.latest"].handler({}, ctx(["quantum:releases:write"])));
});
