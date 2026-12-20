// Wiki-AI écriture serveur via MCP — pont Supabase (PostgREST + RLS).
//
// Modèle de sécurité (décision Nlox 2026-12-20, publication directe) :
// - Le MCP n'utilise JAMAIS de clé service-role/secret : uniquement la clé
//   publishable (publique) + le jeton utilisateur du compte Wiki-AI lié,
//   donc les policies RLS de Wiki-AI s'appliquent exactement comme dans
//   l'éditeur web (author_id = auth.uid()).
// - wiki.article_publish (alias historique wiki.draft_post) crée une
//   révision de staging puis appelle immédiatement la RPC contrôlée
//   publish_revision : l'article devient PUBLIC tout de suite, sans
//   modération préalable. Les admins peuvent ensuite le supprimer
//   (RPC admin_delete_article côté Wiki-AI). Approbation explicite du
//   contenu exact requise avant l'appel (approved=true), sources https,
//   scan de secrets, idempotence par hash : un retry ne republie pas un
//   article supprimé/archivé par un admin.
// - La liaison compte vit dans l'environnement de l'hébergeur uniquement
//   (jamais dans Git, jamais affichée) :
//     QUANTUM_WIKI_SUPABASE_URL, QUANTUM_WIKI_SUPABASE_PUBLISHABLE_KEY,
//     QUANTUM_WIKI_REFRESH_TOKEN (durable, préféré) ou
//     QUANTUM_WIKI_ACCESS_TOKEN (court, repli).
//   Sans liaison, les outils échouent avec l'erreur typée wiki_not_linked
//   (aucun faux succès) et wiki.draft_propose reste le repli hors-ligne.
// - Zones interdites en écriture : admin, settings, signature, approvals,
//   chat, browser. Seuls wiki et edukids ont des articles serveur ;
//   les autres spaces sont locaux (localStorage) et refusés en posting.
// - Articles et commentaires : publication immédiate côté Wiki-AI, donc
//   approbation explicite de l'utilisateur requise (approved=true).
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
    throw new WikiWriteError("sources_required", "au moins une source {title, url} https est requise pour publier un article sourcé");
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
    throw new WikiWriteError("space_not_postable", `le space ${space} n'a pas d'articles serveur (données locales); utilise wiki.draft_propose ou publie dans wiki/edukids`);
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
    // Refus dur : une clé secret contournerait la RLS et l'attribution
    // auteur. Le pont n'accepte que la clé publishable + jeton utilisateur,
    // la publication directe passe par la RPC contrôlée publish_revision.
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

function assertApproved(args) {
  if (args?.approved !== true) {
    throw new WikiWriteError(
      "approval_required",
      "un article Wiki-AI est publié immédiatement et publiquement: montrer le titre, le résumé, le corps exact et les sources à l'utilisateur et n'appeler qu'après son approbation explicite (approved=true)",
    );
  }
}

async function fetchArticle(fetchImpl, auth, articleId) {
  if (!articleId || !UUID_RE.test(String(articleId))) return null;
  const { res, data } = await rest(fetchImpl, auth,
    `articles?id=eq.${articleId}&select=id,title,slug,lang,status,author_id`);
  if (!res.ok) return null;
  return Array.isArray(data) ? data[0] ?? null : null;
}

function publishedResult({ article, revisionId, draft, hash, deduplicated, deprecated }) {
  const slug = article.slug;
  const lang = article.lang ?? draft?.lang ?? "fr";
  return {
    status: "published", posted: true, published: true, deduplicated,
    ...(deprecated ? { deprecated_alias: "wiki.draft_post", use_instead: "wiki.article_publish" } : {}),
    article_id: article.id, revision_id: revisionId,
    space: draft?.space ?? null, title: article.title ?? draft?.title ?? null,
    lang, slug, url: `${WIKI_BASE}/wiki/${lang}/${slug}`, hash,
    admin_can_delete: true,
    note: "Article publié immédiatement et publiquement sur Wiki-AI (aucune modération préalable). Un admin peut le supprimer ensuite.",
  };
}

async function publishRevision(fetchImpl, auth, revisionId, draft, hash, deduplicated, deprecated) {
  const { res, data } = await rest(fetchImpl, auth, "rpc/publish_revision", {
    method: "POST",
    body: JSON.stringify({ _id: revisionId }),
  });
  if (!res.ok) {
    if (res.status === 404) {
      throw new WikiWriteError(
        "wiki_publish_unavailable",
        `publication directe Wiki-AI non déployée côté serveur (RPC publish_revision absente): révision ${revisionId} conservée non publique, réessaie le même appel après déploiement Wiki-AI, ne prétends pas que c'est publié`,
        true,
      );
    }
    throw mapHttpError(res.status, "publication directe de l'article");
  }
  const row = Array.isArray(data) ? data[0] : data;
  const articleId = row?.article_id ?? row?.id ?? null;
  if (row?.published !== true || !articleId) {
    throw new WikiWriteError(
      "wiki_publish_unverified",
      `réponse Wiki-AI sans preuve de publication pour la révision ${revisionId}: vérifier avec wiki.draft_status avant de réessayer, ne prétends pas que c'est publié`,
      true,
    );
  }
  const article = await fetchArticle(fetchImpl, auth, articleId);
  if (!article || article.status !== "published" || !article.slug) {
    throw new WikiWriteError(
      "wiki_publish_unverified",
      `article ${articleId} non confirmé public après publication: vérifier avec wiki.draft_status avant de réessayer`,
      true,
    );
  }
  return publishedResult({ article, revisionId, draft, hash, deduplicated, deprecated });
}

