// Wiki-AI écriture serveur via MCP — pont Supabase (PostgREST + RLS).
//
// Modèle de sécurité (lot 2026-12-20) :
// - Le MCP n'utilise JAMAIS de clé service-role/secret : uniquement la clé
//   publishable (publique) + le jeton utilisateur du compte Wiki-AI lié,
//   donc les policies RLS de Wiki-AI s'appliquent exactement comme dans
//   l'éditeur web (author_id = auth.uid()).
// - wiki.draft_post insère une ligne `revisions` status="pending" :
//   révision en attente de modération, JAMAIS publication directe.
// - La liaison compte vit dans l'environnement de l'hébergeur uniquement
//   (jamais dans Git, jamais affichée) :
//     QUANTUM_WIKI_SUPABASE_URL, QUANTUM_WIKI_SUPABASE_PUBLISHABLE_KEY,
//     QUANTUM_WIKI_REFRESH_TOKEN (durable, préféré) ou
//     QUANTUM_WIKI_ACCESS_TOKEN (court, repli).
//   Sans liaison, les outils échouent avec l'erreur typée wiki_not_linked
//   (aucun faux succès) et wiki.draft_propose reste le repli hors-ligne.
// - Zones interdites en écriture : admin, settings, signature, approvals,
//   chat, browser. Seuls wiki et edukids ont une file de révisions serveur ;
//   les autres spaces sont locaux (localStorage) et refusés en posting.
// - Commentaires : publication immédiate côté Wiki-AI, donc approbation
//   explicite de l'utilisateur requise (approved=true) avant l'appel.
import { createHash } from "node:crypto";
import { WIKI_BASE, WIKI_SPACES, WIKI_WRITE_FORBIDDEN } from "./ecosystem.js";

export class WikiWriteError extends Error {
  constructor(code, message, retryable = false) {
    super(message);
    this.name = "WikiWriteError";
    this.code = code;
    this.retryable = retryable;
    this.safe = true; // message sûr à montrer à l'IA (aucun détail amont)
  }
}

const POSTABLE_SPACES = ["wiki", "edukids"];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SECRET_LIKE =
  /(sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[A-Z0-9]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|sb_secret_[A-Za-z0-9_-]{8,}|service_role|Bearer\s+[A-Za-z0-9._-]{20,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|password\s*[:=]\s*\S+|-----BEGIN [A-Z ]*PRIVATE KEY-----)/i;

function assertNoSecret(label, value) {
  if (typeof value === "string" && SECRET_LIKE.test(value)) {
    throw new WikiWriteError("secret_detected", `contenu refusé: motif de secret détecté dans ${label}; retire le secret et réessaie`);
  }
}

function cleanSources(sources) {
  if (!Array.isArray(sources) || sources.length < 1) {
    throw new WikiWriteError("sources_required", "au moins une source {title, url} https est requise pour poster un brouillon sourcé");
  }
  if (sources.length > 20) throw new WikiWriteError("validation", "20 sources maximum");
  return sources.map((s, i) => {
    const title = String(s?.title ?? "").trim().slice(0, 300);
    const url = String(s?.url ?? "").trim();
    let parsed;
    try { parsed = new URL(url); } catch { throw new WikiWriteError("validation", `source ${i + 1}: URL invalide`); }
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
      throw new WikiWriteError("validation", `source ${i + 1}: URL https sans identifiants requise`);
    }
    assertNoSecret(`source ${i + 1}`, title);
    assertNoSecret(`source ${i + 1}`, url);
    return { title: title || parsed.hostname, url };
  });
}

