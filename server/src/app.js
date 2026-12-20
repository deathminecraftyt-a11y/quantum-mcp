// Quantum MCP server — zero-dependency, stateless OAuth 2.1 + MCP (JSON-RPC).
//
// Everything (DCR client_id, authorization code, access/refresh tokens) is a
// signed HMAC payload keyed by QUANTUM_MCP_SECRET: no database, deployable on
// Vercel serverless as-is. The user's Quantum password is forwarded once to
// the real Quantum Chat login endpoint and is never stored or logged; the
// upstream session token is discarded immediately after the login check.
//
// Known stateless limits (documented in README): authorization codes cannot
// be made single-use and /revoke cannot invalidate already-issued tokens
// without a store; codes live 60 s, access tokens 15 min.
import { sign, verify, pkceMatches, newId } from "./tokens.js";
import { SCOPES, SCOPE_LABELS, TOOLS, toolByName, runTool, loadSkillsIndex } from "./tools.js";

const CODE_TTL_SEC = 60;
const ACCESS_TTL_SEC = 15 * 60;
const REFRESH_TTL_SEC = 30 * 24 * 60 * 60;
const CLIENT_PREFIX = "qmcp_client_";
const MAX_BODY = 256 * 1024;

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function json(status, data, headers = {}) {
  return {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
    body: JSON.stringify(data),
  };
}
const oauthError = (status, error, description) => json(status, { error, error_description: description });

function parseBody(headers, body) {
  if (!body) return {};
  const type = headers["content-type"] ?? "";
  try {
    if (type.includes("application/json")) return JSON.parse(body);
    if (type.includes("application/x-www-form-urlencoded")) return Object.fromEntries(new URLSearchParams(body));
  } catch {
    return null;
  }
  // Be liberal: try JSON, then form encoding.
  try {
    return JSON.parse(body);
  } catch {
    return Object.fromEntries(new URLSearchParams(body));
  }
}

function isAllowedRedirectUri(uri) {
  try {
    const u = new URL(uri);
    if (u.hash) return false;
    if (u.protocol === "https:") return true;
    // http only for loopback (native/CLI MCP clients).
    return u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  } catch {
    return false;
  }
}

