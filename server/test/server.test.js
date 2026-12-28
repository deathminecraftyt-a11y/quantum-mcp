import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { createApp } from "../src/app.js";

const SECRET = "test-secret-0123456789-0123456789-abcd";
const BRIDGE_SECRET = "bridge-secret-0123456789-0123456789-ef";
const BASE = "https://quantum-mcp.example";
const CHAT = "https://quantum-chat-8wlu.onrender.com";
const HEADERS = { host: "quantum-mcp.example", "x-forwarded-proto": "https" };
const REDIRECT = "https://client.example/callback";
const ALL_SCOPES = "quantum:hub:read quantum:releases:read quantum:chat:read";
const CATALOG_SCOPES =
  "quantum:hub:read quantum:releases:read quantum:chat:read quantum:wiki:read quantum:search:read quantum:ecosystem:read " +
  "quantum:hub:write quantum:releases:write quantum:chat:write quantum:wiki:write quantum:search:write " +
  "quantum:yourcut:read quantum:yourcut:write quantum:control:read quantum:control:write quantum:full";

const b64url = (b) => Buffer.from(b).toString("base64url");
function pkce() {
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}
const decodePayload = (token) => JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString());
function signLikeChat(payload, secret = BRIDGE_SECRET) {
  const body = b64url(JSON.stringify(payload));
  return `${body}.${b64url(createHmac("sha256", secret).update(body).digest())}`;
}

/** Mock upstream: GitHub releases + chat health. No login endpoint anymore. */
function mockFetch(calls = []) {
  return async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const u = String(url);
    const reply = (status, data) => ({
      ok: status >= 200 && status < 300, status, url: u,
      headers: { get: () => null },
      json: async () => data,
      text: async () => (typeof data === "string" ? data : JSON.stringify(data)),
      arrayBuffer: async () => Buffer.from(typeof data === "string" ? data : JSON.stringify(data)),
    });
    if (u.startsWith("https://api.github.com/repos/deathminecraftyt-a11y/Quantum-Releases/releases")) {
      return reply(200, [
        {
          tag_name: "v1.0.2",
          name: "Quantum Desktop 1.0.2",
          published_at: "2026-12-19T00:00:00Z",
          prerelease: false,
          html_url: "https://github.com/deathminecraftyt-a11y/Quantum-Releases/releases/tag/v1.0.2",
          assets: [{ name: "Quantum-Setup.exe", size: 123, browser_download_url: "https://example/dl" }],
        },
      ]);
    }
    if (u === `${CHAT}/health`) return reply(200, { status: "ok" });
    if (u === `${CHAT}/api/models`) return reply(200, { quantum: ["zenith-4.2"] });
    if (u === "https://wiki-ai.lovable.app/sitemap.xml") {
      return reply(200, "<urlset><url><loc>https://wiki-ai.lovable.app/</loc></url></urlset>");
    }
    if (u === "https://wiki-ai.lovable.app/") return reply(200, "<html><head><title>Wiki AI</title></head><body>Accueil</body></html>");
    throw new Error(`unexpected fetch: ${u}`);
  };
}

function makeApp(extra = {}) {
  const calls = [];
  const app = createApp({
    secret: SECRET,
    bridgeSecret: BRIDGE_SECRET,
    storeMemory: true,
    fetchImpl: mockFetch(calls),
    skillsIndex: [
      { name: "design-premium", description: "Les 8 règles de design", tags: ["design"] },
      { name: "root-cause-debugger", description: "Débogage par cause racine", tags: ["debug"] },
    ],
    ...extra,
  });
  return { app, calls };
}

const get = (app, path) => app.handle({ method: "GET", url: path, headers: HEADERS });
const postJson = (app, path, data, headers = {}) =>
  app.handle({ method: "POST", url: path, headers: { ...HEADERS, "content-type": "application/json", ...headers }, body: JSON.stringify(data) });