export function validateDraftPost(args = {}) {
  const space = args.space ?? "wiki";
  if (!WIKI_SPACES.some((s) => s.id === space)) {
    throw new WikiWriteError("unknown_space", `space inconnu: ${space} (parmi: ${WIKI_SPACES.map((s) => s.id).join(", ")})`);
  }
  if (WIKI_WRITE_FORBIDDEN.includes(space)) {
    throw new WikiWriteError("forbidden_space", `écriture interdite dans le space ${space} (admin/settings/signature/approvals/chat/browser)`);
  }
  if (!POSTABLE_SPACES.includes(space)) {
    throw new WikiWriteError("space_not_postable", `le space ${space} n'a pas de file de révisions serveur (données locales); utilise wiki.draft_propose ou poste dans wiki/edukids`);
  }
  const title = String(args.title ?? "").trim();
  const summary = String(args.summary ?? "").trim();
  const body = String(args.body ?? "");
  const lang = args.lang ?? "fr";
  if (title.length < 3 || title.length > 200) throw new WikiWriteError("validation", "title: 3 à 200 caractères");
  if (summary.length < 10 || summary.length > 500) throw new WikiWriteError("validation", "summary: 10 à 500 caractères (règle éditeur Wiki-AI)");
  if (body.trim().length < 20 || body.length > 20000) throw new WikiWriteError("validation", "body: 20 à 20000 caractères");
  if (!["fr", "en"].includes(lang)) throw new WikiWriteError("validation", "lang: fr ou en");
  if (space === "edukids" && !args.age_range) {
    throw new WikiWriteError("validation", "age_range requis pour EduKids (ex. 6-8, 9-11, 12-14, 15+)");
  }
  assertNoSecret("title", title);
  assertNoSecret("summary", summary);
  assertNoSecret("body", body);
  const sources = cleanSources(args.sources);
  const comment = String(args.comment ?? "").trim().slice(0, 200);
  assertNoSecret("comment", comment);
  return { space, title, summary, body, lang, sources, comment, age_range: args.age_range ?? null };
}

export function draftHash(d) {
  return createHash("sha256")
    .update(JSON.stringify([d.space, d.lang, d.title, d.summary, d.body, d.sources.map((s) => s.url)]))
    .digest("hex");
}

// ---- Liaison compte -------------------------------------------------------

export function wikiWriteConfigFromEnv(env = process.env) {
  return {
    supabaseUrl: env.QUANTUM_WIKI_SUPABASE_URL ?? "",
    publishableKey: env.QUANTUM_WIKI_SUPABASE_PUBLISHABLE_KEY ?? "",
    refreshToken: env.QUANTUM_WIKI_REFRESH_TOKEN ?? "",
    accessToken: env.QUANTUM_WIKI_ACCESS_TOKEN ?? "",
  };
}

function assertLinked(config) {
  const url = String(config?.supabaseUrl ?? "").replace(/\/+$/, "");
  const key = String(config?.publishableKey ?? "");
  if (!url || !key || !(config?.refreshToken || config?.accessToken)) {
    throw new WikiWriteError(
      "wiki_not_linked",
      "compte Wiki-AI non lié côté serveur MCP: définir QUANTUM_WIKI_SUPABASE_URL, QUANTUM_WIKI_SUPABASE_PUBLISHABLE_KEY et QUANTUM_WIKI_REFRESH_TOKEN dans l'environnement de l'hébergeur (jamais dans le chat ni Git). En attendant, wiki.draft_propose prépare le brouillon sans le poster.",
    );
  }
  let parsed;
  try { parsed = new URL(url); } catch { throw new WikiWriteError("wiki_config_invalid", "QUANTUM_WIKI_SUPABASE_URL invalide"); }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
    throw new WikiWriteError("wiki_config_invalid", "QUANTUM_WIKI_SUPABASE_URL doit être une URL https sans identifiants");
  }
  if (key.startsWith("sb_secret_") || /service_role/.test(key)) {
    // Refus dur : une clé secret contournerait la RLS (publication directe
    // possible). Le pont n'accepte que la clé publishable + jeton utilisateur.
    throw new WikiWriteError("wiki_config_invalid", "clé secret/service-role refusée: utiliser la clé publishable Wiki-AI, la RLS doit s'appliquer");
  }
  return { url, key };
}

function jwtSubject(token) {
  try {
    const payload = JSON.parse(Buffer.from(String(token).split(".")[1], "base64url").toString("utf8"));
    return typeof payload?.sub === "string" && UUID_RE.test(payload.sub) ? payload.sub : null;
  } catch { return null; }
}

// Cache mémoire du jeton échangé (instance chaude). Supabase fait tourner le
// refresh token à chaque échange : le nouveau est gardé en mémoire seulement,
// un redémarrage repart du jeton d'environnement (fenêtre de grâce Supabase).
let tokenCache = null;

async function httpJson(fetchImpl, url, init) {
  let res;
  try {
    res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(10000) });
  } catch {
    throw new WikiWriteError("wiki_upstream_unavailable", "Wiki-AI/Supabase injoignable, réessaie une fois puis signale", true);
  }
  const data = await res.json().catch(() => null);
  return { res, data };
}