export function createApp(options = {}) {
  const secret = options.secret ?? process.env.QUANTUM_MCP_SECRET ?? "";
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const chatBase = (options.chatBase ?? process.env.QUANTUM_CHAT_URL ?? "https://quantum-chat-8wlu.onrender.com").replace(/\/$/, "");
  const now = options.now ?? (() => Date.now());
  const skillsIndex = options.skillsIndex ?? loadSkillsIndex(options.skillsIndexPath);
  const nowSec = () => Math.floor(now() / 1000);
  const secretOk = typeof secret === "string" && secret.length >= 32;

  function baseUrl(headers) {
    if (options.baseUrl ?? process.env.QUANTUM_MCP_BASE_URL) {
      return (options.baseUrl ?? process.env.QUANTUM_MCP_BASE_URL).replace(/\/$/, "");
    }
    const host = headers["x-forwarded-host"] ?? headers.host ?? "localhost";
    const proto = headers["x-forwarded-proto"] ?? (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https");
    return `${proto}://${host}`;
  }

  // ---- OAuth helpers -------------------------------------------------------
  function issueTokens({ sub, clientId, scopes, resource }) {
    const iat = nowSec();
    const access = sign(
      { typ: "access", sub, client_id: clientId, scope: scopes.join(" "), aud: resource, iat, exp: iat + ACCESS_TTL_SEC, jti: newId() },
      secret,
    );
    const refresh = sign(
      { typ: "refresh", sub, client_id: clientId, scope: scopes.join(" "), aud: resource, iat, exp: iat + REFRESH_TTL_SEC, jti: newId() },
      secret,
    );
    return {
      access_token: access,
      token_type: "Bearer",
      expires_in: ACCESS_TTL_SEC,
      refresh_token: refresh,
      scope: scopes.join(" "),
    };
  }

  function parseClient(clientId) {
    if (typeof clientId !== "string" || !clientId.startsWith(CLIENT_PREFIX)) return null;
    const payload = verify(clientId.slice(CLIENT_PREFIX.length), secret, { typ: "client", nowSec: nowSec() });
    if (!payload || !Array.isArray(payload.redirect_uris)) return null;
    return payload;
  }

  /** Validate /authorize parameters. Returns {error} or {client, scopes, params}. */
  function validateAuthorize(params) {
    const client = parseClient(params.client_id);
    if (!client) return { fatal: "client_id inconnu ou invalide" };
    if (!params.redirect_uri || !client.redirect_uris.includes(params.redirect_uri)) {
      return { fatal: "redirect_uri non enregistrée pour ce client" };
    }
    const redirectError = (error, description) => {
      const u = new URL(params.redirect_uri);
      u.searchParams.set("error", error);
      u.searchParams.set("error_description", description);
      if (params.state) u.searchParams.set("state", params.state);
      return { redirect: u.toString() };
    };
    if (params.response_type !== "code") return redirectError("unsupported_response_type", "response_type=code requis");
    if (!params.code_challenge || params.code_challenge_method !== "S256") {
      return redirectError("invalid_request", "PKCE S256 requis (code_challenge + code_challenge_method=S256)");
    }
    const requested = params.scope ? params.scope.split(/\s+/).filter(Boolean) : [...SCOPES];
    const scopes = requested.filter((s) => SCOPES.includes(s));
    if (!scopes.length) return redirectError("invalid_scope", `scopes supportés: ${SCOPES.join(" ")}`);
    return { client, scopes, params: { ...params, scope: scopes.join(" ") } };
  }

  function authorizePage({ params, scopes, clientName, error = "", needs2fa = false, email = "" }) {
    const hidden = ["response_type", "client_id", "redirect_uri", "code_challenge", "code_challenge_method", "state", "resource"]
      .filter((k) => params[k])
      .map((k) => `<input type="hidden" name="${k}" value="${esc(params[k])}">`)
      .join("");
    const scopeBoxes = scopes
      .map(
        (s) =>
          `<label class="scope"><input type="checkbox" name="scope" value="${esc(s)}" checked> <span><strong>${esc(s)}</strong><br>${esc(SCOPE_LABELS[s])}</span></label>`,
      )
      .join("");
    let formAction = "'self'";
    try {
      formAction += ` ${new URL(params.redirect_uri).origin}`;
    } catch { /* validated earlier */ }
    const html = `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Quantum MCP — connexion et autorisation</title>
<style>body{font-family:system-ui,sans-serif;background:#0b1226;color:#e8edf7;display:flex;justify-content:center;padding:24px}
main{max-width:460px;width:100%;background:rgba(255,255,255,.06);border:1px solid rgba(59,130,246,.4);border-radius:16px;padding:24px}
h1{font-size:20px;margin:0 0 8px}.muted{color:#a9b6d3;font-size:14px}
label{display:block;margin:12px 0 4px;font-size:14px}input[type=email],input[type=password],input[type=text]{width:100%;box-sizing:border-box;padding:10px;border-radius:8px;border:1px solid #3b82f6;background:#0e1730;color:#fff}
.scope{display:flex;gap:10px;align-items:flex-start;background:rgba(29,78,216,.15);border-radius:10px;padding:10px;margin:8px 0}
.actions{display:flex;flex-direction:column;gap:8px;margin-top:16px}
button{padding:12px;border-radius:10px;border:0;font-size:15px;cursor:pointer}
.accept{background:#1d4ed8;color:#fff}.choose{background:#24365e;color:#fff}.refuse{background:transparent;color:#f87171;border:1px solid #f87171}
.error{background:rgba(248,113,113,.15);border:1px solid #f87171;border-radius:10px;padding:10px;margin:12px 0}</style></head>
<body><main>
<h1>Quantum MCP</h1>
<p class="muted"><strong>${esc(clientName || "Une application IA")}</strong> demande l'accès en lecture à ton compte Quantum.
Connecte-toi avec ton compte Quantum réel, puis choisis ce que tu autorises.</p>
${error ? `<p class="error">${esc(error)}</p>` : ""}
<form method="post" action="/authorize">
${hidden}
<input type="hidden" name="scope_requested" value="${esc(scopes.join(" "))}">
<label for="email">E-mail du compte Quantum</label>
<input id="email" name="email" type="email" autocomplete="username" required value="${esc(email)}">
<label for="password">Mot de passe</label>
<input id="password" name="password" type="password" autocomplete="current-password" required>
<label for="totp">Code 2FA (si activé sur ton compte)</label>
<input id="totp" name="totp" type="text" inputmode="numeric" autocomplete="one-time-code" ${needs2fa ? "required autofocus" : ""} placeholder="123456">
<h2 style="font-size:16px;margin:18px 0 4px">Autorisations demandées (lecture seule)</h2>
${scopeBoxes}
<div class="actions">
<button class="accept" type="submit" name="action" value="accept_all">Tout accepter</button>
<button class="choose" type="submit" name="action" value="choose">Choisir (cocher ci-dessus)</button>
<button class="refuse" type="submit" name="action" value="refuse" formnovalidate>Tout refuser</button>
</div>
<p class="muted">Ton mot de passe est transmis une seule fois à Quantum Chat pour vérifier ton compte ; il n'est ni stocké ni journalisé ici.</p>
</form></main></body></html>`;
    return {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; form-action ${formAction}; base-uri 'none'`,
        "referrer-policy": "no-referrer",
        "x-content-type-options": "nosniff",
      },
      body: html,
    };
  }

  /**
   * Verify credentials against the real Quantum Chat login.
   * Returns {ok, sub} | {ok:false, needs2fa} | {ok:false}.
   * Password and upstream token are used transiently and never logged/stored.
   */
  async function loginQuantum(email, password, totp) {
    const body = { email, password };
    if (totp) Object.assign(body, { token: totp, totp, twoFactorCode: totp });
    let res;
    try {
      res = await fetchImpl(`${chatBase}/api/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      return { ok: false, upstreamDown: true };
    }
    const data = await res.json().catch(() => ({}));
    const text = JSON.stringify(data).toLowerCase();
    const mentions2fa = /two[- ]?factor|2fa|totp/.test(text) || Boolean(data?.tempToken);
    if (res.ok && (data?.token || data?.user || data?.email)) {
      return { ok: true, sub: String(data.user?.id ?? data.user?._id ?? data.user?.email ?? email) };
    }
    if (mentions2fa && data?.tempToken && totp) {
      // LibreChat-style second step: exchange tempToken + TOTP code.
      try {
        const verifyRes = await fetchImpl(`${chatBase}/api/auth/2fa/verify`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token: totp, tempToken: data.tempToken }),
          signal: AbortSignal.timeout(15_000),
        });
        const verifyData = await verifyRes.json().catch(() => ({}));
        if (verifyRes.ok && (verifyData?.token || verifyData?.user)) {
          return { ok: true, sub: String(verifyData.user?.id ?? verifyData.user?._id ?? verifyData.user?.email ?? email) };
        }
      } catch { /* fall through to failure */ }
      return { ok: false, needs2fa: true };
    }
    if (mentions2fa && !totp) return { ok: false, needs2fa: true };
    return { ok: false, needs2fa: mentions2fa };
  }

  // ---- Route handlers --------------------------------------------------------
  function wellKnownProtectedResource(base) {
    return json(200, {
      resource: `${base}/mcp`,
      authorization_servers: [base],
      scopes_supported: SCOPES,
      bearer_methods_supported: ["header"],
      resource_name: "Quantum MCP",
    });
  }

  function wellKnownAuthorizationServer(base) {
    return json(200, {
      issuer: base,
      authorization_endpoint: `${base}/authorize`,
      token_endpoint: `${base}/token`,
      registration_endpoint: `${base}/register`,
      revocation_endpoint: `${base}/revoke`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      revocation_endpoint_auth_methods_supported: ["none"],
      scopes_supported: SCOPES,
    });
  }

  function register(body) {
    const redirectUris = body?.redirect_uris;
    if (!Array.isArray(redirectUris) || !redirectUris.length || !redirectUris.every(isAllowedRedirectUri)) {
      return oauthError(400, "invalid_redirect_uri", "redirect_uris: tableau d'URL https (http loopback accepté), sans fragment");
    }
    if (body.grant_types && !body.grant_types.every((g) => ["authorization_code", "refresh_token"].includes(g))) {
      return oauthError(400, "invalid_client_metadata", "grant_types supportés: authorization_code, refresh_token");
    }
    if (body.response_types && !body.response_types.every((r) => r === "code")) {
      return oauthError(400, "invalid_client_metadata", "response_types supporté: code");
    }
    const iat = nowSec();
    const clientName = typeof body.client_name === "string" ? body.client_name.slice(0, 120) : null;
    const clientId =
      CLIENT_PREFIX +
      sign({ typ: "client", redirect_uris: redirectUris, client_name: clientName, iat, jti: newId() }, secret);
    return json(201, {
      client_id: clientId,
      client_id_issued_at: iat,
      client_name: clientName,
      redirect_uris: redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
  }

  async function authorizePost(form) {
    // Form checkbox values arrive as a single string (URLSearchParams collapse);
    // the page also sends scope_requested. Rebuild the requested set from it.
    const params = { ...form, scope: form.scope_requested || form.scope };
    const checked = validateAuthorize(params);
    if (checked.fatal) return oauthError(400, "invalid_request", checked.fatal);
    if (checked.redirect) return { status: 302, headers: { location: checked.redirect, "cache-control": "no-store" }, body: "" };
    const { client, scopes } = checked;
    const redirectWith = (extra) => {
      const u = new URL(params.redirect_uri);
      for (const [k, v] of Object.entries(extra)) if (v) u.searchParams.set(k, v);
      if (params.state) u.searchParams.set("state", params.state);
      return { status: 302, headers: { location: u.toString(), "cache-control": "no-store" }, body: "" };
    };
    if (form.action === "refuse") return redirectWith({ error: "access_denied", error_description: "Refusé par l'utilisateur" });

    let granted;
    if (form.action === "accept_all") {
      granted = scopes;
    } else if (form.action === "choose") {
      const chosen = new Set(String(form.scope ?? "").split(/[\s,]+/).filter(Boolean));
      granted = scopes.filter((s) => chosen.has(s));
      if (!granted.length) {
        return authorizePage({ params, scopes, clientName: client.client_name, error: "Coche au moins une autorisation, ou clique « Tout refuser ».", email: form.email ?? "" });
      }
    } else {
      return oauthError(400, "invalid_request", "action inconnue");
    }

    const email = String(form.email ?? "").trim();
    const password = String(form.password ?? "");
    const totp = String(form.totp ?? "").trim();
    if (!email || !password) {
      return authorizePage({ params, scopes, clientName: client.client_name, error: "E-mail et mot de passe requis.", email });
    }
    const login = await loginQuantum(email, password, totp);
    if (!login.ok) {
      const error = login.upstreamDown
        ? "Quantum Chat est injoignable pour le moment (il se réveille peut-être). Réessaie dans une minute."
        : login.needs2fa
          ? "Code 2FA requis ou invalide : saisis le code de ton application d'authentification."
          : "Identifiants refusés par Quantum Chat. Vérifie l'e-mail et le mot de passe.";
      return authorizePage({ params, scopes, clientName: client.client_name, error, needs2fa: Boolean(login.needs2fa), email });
    }

    const iat = nowSec();
    const code = sign(
      {
        typ: "code",
        sub: login.sub,
        client_id: params.client_id,
        redirect_uri: params.redirect_uri,
        code_challenge: params.code_challenge,
        scope: granted.join(" "),
        resource: params.resource ?? null,
        iat,
        exp: iat + CODE_TTL_SEC,
        jti: newId(),
      },
      secret,
    );
    return redirectWith({ code });
  }

  function token(body, base) {
    if (body?.grant_type === "authorization_code") {
      const payload = verify(body.code, secret, { typ: "code", nowSec: nowSec() });
      if (!payload) return oauthError(400, "invalid_grant", "code invalide ou expiré (60 s)");
      if (body.client_id && body.client_id !== payload.client_id) return oauthError(400, "invalid_grant", "client_id différent");
      if (body.redirect_uri && body.redirect_uri !== payload.redirect_uri) return oauthError(400, "invalid_grant", "redirect_uri différente");
      if (!pkceMatches(body.code_verifier, payload.code_challenge)) {
        return oauthError(400, "invalid_grant", "code_verifier PKCE invalide");
      }
      return json(200, issueTokens({
        sub: payload.sub,
        clientId: payload.client_id,
        scopes: payload.scope.split(" "),
        resource: payload.resource ?? `${base}/mcp`,
      }));
    }
    if (body?.grant_type === "refresh_token") {
      const payload = verify(body.refresh_token, secret, { typ: "refresh", nowSec: nowSec() });
      if (!payload) return oauthError(400, "invalid_grant", "refresh_token invalide ou expiré");
      if (body.client_id && body.client_id !== payload.client_id) return oauthError(400, "invalid_grant", "client_id différent");
      let scopes = payload.scope.split(" ");
      if (body.scope) {
        const asked = body.scope.split(/\s+/).filter(Boolean);
        if (!asked.every((s) => scopes.includes(s))) return oauthError(400, "invalid_scope", "scope supérieur au scope accordé");
        scopes = asked;
      }
      return json(200, issueTokens({ sub: payload.sub, clientId: payload.client_id, scopes, resource: payload.aud }));
    }
    return oauthError(400, "unsupported_grant_type", "grant_type: authorization_code ou refresh_token");
  }

  // ---- MCP -------------------------------------------------------------------
  async function mcp(body, headers, base) {
    const auth = headers.authorization ?? "";
    const bearer = auth.startsWith("Bearer ") ? auth.slice(7) : null;
    const claims = bearer ? verify(bearer, secret, { typ: "access", nowSec: nowSec() }) : null;
    if (!claims) {
      return json(
        401,
        { error: "invalid_token", error_description: "Jeton d'accès Quantum MCP requis" },
        {
          "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource", scope="${SCOPES.join(" ")}"`,
        },
      );
    }
    const grantedScopes = String(claims.scope ?? "").split(" ").filter(Boolean);
    const rpcError = (id, code, message) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

    async function handleOne(msg) {
      if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
        return rpcError(msg?.id, -32600, "Invalid Request");
      }
      const isNotification = msg.id === undefined;
      const result = (value) => (isNotification ? null : { jsonrpc: "2.0", id: msg.id, result: value });
      switch (msg.method) {
        case "initialize":
          return result({
            protocolVersion: msg.params?.protocolVersion ?? "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name: "quantum-mcp", title: "Quantum MCP", version: "1.0.0" },
            instructions: "Outils Quantum en lecture seule, selon les scopes accordés par l'utilisateur.",
          });
        case "notifications/initialized":
        case "notifications/cancelled":
          return null;
        case "ping":
          return result({});
        case "tools/list":
          return result({
            tools: TOOLS.filter((t) => grantedScopes.includes(t.scope)).map(({ scope, ...tool }) => tool),
          });
        case "tools/call": {
          const tool = toolByName(msg.params?.name);
          if (!tool) return rpcError(msg.id, -32602, `unknown tool: ${msg.params?.name}`);
          if (!grantedScopes.includes(tool.scope)) {
            return rpcError(msg.id, -32003, `insufficient_scope: ${tool.scope} requis`);
          }
          try {
            const data = await runTool(tool.name, msg.params?.arguments ?? {}, {
              fetchImpl,
              skillsIndex,
              chatBase,
              now,
            });
            return result({
              content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
              structuredContent: data,
              isError: false,
            });
          } catch (err) {
            return result({
              content: [{ type: "text", text: `Erreur ${tool.name}: ${err?.message ?? "échec"}` }],
              isError: true,
            });
          }
        }
        default:
          return isNotification ? null : rpcError(msg.id, -32601, `Method not found: ${msg.method}`);
      }
    }

    if (Array.isArray(body)) {
      const responses = (await Promise.all(body.map(handleOne))).filter(Boolean);
      return responses.length ? json(200, responses) : { status: 202, headers: {}, body: "" };
    }
    const response = await handleOne(body);
    return response ? json(200, response) : { status: 202, headers: {}, body: "" };
  }

  // ---- Router ------------------------------------------------------------------
  async function handle({ method, url, headers = {}, body = "" }) {
    const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    const parsed = new URL(url, "http://internal");
    const path = parsed.pathname.replace(/\/+$/, "") || "/";
    const base = baseUrl(lower);

    if (method === "OPTIONS") {
      return {
        status: 204,
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET, POST, OPTIONS",
          "access-control-allow-headers": "authorization, content-type, mcp-protocol-version, mcp-session-id",
        },
        body: "",
      };
    }
    if (path === "/" || path === "/healthz") {
      return json(200, { ok: true, service: "quantum-mcp", version: "1.0.0", mcp: `${base}/mcp`, configured: secretOk });
    }
    if (!secretOk) {
      return oauthError(500, "server_error", "QUANTUM_MCP_SECRET manquant ou trop court (32 caractères minimum)");
    }
    if (body && Buffer.byteLength(body) > MAX_BODY) return oauthError(413, "invalid_request", "corps trop volumineux");

    const cors = { "access-control-allow-origin": "*" };
    const withCors = (r) => ({ ...r, headers: { ...cors, ...r.headers } });

    if (method === "GET" && (path === "/.well-known/oauth-protected-resource" || path === "/.well-known/oauth-protected-resource/mcp")) {
      return withCors(wellKnownProtectedResource(base));
    }
    if (method === "GET" && path === "/.well-known/oauth-authorization-server") {
      return withCors(wellKnownAuthorizationServer(base));
    }
    if (method === "POST" && path === "/register") {
      const data = parseBody(lower, body);
      return data ? withCors(register(data)) : oauthError(400, "invalid_client_metadata", "JSON invalide");
    }
    if (method === "GET" && path === "/authorize") {
      const params = Object.fromEntries(parsed.searchParams);
      const checked = validateAuthorize(params);
      if (checked.fatal) return oauthError(400, "invalid_request", checked.fatal);
      if (checked.redirect) return { status: 302, headers: { location: checked.redirect, "cache-control": "no-store" }, body: "" };
      return authorizePage({ params: checked.params, scopes: checked.scopes, clientName: checked.client.client_name });
    }
    if (method === "POST" && path === "/authorize") {
      // Multiple scope checkboxes: keep every value, joined.
      const form = new URLSearchParams(body);
      const data = Object.fromEntries(form);
      data.scope = form.getAll("scope").join(" ");
      return authorizePost(data);
    }
    if (method === "POST" && path === "/token") {
      const data = parseBody(lower, body);
      return data ? withCors(token(data, base)) : oauthError(400, "invalid_request", "corps invalide");
    }
    if (method === "POST" && path === "/revoke") {
      // RFC 7009: always 200. Stateless tokens cannot be individually
      // invalidated without a store (see README); access tokens die in 15 min,
      // rotating QUANTUM_MCP_SECRET revokes everything immediately.
      return withCors(json(200, {}));
    }
    if (path === "/mcp") {
      if (method === "GET") return json(405, { error: "method_not_allowed", error_description: "POST JSON-RPC uniquement (pas de flux SSE)" });
      if (method !== "POST") return json(405, { error: "method_not_allowed" });
      const data = parseBody(lower, body);
      if (data === null) {
        return json(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      }
      return withCors(await mcp(data, lower, base));
    }
    return json(404, { error: "not_found", path });
  }

  return { handle };
}
