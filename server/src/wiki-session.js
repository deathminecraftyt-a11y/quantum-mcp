// Sessions Wiki-AI par utilisateur (2026-12-22).
//
// Remplace, pour les outils wiki.* / wiki.community_*, le compte Wiki-AI
// opérateur partagé par une session du sujet Quantum authentifié :
//   1. assertion courte via le pont Chat signé (action wiki.session_assertion,
//      purpose "wiki-mcp-session", scopes read/write, nonce frais) ;
//   2. échange contre un access-token Wiki-AI natif (POST /api/mcp/wiki-session,
//      sans en-tête Origin) — le refresh token est jeté côté Wiki, jamais
//      stocké ici ;
//   3. cache mémoire court, clé par sujet+besoin+auth_time, purge sur
//      révocation, aucun repli silencieux sur le compte opérateur.
//
// Le jeton Wiki est un JWT Supabase plein pouvoir (RLS de l'utilisateur) :
// il ne quitte jamais ce serveur, n'est jamais loggé ni rendu à l'IA.
// Le scope read/write est appliqué ici (choix des outils appelés), pas par
// le JWT. Contrats : Chat mcpBridgeAction.js (wiki.session_assertion),
// Wiki quantum-sso.server.ts (POST /api/mcp/wiki-session).
import { createHash, randomBytes } from "node:crypto";
import { chatBridgeCall } from "./chat-write.js";
import { WIKI_BASE } from "./ecosystem.js";

export class WikiSessionError extends Error {
  constructor(code, message, retryable = false) {
    super(message);
    this.name = "WikiSessionError";
    this.code = code;
    this.retryable = retryable;
    this.safe = true; // message sûr à montrer à l'IA, aucun détail amont
  }
}

export const WIKI_SESSION_PURPOSE = "wiki-mcp-session";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CACHE_ENTRIES = 500;
const MAX_CACHE_MS = 30 * 60 * 1000;
const EXPIRY_MARGIN_MS = 30 * 1000;
const NEGATIVE_CACHE_MS = 60 * 1000;

const sha256 = (v) => createHash("sha256").update(v).digest("hex");
const subjectHash = (subject) => sha256(`wiki-session-subject:${subject}`);

const MESSAGES = {
  wiki_not_linked:
    "Ton compte Quantum n'est pas lié à Wiki-AI : ouvre Wiki-AI et choisis « Continuer avec Quantum » (ou Profil > Compte > Lier mon compte Quantum si tu as déjà un compte Wiki), puis réessaie. Rien n'a été posté sous un autre compte. Repli hors-ligne : wiki.draft_propose.",
  wiki_account_not_linked:
    "Aucun compte Quantum lié à cette autorisation MCP : reconnecte le MCP avec ton compte Quantum, puis lie Wiki-AI via « Continuer avec Quantum ».",
  wiki_forbidden:
    "Wiki-AI a refusé la session pour ce compte (scope insuffisant, e-mail non vérifié ou compte refusé) : vérifie les autorisations accordées et l'état du compte, ne réessaie pas en boucle.",
  wiki_session_rejected:
    "Session Wiki-AI refusée (assertion invalide ou déjà utilisée) : réessaie une fois ; si ça persiste, reconnecte le MCP.",
  wiki_link_revoked:
    "Liaison Wiki-AI révoquée ou compte Quantum révoqué : rien n'a été posté. Relie ton compte via « Continuer avec Quantum » sur Wiki-AI si c'est voulu.",
  wiki_rate_limited: "Wiki-AI limite temporairement les sessions : réessaie plus tard.",
  wiki_upstream_unavailable:
    "Wiki-AI ou Quantum Chat injoignable pour ouvrir ta session Wiki-AI : réessaie une fois, puis signale l'échec. Rien n'a été posté.",
  wiki_session_not_deployed:
    "Sessions Wiki-AI par utilisateur non déployées côté Quantum Chat/Wiki-AI : rien n'a été posté, aucun compte de remplacement n'a été utilisé.",
  wiki_session_invalid:
    "Réponse de session Wiki-AI invalide (fail-closed) : rien n'a été posté ni mis en cache, réessaie une fois.",
};

function fail(code, retryable = false) {
  return new WikiSessionError(code, MESSAGES[code] ?? MESSAGES.wiki_session_invalid, retryable);
}

function hasWikiScope(scopes, need) {
  const set = new Set(Array.isArray(scopes) ? scopes : []);
  if (set.has("quantum:full")) return true;
  if (need === "write") return set.has("quantum:wiki:write");
  return set.has("quantum:wiki:read") || set.has("quantum:wiki:write");
}