function mapHttpError(status, what) {
  if (status === 401 || status === 403) {
    return new WikiWriteError("wiki_auth_expired", `liaison Wiki-AI expirée ou refusée (${what}): relier le compte côté serveur, ne pas réessayer en boucle`);
  }
  if (status === 429) return new WikiWriteError("wiki_rate_limited", "Wiki-AI limite les requêtes, réessaie plus tard", true);
  if (status >= 500) return new WikiWriteError("wiki_upstream_unavailable", `Wiki-AI/Supabase en erreur (${what}), réessaie une fois`, true);
  return new WikiWriteError("wiki_validation", `Wiki-AI a refusé la demande (${what}, HTTP ${status}): vérifier les champs, rien n'a été posté`);
}

async function resolveAuth(fetchImpl, config) {
  const { url, key } = assertLinked(config);
  if (config.refreshToken) {
    const cacheKey = createHash("sha256").update(config.refreshToken).digest("hex");
    if (tokenCache?.cacheKey === cacheKey && tokenCache.expiresAt > Date.now() + 30000) return tokenCache.auth;
    const { res, data } = await httpJson(fetchImpl, `${url}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: { apikey: key, "content-type": "application/json" },
      body: JSON.stringify({ refresh_token: tokenCache?.cacheKey === cacheKey ? tokenCache.refreshToken : config.refreshToken }),
    });
    if (!res.ok || !data?.access_token) throw mapHttpError(res.status, "renouvellement de session");
    const auth = { url, key, accessToken: data.access_token, authorId: data.user?.id ?? jwtSubject(data.access_token) };
    if (!auth.authorId || !UUID_RE.test(auth.authorId)) throw new WikiWriteError("wiki_auth_expired", "session Wiki-AI sans identifiant utilisateur, relier le compte");
    tokenCache = {
      cacheKey, auth,
      refreshToken: data.refresh_token ?? config.refreshToken,
      expiresAt: Date.now() + Math.max(60, Number(data.expires_in) || 3600) * 1000,
    };
    return auth;
  }
  const authorId = jwtSubject(config.accessToken);
  if (!authorId) throw new WikiWriteError("wiki_auth_expired", "jeton Wiki-AI illisible ou expiré: préférer QUANTUM_WIKI_REFRESH_TOKEN");
  return { url, key, accessToken: config.accessToken, authorId };
}

async function rest(fetchImpl, auth, path, init = {}) {
  const { res, data } = await httpJson(fetchImpl, `${auth.url}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: auth.key,
      authorization: `Bearer ${auth.accessToken}`,
      "content-type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  return { res, data };
}

// ---- Outils ---------------------------------------------------------------

export async function wikiDraftPost(fetchImpl, config, args) {
  const draft = validateDraftPost(args);
  const hash = draftHash(draft);
  const auth = await resolveAuth(fetchImpl, config);
  // Idempotence : même auteur + même hash déjà en attente => pas de doublon.
  const existing = await rest(fetchImpl, auth,
    `revisions?author_id=eq.${auth.authorId}&status=eq.pending&select=id,title,status,comment,created_at&order=created_at.desc&limit=50`);
  if (existing.res.ok && Array.isArray(existing.data)) {
    const dup = existing.data.find((r) => String(r.comment ?? "").includes(`mcp-hash:${hash}`));
    if (dup) {
      return { status: "pending", posted: true, deduplicated: true, published: false, revision_id: dup.id, space: draft.space, title: dup.title, hash, review_url: `${WIKI_BASE}/profile`, note: "Brouillon identique déjà en révision en attente: aucun doublon créé, rien n'est publié." };
    }
  }
  const marker = `[MCP Quantum] space:${draft.space}${draft.age_range ? ` age:${draft.age_range}` : ""} mcp-hash:${hash}`;
  const { res, data } = await rest(fetchImpl, auth, "revisions", {
    method: "POST",
    headers: { prefer: "return=representation" },
    body: JSON.stringify({
      title: draft.title,
      summary: draft.summary,
      content: draft.body,
      refs: draft.sources,
      comment: (draft.comment ? `${draft.comment} ` : "") + marker,
      ai_assisted: true,
      status: "pending",
      author_id: auth.authorId,
      kind: "create",
      lang: draft.lang,
      article_id: null,
      category_id: null,
    }),
  });
  if (!res.ok) throw mapHttpError(res.status, "création de la révision");
  const row = Array.isArray(data) ? data[0] : data;
  if (!row?.id) throw new WikiWriteError("wiki_upstream_unavailable", "réponse Wiki-AI sans identifiant de révision: vérifier avec wiki.draft_status avant de reposter", true);
  return {
    status: "pending", posted: true, deduplicated: false, published: false,
    revision_id: row.id, space: draft.space, title: draft.title, lang: draft.lang, hash,
    sources: draft.sources.length, review_url: `${WIKI_BASE}/profile`,
    note: "Brouillon posté en révision en attente de modération Wiki-AI. Jamais publié directement: un humain relit et approuve dans Wiki-AI.",
  };
}

export async function wikiDraftStatus(fetchImpl, config, { revision_id }) {
  if (!UUID_RE.test(String(revision_id ?? ""))) throw new WikiWriteError("validation", "revision_id: UUID requis");
  const auth = await resolveAuth(fetchImpl, config);
  const { res, data } = await rest(fetchImpl, auth,
    `revisions?id=eq.${revision_id}&select=id,title,status,lang,kind,created_at,updated_at,review_note,reviewed_at`);
  if (!res.ok) throw mapHttpError(res.status, "lecture du statut");
  const row = Array.isArray(data) ? data[0] : null;
  if (!row) throw new WikiWriteError("draft_not_found", "révision introuvable ou non visible par le compte lié");
  return { revision_id: row.id, title: row.title, status: row.status, lang: row.lang, kind: row.kind, created_at: row.created_at, updated_at: row.updated_at, review_note: row.review_note || null, reviewed_at: row.reviewed_at, published: row.status === "approved" };
}

async function publishedArticle(fetchImpl, auth, articleId) {
  if (!UUID_RE.test(String(articleId ?? ""))) throw new WikiWriteError("validation", "article_id: UUID requis");
  const { res, data } = await rest(fetchImpl, auth, `articles?id=eq.${articleId}&select=id,title,status,lang`);
  if (!res.ok) throw mapHttpError(res.status, "lecture de l'article");
  const row = Array.isArray(data) ? data[0] : null;
  if (!row) throw new WikiWriteError("article_not_found", "article introuvable");
  if (row.status !== "published") throw new WikiWriteError("article_not_published", "seuls les articles publiés acceptent commentaires et favoris via MCP");
  return row;
}

export async function wikiCommentPost(fetchImpl, config, { article_id, body, approved }) {
  const text = String(body ?? "").trim();
  if (text.length < 1 || text.length > 2000) throw new WikiWriteError("validation", "body: 1 à 2000 caractères");
  assertNoSecret("commentaire", text);
  if (approved !== true) {
    throw new WikiWriteError("approval_required", "un commentaire Wiki-AI est visible immédiatement: montrer le texte exact à l'utilisateur et n'appeler qu'après son approbation (approved=true)");
  }
  const auth = await resolveAuth(fetchImpl, config);
  const article = await publishedArticle(fetchImpl, auth, article_id);
  const { res, data } = await rest(fetchImpl, auth, "comments", {
    method: "POST",
    headers: { prefer: "return=representation" },
    body: JSON.stringify({ article_id: article.id, author_id: auth.authorId, body: text }),
  });
  if (!res.ok) throw mapHttpError(res.status, "création du commentaire");
  const row = Array.isArray(data) ? data[0] : data;
  return { posted: true, comment_id: row?.id ?? null, article_id: article.id, hidden: Boolean(row?.hidden), note: row?.hidden ? "Commentaire masqué par la modération Wiki-AI." : "Commentaire publié sous le compte lié (approuvé par l'utilisateur)." };
}

export async function wikiFavorite(fetchImpl, config, { article_id }, add) {
  const auth = await resolveAuth(fetchImpl, config);
  const article = await publishedArticle(fetchImpl, auth, article_id);
  if (add) {
    const { res, data } = await rest(fetchImpl, auth, "favorites", {
      method: "POST",
      headers: { prefer: "resolution=ignore-duplicates,return=representation" },
      body: JSON.stringify({ user_id: auth.authorId, article_id: article.id }),
    });
    if (!res.ok) throw mapHttpError(res.status, "ajout du favori");
    return { favorite: true, article_id: article.id, already: Array.isArray(data) && data.length === 0 };
  }
  const { res, data } = await rest(fetchImpl, auth,
    `favorites?user_id=eq.${auth.authorId}&article_id=eq.${article.id}`, {
      method: "DELETE", headers: { prefer: "return=representation" },
    });
  if (!res.ok) throw mapHttpError(res.status, "retrait du favori");
  return { favorite: false, article_id: article.id, removed: Array.isArray(data) && data.length > 0 };
}