export async function wikiArticlePublish(fetchImpl, config, args, { deprecated = false } = {}) {
  assertApproved(args);
  const draft = validateDraftPost(args);
  const hash = draftHash(draft);
  const auth = await resolveAuth(fetchImpl, config);
  // Idempotence : même auteur + même hash déjà staging/publié => pas de doublon.
  // Un article supprimé/archivé par un admin n'est JAMAIS republié par un retry.
  const existing = await rest(fetchImpl, auth,
    `revisions?author_id=eq.${auth.authorId}&status=in.(pending,approved)&select=id,title,status,comment,article_id,slug,lang&order=created_at.desc&limit=50`);
  if (existing.res.ok && Array.isArray(existing.data)) {
    const dup = existing.data.find((r) => String(r.comment ?? "").includes(`mcp-hash:${hash}`));
    if (dup?.status === "approved") {
      const article = await fetchArticle(fetchImpl, auth, dup.article_id);
      if (article?.status === "published" && article.slug) {
        return publishedResult({ article, revisionId: dup.id, draft, hash, deduplicated: true, deprecated });
      }
      return {
        status: article ? article.status : "deleted", posted: true, published: false,
        deduplicated: true, article_id: dup.article_id ?? null, revision_id: dup.id,
        space: draft.space, title: dup.title, lang: dup.lang ?? draft.lang,
        slug: article?.slug ?? dup.slug ?? null, hash, admin_can_delete: true,
        note: "Article identique déjà publié puis supprimé/archivé (admin) : aucun doublon et aucune republication automatique par retry. Demande à l'utilisateur avant tout nouveau contenu.",
      };
    }
    if (dup?.status === "pending") {
      // Staging d'un appel précédent (ex. RPC absente alors) : publier celui-ci.
      return publishRevision(fetchImpl, auth, dup.id, draft, hash, true, deprecated);
    }
  }
  const marker = `[MCP Quantum] publication directe space:${draft.space}${draft.age_range ? ` age:${draft.age_range}` : ""} mcp-hash:${hash}`;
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
  if (!res.ok) throw mapHttpError(res.status, "création de la révision de staging");
  const row = Array.isArray(data) ? data[0] : data;
  if (!row?.id) throw new WikiWriteError("wiki_upstream_unavailable", "réponse Wiki-AI sans identifiant de révision: vérifier avant de reposter, rien n'est confirmé publié", true);
  // Publication immédiate et publique (décision Nlox 2026-12-20).
  return publishRevision(fetchImpl, auth, row.id, draft, hash, false, deprecated);
}

// Alias historique : même publication directe, nom déprécié.
export async function wikiDraftPost(fetchImpl, config, args) {
  return wikiArticlePublish(fetchImpl, config, args, { deprecated: true });
}

export async function wikiDraftStatus(fetchImpl, config, { revision_id }) {
  if (!UUID_RE.test(String(revision_id ?? ""))) throw new WikiWriteError("validation", "revision_id: UUID requis");
  const auth = await resolveAuth(fetchImpl, config);
  const { res, data } = await rest(fetchImpl, auth,
    `revisions?id=eq.${revision_id}&select=id,title,status,lang,kind,article_id,slug,created_at,updated_at,review_note,reviewed_at`);
  if (!res.ok) throw mapHttpError(res.status, "lecture du statut");
  const row = Array.isArray(data) ? data[0] : null;
  if (!row) throw new WikiWriteError("draft_not_found", "révision introuvable ou non visible par le compte lié");
  const article = row.article_id ? await fetchArticle(fetchImpl, auth, row.article_id) : null;
  const published = article?.status === "published";
  return {
    revision_id: row.id, title: row.title, status: row.status, lang: row.lang, kind: row.kind,
    article_id: row.article_id ?? null,
    article_status: article?.status ?? (row.article_id ? "deleted" : null),
    slug: article?.slug ?? row.slug ?? null,
    url: published && article?.slug ? `${WIKI_BASE}/wiki/${article.lang ?? row.lang}/${article.slug}` : null,
    created_at: row.created_at, updated_at: row.updated_at,
    review_note: row.review_note || null, reviewed_at: row.reviewed_at,
    published,
    note: published
      ? "Article public. Un admin peut le supprimer."
      : row.status === "pending"
        ? "Révision de staging non publiée (publication directe non aboutie) : réessayer wiki.article_publish avec le même contenu approuvé."
        : "Article non public (supprimé/archivé ou jamais publié).",
  };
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