function decodeJwtClaims(token) {
  const parts = String(token).split(".");
  if (parts.length !== 3) return null;
  try {
    const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return claims && typeof claims === "object" ? claims : null;
  } catch {
    return null;
  }
}

function translateChatError(err) {
  const code = typeof err?.code === "string" ? err.code : "";
  if (code === "CHAT_BRIDGE_NOT_DEPLOYED" || code === "CHAT_BRIDGE_NOT_CONFIGURED")
    return fail("wiki_session_not_deployed");
  if (code === "CHAT_ACCOUNT_NOT_LINKED") return fail("wiki_account_not_linked");
  if (code === "ACCOUNT_REVOKED" || code === "ACCOUNT_NOT_FOUND") return fail("wiki_link_revoked");
  if (code === "SCOPE_REQUIRED" || code === "EMAIL_NOT_VERIFIED" || code === "FORBIDDEN")
    return fail("wiki_forbidden");
  if (code === "CHAT_BRIDGE_REJECTED")
    return fail(err?.bridgeCode === "SCOPE_REQUIRED" ? "wiki_forbidden" : "wiki_session_rejected");
  if (code === "RATE_LIMITED") return fail("wiki_rate_limited", true);
  if (code === "UPSTREAM_UNREACHABLE" || code === "UPSTREAM_ERROR")
    return fail("wiki_upstream_unavailable", true);
  if (code === "INVALID_ARGUMENT") return fail("wiki_session_invalid", true);
  return fail("wiki_upstream_unavailable", Boolean(err?.retryable));
}

function translateWikiError(status, data) {
  const code = typeof data?.error === "string" ? data.error : "";
  if (status === 404 && code === "wiki_not_linked") return fail("wiki_not_linked");
  if (status === 404) return fail("wiki_session_not_deployed");
  if (code === "link_revoked") return fail("wiki_link_revoked");
  if (code === "insufficient_scope" || code === "banned") return fail("wiki_forbidden");
  if (status === 401) return fail("wiki_session_rejected");
  if (status === 403) return fail("wiki_forbidden");
  if (status === 429 || code === "rate_limited") return fail("wiki_rate_limited", true);
  if (status >= 500 || code === "unavailable") return fail("wiki_upstream_unavailable", true);
  if (status === 400) return fail("wiki_session_invalid", true);
  return fail("wiki_upstream_unavailable", status >= 500);
}

/**
 * deps: { fetchImpl, chatBase, wikiBase?, supabaseUrl, publishableKey,
 *         bridgeSecret, now?, audit?, operatorFallback? }
 * operatorFallback: { subjects: Set<string>, resolve: () => Promise<auth> }
 *   — break-glass explicite seulement (défaut : aucun repli).
 */
function jwtRole(token) {
  const parts = String(token).split(".");
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return typeof payload?.role === "string" ? payload.role : null;
  } catch { return null; }
}