const postForm = (app, path, data) =>
  app.handle({
    method: "POST",
    url: path,
    headers: { ...HEADERS, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(data).toString(),
  });

async function register(app) {
  const res = await postJson(app, "/register", { redirect_uris: [REDIRECT], client_name: "Client Test" });
  assert.equal(res.status, 201);
  return JSON.parse(res.body).client_id;
}

function authorizeParams(clientId, challenge, scope) {
  return {
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "etat-123",
    ...(scope ? { scope } : {}),
  };
}

/** Simulate Quantum Chat consent: build the signed assertion it would POST. */
function chatAssertion(reqPayload, { decision = "allow", scopes, sub = "user-2", secret, overrides = {}, nowSec } = {}) {
  const iat = nowSec ?? Math.floor(Date.now() / 1000);
  return signLikeChat(
    {
      typ: "bridge_assertion",
      iss: "quantum-chat",
      aud: "quantum-mcp",
      sub,
      decision,
      scope: scopes ?? reqPayload.scope,
      client_id: reqPayload.client_id,
      redirect_uri: reqPayload.redirect_uri,
      state: reqPayload.state,
      code_challenge: reqPayload.code_challenge,
      code_challenge_method: "S256",
      resource: reqPayload.resource,
      callback: reqPayload.callback,
      req_jti: reqPayload.jti,
      iat,
      exp: iat + 120,
      jti: randomUUID(),
      ...overrides,
    },
    secret,
  );
}

/** GET /authorize -> signed bridge request for Quantum Chat. */
async function startAuthorize(app, { scope = ALL_SCOPES } = {}) {
  const clientId = await register(app);
  const { verifier, challenge } = pkce();
  const qs = new URLSearchParams(authorizeParams(clientId, challenge, scope)).toString();
  const res = await get(app, `/authorize?${qs}`);
  assert.equal(res.status, 302, res.body);
  const location = new URL(res.headers.location);
  assert.equal(`${location.origin}${location.pathname}`, `${CHAT}/api/mcp-bridge/consent`);
  const reqToken = location.searchParams.get("req");
  assert.ok(reqToken);
  return { clientId, verifier, challenge, reqToken, reqPayload: decodePayload(reqToken), location };
}

/** Full delegated flow up to tokens. */
async function fullFlow(app, { decision = "allow", scopes, sub, scope } = {}) {
  const started = await startAuthorize(app, { scope });
  const assertion = chatAssertion(started.reqPayload, { decision, scopes, sub });
  const callbackRes = await postForm(app, "/bridge/callback", { assertion });
  assert.equal(callbackRes.status, 302, callbackRes.body);
  const location = new URL(callbackRes.headers.location);
  assert.equal(location.origin + location.pathname, REDIRECT);
  assert.equal(location.searchParams.get("state"), "etat-123");
  const code = location.searchParams.get("code");
  assert.ok(code, location.toString());
  const tokenRes = await postForm(app, "/token", {
    grant_type: "authorization_code",
    code,
    client_id: started.clientId,
    redirect_uri: REDIRECT,
    code_verifier: started.verifier,
  });
  assert.equal(tokenRes.status, 200, tokenRes.body);
  return { tokens: JSON.parse(tokenRes.body), code, assertion, ...started };
}

const mcpCall = (app, token, method, params, id = 1) =>
  postJson(app, "/mcp", { jsonrpc: "2.0", id, method, params }, token ? { authorization: `Bearer ${token}` } : {});

test("well-known protected-resource et authorization-server", async () => {
  const { app } = makeApp();
  const pr = JSON.parse((await get(app, "/.well-known/oauth-protected-resource")).body);
  assert.equal(pr.resource, `${BASE}/mcp`);
  assert.deepEqual(pr.authorization_servers, [BASE]);
  assert.equal(pr.scopes_supported.join(" "), CATALOG_SCOPES);
  assert.match(pr.scope_labels["quantum:hub:write"], /Installer un skill du hub/);
  assert.match(pr.scope_labels["quantum:full"], /Accès complet Quantum/);
  const as = JSON.parse((await get(app, "/.well-known/oauth-authorization-server")).body);
  assert.equal(as.issuer, BASE);
  assert.equal(as.authorization_endpoint, `${BASE}/authorize`);
  assert.equal(as.token_endpoint, `${BASE}/token`);
  assert.equal(as.registration_endpoint, `${BASE}/register`);
  assert.deepEqual(as.code_challenge_methods_supported, ["S256"]);
  assert.equal(as.scopes_supported.join(" "), CATALOG_SCOPES);
  assert.match(as.scope_labels["quantum:wiki:write"], /Écrire dans Wiki-AI/);
});

test("DCR: client_id signé, redirect_uris validées", async () => {
  const { app } = makeApp();
  const clientId = await register(app);
  assert.ok(clientId.startsWith("qmcp_client_"));
  const bad = await postJson(app, "/register", { redirect_uris: ["http://evil.example/cb"] });
  assert.equal(bad.status, 400);
  const loopback = await postJson(app, "/register", { redirect_uris: ["http://localhost:8765/cb"] });
  assert.equal(loopback.status, 201);
  const native = await postJson(app, "/register", { redirect_uris: ["quantumsearch://oauth/callback"] });
  assert.equal(native.status, 201);
  for (const uri of [
    "quantumsearch://oauth/autre",
    "quantumsearch://evil/callback",
    "quantumsearch://oauth/callback?x=1",
    "quantumsearch://oauth/callback#fragment",
    "autreapp://oauth/callback",
  ]) {
    assert.equal((await postJson(app, "/register", { redirect_uris: [uri] })).status, 400, uri);
  }
});

test("authorize GET: redirection déléguée vers Quantum Chat, aucun mot de passe sur ce domaine", async () => {
  const { app } = makeApp();
  const { reqPayload, location } = await startAuthorize(app);
  assert.equal(reqPayload.typ, "bridge_request");
  assert.equal(reqPayload.aud, "quantum-chat");
  assert.equal(reqPayload.iss, BASE);
  assert.equal(reqPayload.callback, `${BASE}/bridge/callback`);
  assert.equal(reqPayload.redirect_uri, REDIRECT);
  // Consent extended to the whole catalogue even though the client only
  // asked for ALL_SCOPES; requested_scope preserves the client's ask.
  assert.equal(reqPayload.scope, CATALOG_SCOPES);
  assert.equal(reqPayload.requested_scope, ALL_SCOPES);
  assert.deepEqual(reqPayload.consent_scopes, CATALOG_SCOPES.split(" "));
  assert.match(reqPayload.scope_labels["quantum:chat:write"], /Écrire dans Quantum Chat/);
  assert.match(reqPayload.scope_labels["quantum:full"], /Accès complet/);
  assert.equal(reqPayload.state, "etat-123");
  assert.equal(reqPayload.exp - reqPayload.iat, 900);
  assert.ok(!("password" in reqPayload) && !("email" in reqPayload));
  assert.ok(!location.toString().includes("password"));

  const clientId = await register(app);
  const { challenge } = pkce();
  const evil = await get(app, `/authorize?${new URLSearchParams({ ...authorizeParams(clientId, challenge), redirect_uri: "https://evil.example/cb" })}`);
  assert.equal(evil.status, 400);
  const post = await postForm(app, "/authorize", { ...authorizeParams(clientId, challenge), action: "accept_all", email: "a@b.c", password: "x" });
  assert.equal(post.status, 405);
});

test("flux complet délégué: consentement Chat (mock), code 60s, PKCE, tokens, MCP tools", async () => {
  const { app, calls } = makeApp();
  const { tokens } = await fullFlow(app);
  assert.equal(tokens.token_type, "Bearer");
  assert.equal(tokens.expires_in, 900);
  assert.ok(tokens.refresh_token);
  assert.equal(tokens.scope, CATALOG_SCOPES); // « Tout accepter » = tout le catalogue proposé
  assert.ok(!calls.some((c) => c.url.includes("/api/auth/login")));
  const claims = decodePayload(tokens.access_token);
  assert.equal(claims.sub, "user-2");
  assert.ok(!("password" in claims));

  const init = JSON.parse((await mcpCall(app, tokens.access_token, "initialize", { protocolVersion: "2025-06-18" })).body);
  assert.equal(init.result.serverInfo.name, "quantum-mcp");
  // La directive serveur voyage dans initialize.instructions (canal
  // prévu par MCP), jamais dans un résultat d'outil.
  assert.equal(typeof init.result.instructions, "string");
  assert.match(init.result.instructions, /ecosystem\.guide/);
  assert.match(init.result.instructions, /avant tout autre outil/);
  const ping = JSON.parse((await mcpCall(app, tokens.access_token, "ping")).body);
  assert.deepEqual(ping.result, {});
  const list = JSON.parse((await mcpCall(app, tokens.access_token, "tools/list")).body);
  assert.deepEqual(list.result.tools.map((t) => t.name), ["hub.skills_search", "hub.skills_list", "hub.skills_read", "hub.skills_install", "releases.latest", "chat.status", "chat.models", "releases.list", "releases.download_link", "chat.models_list", "wiki.status", "wiki.search", "wiki.page_read", "chat.features", "chat.conversations_list", "chat.conversations_search", "chat.conversation_read", "chat.conversation_create", "chat.conversation_rename", "chat.conversation_archive", "chat.message_draft", "chat.message_send", "chat.image_generate", "chat.video_generate", "chat.image_status", "chat.video_status", "wiki.spaces_list", "wiki.space_read", "wiki.draft_propose", "wiki.article_publish", "wiki.draft_post", "wiki.draft_status", "wiki.comment_post", "wiki.favorite_add", "wiki.favorite_remove", "wiki.link_start", "wiki.article_read", "wiki.categories_list", "wiki.comments_list", "wiki.favorites_list", "wiki.quiz_get", "wiki.quiz_submit", "wiki.article_history", "wiki.media_list", "wiki.profile_read", "wiki.space_documents_list", "wiki.space_documents_read", "wiki.space_documents_write", "wiki.space_documents_delete", "search.status", "search.capabilities", "search.device_status", "search.pairing_start", "search.pairing_status", "search.live_view_token", "search.device_revoke", "search.session_control", "search.live_events", "search.command_status", "search.tabs_list", "search.tab_read", "search.tab_screenshot", "search.page_snapshot", "search.fetch_content", "search.run_start", "search.run_status", "search.runs_list", "search.run_control", "search.runs_batch_status", "search.runs_batch_cancel", "search.page_search", "search.history_search", "search.bookmarks_list", "search.tab_open", "search.tab_navigate", "search.tab_close", "search.web_search", "search.page_click", "search.page_type", "search.page_scroll", "search.bookmark_add", "search.bookmark_remove", "ecosystem.services", "ecosystem.guide", "ecosystem.parity", "ecosystem.status", "ecosystem.whoami", "cli.catalog", "cli.run", "chat.community_catalog", "chat.community_read", "chat.community_publish", "chat.community_install", "chat.community_remove", "chat.community_withdraw", "wiki.community_catalog", "wiki.community_read", "wiki.community_publish", "wiki.community_install", "wiki.community_remove", "wiki.community_withdraw", "search.community_catalog", "search.community_read", "search.community_publish", "search.community_install", "search.community_remove", "search.community_withdraw", "yourcut.status", "yourcut.capabilities", "yourcut.device_status", "yourcut.pairing_start", "yourcut.pairing_status", "yourcut.device_revoke", "yourcut.command_status", "yourcut.asset_credit_get", "yourcut.asset_deposit_list", "yourcut.asset_import", "yourcut.asset_list", "yourcut.asset_probe", "yourcut.asset_proof_get", "yourcut.asset_proxy_create", "yourcut.asset_proxy_status", "yourcut.asset_proxy_toggle", "yourcut.asset_scene_list", "yourcut.audio_bounce_create", "yourcut.audio_command_list", "yourcut.audio_dialogue_restore_create", "yourcut.audio_ducking_create", "yourcut.audio_meter_list", "yourcut.audio_mix_update", "yourcut.audio_normalize_create", "yourcut.audio_plugin_list", "yourcut.audio_session_create", "yourcut.audio_session_get", "yourcut.audio_session_update", "yourcut.audio_waveform", "yourcut.captions_generate", "yourcut.captions_get", "yourcut.captions_update", "yourcut.clip_create", "yourcut.clip_delete", "yourcut.clip_move", "yourcut.clip_speed_set", "yourcut.clip_split", "yourcut.clip_trim", "yourcut.clip_update", "yourcut.collab_lock_acquire", "yourcut.collab_lock_release", "yourcut.collab_member_list", "yourcut.collab_member_update", "yourcut.collab_permission_check", "yourcut.collab_review_create", "yourcut.collab_review_decide", "yourcut.color_match_apply", "yourcut.color_scope_list", "yourcut.color_update", "yourcut.comment_create", "yourcut.comment_list", "yourcut.comment_update", "yourcut.community_item_get", "yourcut.community_item_list", "yourcut.effect_add", "yourcut.effect_catalog", "yourcut.effect_update", "yourcut.export_format_list", "yourcut.export_interchange", "yourcut.export_preview", "yourcut.history_list", "yourcut.history_redo", "yourcut.history_undo", "yourcut.integration_account_list", "yourcut.interchange_import", "yourcut.job_cancel", "yourcut.job_list", "yourcut.job_priority_set", "yourcut.job_start", "yourcut.job_status", "yourcut.keyframe_set", "yourcut.lottie_export", "yourcut.lottie_import", "yourcut.lut_apply", "yourcut.lut_diff_get", "yourcut.lut_list", "yourcut.marketplace_item_list", "yourcut.mode_list", "yourcut.mode_set", "yourcut.multicam_create", "yourcut.multicam_get", "yourcut.music_analyze", "yourcut.plan_preview", "yourcut.plugin_list", "yourcut.preset_create", "yourcut.preset_delete", "yourcut.preset_list", "yourcut.preview_contact_sheet", "yourcut.preview_frame", "yourcut.project_create", "yourcut.project_get", "yourcut.project_list", "yourcut.project_snapshot", "yourcut.project_unified_get", "yourcut.publish_cancel", "yourcut.publish_create", "yourcut.publish_list", "yourcut.publish_metadata_generate", "yourcut.publish_metric_get", "yourcut.publish_update", "yourcut.qa_catalog_list", "yourcut.qa_check", "yourcut.qa_contact_sheet_generate", "yourcut.qa_file_check", "yourcut.qa_freeze_check", "yourcut.qa_report", "yourcut.qa_sync", "yourcut.render_batch_create", "yourcut.render_create", "yourcut.render_estimate_size", "yourcut.render_estimate_time", "yourcut.render_status", "yourcut.share_link_create", "yourcut.share_link_list", "yourcut.share_link_revoke", "yourcut.source_catalog_list", "yourcut.stock_import_create", "yourcut.stock_search", "yourcut.system_capability_list", "yourcut.template_apply", "yourcut.template_list", "yourcut.template_montage_create", "yourcut.template_render_create", "yourcut.template_unified_list", "yourcut.text_get", "yourcut.text_list", "yourcut.text_update", "yourcut.thumbnail_generate", "yourcut.timeline_apply_operations", "yourcut.timeline_get", "yourcut.transition_catalog", "yourcut.transition_set", "yourcut.voice_generate", "yourcut.voice_synthesize", "control.overview", "control.projects_list", "control.project_get", "control.agents_list", "control.progress_report", "control.reviews_list", "control.review_add"]); // 107 + 134 yourcut.* + 7 control.* = 248 (Quantum Control 2026-12-28)

  const search = JSON.parse((await mcpCall(app, tokens.access_token, "tools/call", { name: "hub.skills_search", arguments: { query: "design" } })).body);
  assert.equal(search.result.structuredContent.total, 1);
  const releases = JSON.parse((await mcpCall(app, tokens.access_token, "tools/call", { name: "releases.latest", arguments: { limit: 3 } })).body);
  assert.equal(releases.result.structuredContent.releases[0].tag, "v1.0.2");
  const status = JSON.parse((await mcpCall(app, tokens.access_token, "tools/call", { name: "chat.status", arguments: {} })).body);
  assert.equal(status.result.structuredContent.ok, true);
  const models = JSON.parse((await mcpCall(app, tokens.access_token, "tools/call", { name: "chat.models", arguments: {} })).body);
  assert.ok(models.result.structuredContent.models.some((m) => m.name === "Zénith 4.2" && m.default));
  // ecosystem.status sur le fil : donnée structurée seulement, aucun
  // texte impératif (perçu comme injection), guide_version présent.
  const ecoStatus = JSON.parse((await mcpCall(app, tokens.access_token, "tools/call", { name: "ecosystem.status", arguments: {} })).body);
  assert.equal(typeof ecoStatus.result.structuredContent.guide_version, "string");
  assert.ok(Array.isArray(ecoStatus.result.structuredContent.services));
  assert.doesNotMatch(JSON.stringify(ecoStatus.result), /OBLIGATOIRE|lis d'abord|avant tout autre outil/i);
});

test("Tout refuser sur Chat: access_denied vers le client, aucun code", async () => {
  const { app } = makeApp();
  const { reqPayload } = await startAuthorize(app);
  const res = await postForm(app, "/bridge/callback", { assertion: chatAssertion(reqPayload, { decision: "deny", scopes: "" }) });
  assert.equal(res.status, 302);
  const location = new URL(res.headers.location);
  assert.equal(location.searchParams.get("error"), "access_denied");
  assert.equal(location.searchParams.get("state"), "etat-123");
  assert.equal(location.searchParams.get("code"), null);
});

test("Choisir sur Chat: scope partiel appliqué à tools/list et tools/call", async () => {
  const { app } = makeApp();
  const { tokens } = await fullFlow(app, { scopes: "quantum:hub:read" });
  assert.equal(tokens.scope, "quantum:hub:read");
  const list = JSON.parse((await mcpCall(app, tokens.access_token, "tools/list")).body);
  // skills_install = hub:write (audit 2026-12-23), absent en read seul.
  assert.deepEqual(list.result.tools.map((t) => t.name), ["hub.skills_search", "hub.skills_list", "hub.skills_read"]);
  const denied = JSON.parse((await mcpCall(app, tokens.access_token, "tools/call", { name: "releases.latest", arguments: {} })).body);
  assert.equal(denied.error.code, -32003);
});

test("callback: assertion forgée/expirée/mauvais callback/redirect non enregistrée/scope inconnu rejetées", async () => {
  const { app } = makeApp();
  const { reqPayload } = await startAuthorize(app);
  const cases = [
    chatAssertion(reqPayload, { secret: "autre-secret-0123456789-0123456789-zz" }),
    chatAssertion(reqPayload, { overrides: { exp: Math.floor(Date.now() / 1000) - 10 } }),
    chatAssertion(reqPayload, { overrides: { callback: "https://evil.example/bridge/callback" } }),
    chatAssertion(reqPayload, { overrides: { redirect_uri: "https://evil.example/cb" } }),
    chatAssertion(reqPayload, { scopes: "quantum:admin" }),
    chatAssertion(reqPayload, { scopes: "" }),
    chatAssertion(reqPayload, { overrides: { aud: "autre-service" } }),
    "nimporte.quoi",
  ];
  for (const assertion of cases) {
    const res = await postForm(app, "/bridge/callback", { assertion });
    assert.equal(res.status, 400, res.body);
    assert.equal(res.headers.location, undefined);
  }
  assert.equal((await get(app, "/bridge/callback?assertion=x")).status, 405);
});

test("retry idempotent: même assertion = même redirection, code à usage unique", async () => {
  const { app } = makeApp();
  const { code, verifier, clientId, assertion } = await fullFlow(app);
  const retry = await postForm(app, "/bridge/callback", { assertion });
  assert.equal(retry.status, 302);
  assert.match(retry.headers.location, new RegExp(`code=${code}`));
  const replayCode = await postForm(app, "/token", {
    grant_type: "authorization_code",
    code,
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_verifier: verifier,
  });
  assert.equal(replayCode.status, 400);
  assert.equal(JSON.parse(replayCode.body).error, "invalid_grant");
});

test("/mcp sans token: 401 + WWW-Authenticate resource_metadata", async () => {
  const { app } = makeApp();
  const res = await mcpCall(app, null, "tools/list");
  assert.equal(res.status, 401);
  assert.ok(res.headers["www-authenticate"].includes(`resource_metadata="${BASE}/.well-known/oauth-protected-resource"`));
  assert.equal((await mcpCall(app, "aaa.bbb", "tools/list")).status, 401);
});

test("PKCE: mauvais code_verifier rejeté sans brûler le code; code expiré rejeté", async () => {
  const { app } = makeApp();
  const { reqPayload, verifier, clientId } = await startAuthorize(app);
  const callbackRes = await postForm(app, "/bridge/callback", { assertion: chatAssertion(reqPayload) });
  const code = new URL(callbackRes.headers.location).searchParams.get("code");
  const bad = await postForm(app, "/token", {
    grant_type: "authorization_code",
    code,
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_verifier: b64url(randomBytes(32)),
  });
  assert.equal(bad.status, 400);
  const good = await postForm(app, "/token", {
    grant_type: "authorization_code",
    code,
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_verifier: verifier,
  });
  assert.equal(good.status, 200, good.body);

  let clock = Date.now();
  const timed = makeApp({ now: () => clock }).app;
  const started = await startAuthorize(timed);
  const timedCallback = await postForm(timed, "/bridge/callback", {
    assertion: chatAssertion(started.reqPayload, { nowSec: Math.floor(clock / 1000) }),
  });
  const timedCode = new URL(timedCallback.headers.location).searchParams.get("code");
  clock += 301_000;
  const expired = await postForm(timed, "/token", {
    grant_type: "authorization_code",
    code: timedCode,
    client_id: started.clientId,
    redirect_uri: REDIRECT,
    code_verifier: started.verifier,
  });
  assert.equal(expired.status, 400);
});

test("refresh_token: rotation, scope non élargissable, revoke 200", async () => {
  const { app } = makeApp();
  const { tokens, clientId } = await fullFlow(app);
  const refreshed = await postForm(app, "/token", { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: clientId });
  assert.equal(refreshed.status, 200);
  const next = JSON.parse(refreshed.body);
  assert.ok(next.access_token && next.refresh_token);
  const widened = await postForm(app, "/token", {
    grant_type: "refresh_token",
    refresh_token: next.refresh_token,
    client_id: clientId,
    scope: "quantum:admin",
  });
  assert.equal(widened.status, 400);
  assert.equal((await postForm(app, "/revoke", { token: next.refresh_token, token_type_hint: "refresh_token" })).status, 200);
});

test("secrets manquants/courts: fail-closed; index skills absent: recherche vide", async () => {
  const noSecret = createApp({ secret: "court", bridgeSecret: BRIDGE_SECRET, fetchImpl: mockFetch() });
  assert.equal((await get(noSecret, "/.well-known/oauth-authorization-server")).status, 500);
  const noBridge = makeApp({ bridgeSecret: "court" }).app;
  const clientId = await register(noBridge);
  const { challenge } = pkce();
  const authorize = await get(noBridge, `/authorize?${new URLSearchParams(authorizeParams(clientId, challenge))}`);
  assert.equal(authorize.status, 500);
  assert.ok(authorize.body.includes("QUANTUM_MCP_BRIDGE_SECRET"));
  const health = JSON.parse((await get(noBridge, "/healthz")).body);
  assert.equal(health.ok, true);
  assert.ok(!("configured" in health) && !("bridge_configured" in health));

  const { app } = makeApp({ skillsIndex: undefined, skillsIndexPath: "/nonexistent/skills-index.json" });
  const { tokens } = await fullFlow(app);
  const search = JSON.parse((await mcpCall(app, tokens.access_token, "tools/call", { name: "hub.skills_search", arguments: { query: "x" } })).body);
  assert.equal(search.result.structuredContent.total, 0);
  assert.equal(search.result.structuredContent.index_size, 0);
});

test("JSON-RPC: méthode inconnue, notification 202, GET /mcp 405", async () => {
  const { app } = makeApp();
  const { tokens } = await fullFlow(app);
  const unknown = JSON.parse((await mcpCall(app, tokens.access_token, "methode/inconnue")).body);
  assert.equal(unknown.error.code, -32601);
  const notif = await postJson(app, "/mcp", { jsonrpc: "2.0", method: "notifications/initialized" }, { authorization: `Bearer ${tokens.access_token}` });
  assert.equal(notif.status, 202);
  assert.equal((await get(app, "/mcp")).status, 405);
});

test("authorize sans scope client: consentement étendu à tout le catalogue, choix utilisateur", async () => {
  const { app } = makeApp();
  const { tokens, reqPayload } = await fullFlow(app, { scope: null, scopes: "quantum:wiki:read" });
  assert.equal(reqPayload.scope, CATALOG_SCOPES);
  assert.equal(reqPayload.requested_scope, "");
  assert.equal(tokens.scope, "quantum:wiki:read");
  const list = JSON.parse((await mcpCall(app, tokens.access_token, "tools/list")).body);
  assert.deepEqual(list.result.tools.map((t) => t.name), ["wiki.status", "wiki.search", "wiki.page_read", "wiki.spaces_list", "wiki.space_read", "wiki.draft_status", "wiki.article_read", "wiki.categories_list", "wiki.comments_list", "wiki.favorites_list", "wiki.quiz_get", "wiki.article_history", "wiki.media_list", "wiki.profile_read", "wiki.space_documents_list", "wiki.space_documents_read", "wiki.community_catalog", "wiki.community_read"]); // draft_status/favorites en read (audit 2026-12-23)
});

test("write implique la lecture du même service, pas les autres services", async () => {
  const { app } = makeApp();
  // Client asks only hub:read; user chooses hub:write at consent.
  const { tokens } = await fullFlow(app, { scope: "quantum:hub:read", scopes: "quantum:hub:write" });
  assert.equal(tokens.scope, "quantum:hub:write");
  const list = JSON.parse((await mcpCall(app, tokens.access_token, "tools/list")).body);
  assert.deepEqual(list.result.tools.map((t) => t.name), ["hub.skills_search", "hub.skills_list", "hub.skills_read", "hub.skills_install"]);
  const search = JSON.parse((await mcpCall(app, tokens.access_token, "tools/call", { name: "hub.skills_search", arguments: { query: "design" } })).body);
  assert.equal(search.result.structuredContent.total, 1);
  const denied = JSON.parse((await mcpCall(app, tokens.access_token, "tools/call", { name: "wiki.status", arguments: {} })).body);
  assert.equal(denied.error.code, -32003);
});

test("quantum:full implique tous les outils lecture de tous les services", async () => {
  const { app } = makeApp();
  const { tokens } = await fullFlow(app, { scope: "quantum:hub:read", scopes: "quantum:full" });
  assert.equal(tokens.scope, "quantum:full");
  const list = JSON.parse((await mcpCall(app, tokens.access_token, "tools/list")).body);
  assert.ok(list.result.tools.length >= 35);
  const wiki = JSON.parse((await mcpCall(app, tokens.access_token, "tools/call", { name: "wiki.status", arguments: {} })).body);
  assert.equal(wiki.result.structuredContent.reachable, true);
  const releases = JSON.parse((await mcpCall(app, tokens.access_token, "tools/call", { name: "releases.list", arguments: {} })).body);
  assert.equal(releases.result.structuredContent.releases[0].tag, "v1.0.2");
});

test("refresh: réduction vers un scope impliqué (full -> read), jamais au-delà", async () => {
  const { app } = makeApp();
  const { tokens, clientId } = await fullFlow(app, { scopes: "quantum:full" });
  const reduced = await postForm(app, "/token", {
    grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: clientId,
    scope: "quantum:hub:read quantum:wiki:write",
  });
  assert.equal(reduced.status, 200, reduced.body);
  assert.equal(JSON.parse(reduced.body).scope, "quantum:hub:read quantum:wiki:write");
});