export function createWikiSessionResolver(deps = {}) {
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const chatBase = String(deps.chatBase ?? "").replace(/\/$/, "");
  const wikiBase = String(deps.wikiBase ?? WIKI_BASE).replace(/\/$/, "");
  const supabaseUrl = String(deps.supabaseUrl ?? "").replace(/\/$/, "");
  const publishableKey = String(deps.publishableKey ?? "");
  const bridgeSecret = deps.bridgeSecret ?? "";
  const now = deps.now ?? (() => Date.now());
  const audit = typeof deps.audit === "function" ? deps.audit : () => {};
  const operatorFallback = deps.operatorFallback ?? null;

  const cache = new Map(); // key -> entry | { negativeUntil, subjectHash }
  const inflight = new Map(); // key -> Promise
  const generations = new Map(); // subjectHash -> entier
  const mintingHashes = new Map(); // subjectHash -> mints en vol (purgeAll)

  // Clé par sujet seul (pas auth_time) : rotation de jeton du même compte
  // réutilise la session ; la révocation purge par sujet.
  const keyFor = (subject, need) => sha256(`wiki-session:${subject}:${need}`);

  function prune() {
    const t = now();
    for (const [k, e] of cache) {
      const until = e.negativeUntil ?? e.cacheUntilMs ?? 0;
      if (until <= t) cache.delete(k);
    }
    while (cache.size >= MAX_CACHE_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  }

  function publicAuth(entry) {
    return {
      url: supabaseUrl,
      key: publishableKey,
      accessToken: entry.accessToken,
      authorId: entry.wikiUserId,
      wikiUserId: entry.wikiUserId,
      wikiScopes: [...entry.wikiScopes],
      expiresAt: new Date(entry.expiresAtMs).toISOString(),
      revocationEpoch: entry.revocationEpoch,
      source: "per_user",
    };
  }

  function validateConfig() {
    let ok = false;
    try {
      const u = new URL(supabaseUrl);
      const w = new URL(wikiBase);
      const supaOk = u.hostname.endsWith(".supabase.co") || u.hostname.endsWith(".example");
      const wikiOk = w.hostname === "wiki-ai.lovable.app" ||
        w.hostname.endsWith(".lovable.app") || w.hostname.endsWith(".example");
      ok = u.protocol === "https:" && w.protocol === "https:" &&
        !u.username && !u.password && !w.username && !w.password && supaOk && wikiOk;
    } catch { ok = false; }
    if (!ok || !publishableKey || publishableKey.startsWith("sb_secret_") ||
        /service[_-]?role/i.test(publishableKey) || jwtRole(publishableKey) === "service_role" ||
        !chatBase || !wikiBase) {
      throw fail("wiki_session_not_deployed");
    }
  }

  async function mint(authCtx, need, generation) {
    validateConfig();
    const wikiScopes = need === "write" ? ["read", "write"] : ["read"];
    const nonce = randomBytes(32).toString("base64url");
    let assertionData;
    try {
      assertionData = await chatBridgeCall(
        "wiki.session_assertion",
        { purpose: WIKI_SESSION_PURPOSE, nonce, wiki_scopes: wikiScopes },
        { fetchImpl, chatBase, now, subject: authCtx.subject,
          scopes: authCtx.scopes, bridgeSecret },
        { timeoutMs: 15_000 },
      );
    } catch (err) {
      throw translateChatError(err);
    }
    const assertion = assertionData?.assertion;
    if (typeof assertion !== "string" || assertion.length < 16 || assertion.length > 8192 ||
        !(Number(assertionData?.expires_in) > 0)) {
      throw fail("wiki_session_invalid", true);
    }
    let res;
    try {
      res = await fetchImpl(`${wikiBase}/api/mcp/wiki-session`, {
        method: "POST",
        // Aucun Origin, aucun Authorization : le serveur Wiki refuse les
        // origines navigateur (403 browser_origin_refused).
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ assertion, nonce }),
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw fail("wiki_upstream_unavailable", true);
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) throw translateWikiError(res.status, data);

    const accessToken = data?.access_token;
    const wikiUserId = data?.wiki_user_id;
    const scopes = Array.isArray(data?.scopes) ? data.scopes : [];
    const expiresAtMs = typeof data?.expires_at === "string"
      ? Date.parse(data.expires_at) : NaN;
    const epoch = data?.revocation_epoch;
    const t = now();
    const claims = typeof accessToken === "string" ? decodeJwtClaims(accessToken) : null;
    const valid =
      typeof accessToken === "string" && accessToken.length >= 16 &&
      accessToken.length <= 8192 && !accessToken.startsWith("sb_secret_") &&
      !/service[_-]?role/i.test(accessToken) &&
      UUID_RE.test(String(wikiUserId ?? "")) &&
      wikiScopes.every((s) => scopes.includes(`wiki:${s}`)) &&
      Number.isFinite(expiresAtMs) && expiresAtMs > t + EXPIRY_MARGIN_MS &&
      expiresAtMs < t + 24 * 3600 * 1000 &&
      Number.isInteger(epoch) && epoch >= 0 &&
      claims !== null && claims.role === "authenticated" &&
      claims.sub === wikiUserId &&
      (typeof claims.exp !== "number" || claims.exp * 1000 > t + EXPIRY_MARGIN_MS);
    if (!valid) throw fail("wiki_session_invalid", true);

    // Révocation pendant le mint : le jeton n'est ni caché ni rendu.
    if ((generations.get(subjectHash(authCtx.subject)) ?? 0) !== generation) {
      throw fail("wiki_link_revoked");
    }
    const entry = {
      accessToken,
      wikiUserId,
      wikiScopes: scopes.filter((s) => s === "wiki:read" || s === "wiki:write"),
      expiresAtMs,
      revocationEpoch: epoch,
      subjectHash: subjectHash(authCtx.subject),
      authTime: authCtx.authTime ?? null,
      cachedAtMs: t,
      cacheUntilMs: Math.min(expiresAtMs, t + MAX_CACHE_MS) - EXPIRY_MARGIN_MS,
    };
    // Epoch plus grand = anciennes entrées du sujet remplacées.
    for (const [k, e] of cache) {
      if (e.subjectHash === entry.subjectHash &&
          Number.isInteger(e.revocationEpoch) && e.revocationEpoch < epoch) {
        cache.delete(k);
      }
    }
    prune();
    cache.set(keyFor(authCtx.subject, need), entry);
    audit({ event: "wiki_session_minted", subject_hash: entry.subjectHash.slice(0, 16),
      need, revocation_epoch: epoch });
    return publicAuth(entry);
  }

  async function resolveAccessToken(authCtx, need = "read") {
    const subject = authCtx?.subject;
    if (typeof subject !== "string" || !subject || subject.length > 256) {
      throw fail("wiki_account_not_linked");
    }
    if (need !== "read" && need !== "write") throw fail("wiki_session_invalid");
    if (!hasWikiScope(authCtx.scopes, need)) throw fail("wiki_forbidden");
    const key = keyFor(subject, need);
    const t = now();
    const hit = cache.get(key);
    if (hit?.negativeUntil && hit.negativeUntil > t) throw fail("wiki_not_linked");
    if (hit && !hit.negativeUntil && hit.cacheUntilMs > t) return publicAuth(hit);
    if (hit) cache.delete(key);
    if (inflight.has(key)) return inflight.get(key);
    const hash = subjectHash(subject);
    mintingHashes.set(hash, (mintingHashes.get(hash) ?? 0) + 1);
    const generation = generations.get(hash) ?? 0;
    const promise = (async () => {
      try {
        return await mint(authCtx, need, generation);
      } catch (err) {
        if (err?.code === "wiki_not_linked") {
          // Break-glass opérateur : seulement si le sujet est explicitement
          // listé côté hébergeur. Jamais silencieux (source + audit).
          if (operatorFallback?.subjects?.has(subject) &&
              typeof operatorFallback.resolve === "function") {
            const auth = await operatorFallback.resolve();
            if ((generations.get(hash) ?? 0) !== generation) throw fail("wiki_link_revoked");
            if (auth?.url && auth?.key && auth?.accessToken &&
                UUID_RE.test(String(auth.authorId ?? ""))) {
              audit({ event: "wiki_operator_fallback_used",
                subject_hash: subjectHash(subject).slice(0, 16), need });
              return { ...auth, wikiUserId: auth.authorId,
                wikiScopes: need === "write" ? ["wiki:read", "wiki:write"] : ["wiki:read"],
                expiresAt: null, revocationEpoch: null, source: "operator_fallback" };
            }
          }
          if ((generations.get(hash) ?? 0) !== generation) throw fail("wiki_link_revoked");
          prune();
          cache.set(key, { negativeUntil: now() + NEGATIVE_CACHE_MS,
            subjectHash: subjectHash(subject) });
        }
        throw err;
      } finally {
        inflight.delete(key);
        const left = (mintingHashes.get(hash) ?? 1) - 1;
        if (left > 0) mintingHashes.set(hash, left); else mintingHashes.delete(hash);
      }
    })();
    inflight.set(key, promise);
    return promise;
  }

  function peek(authCtx, need = "read") {
    const subject = authCtx?.subject;
    if (typeof subject !== "string" || !subject) return null;
    if (!hasWikiScope(authCtx.scopes, need)) return null;
    const hit = cache.get(keyFor(subject, need));
    if (!hit || hit.negativeUntil || hit.cacheUntilMs <= now()) return null;
    return publicAuth(hit);
  }

  function purgeSubject(subject) {
    if (typeof subject !== "string" || !subject) return;
    const hash = subjectHash(subject);
    generations.set(hash, (generations.get(hash) ?? 0) + 1);
    while (generations.size > 5000) {
      const oldest = [...generations.keys()].find((h) => !mintingHashes.has(h));
      if (!oldest) break;
      generations.delete(oldest);
    }
    for (const [k, e] of cache) if (e.subjectHash === hash) cache.delete(k);
  }

  function purgeAll() {
    cache.clear();
    for (const hash of new Set([...generations.keys(), ...mintingHashes.keys()])) {
      generations.set(hash, (generations.get(hash) ?? 0) + 1);
    }
  }

  function invalidate(authCtx, need = "read") {
    const subject = authCtx?.subject;
    if (typeof subject !== "string" || !subject) return;
    cache.delete(keyFor(subject, need));
  }

  return {
    resolveAccessToken, peek, purgeSubject, purgeAll, invalidate,
    stats: () => ({ cached: cache.size, inflight: inflight.size }),
  };
}
