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
// - La liaison compte passe par /wiki/link (wiki-link.js) : mot de passe
//   du compte Wiki-AI autorisé saisi une fois par l'opérateur, refresh token chiffré
//   AES-256-GCM dans Upstash, rotation persistée CAS. Aucun jeton Wiki
//   dans l'environnement, Git ou le chat ; le legacy env-token est ignoré.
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
  };
}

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
  if (config?.wikiLink) {
    try {
      const auth = await config.wikiLink.resolveAccessToken();
      if (!auth?.url || !auth?.key || !auth?.accessToken ||
          !UUID_RE.test(String(auth.authorId ?? ""))) {
        throw new WikiWriteError("wiki_not_linked",
          "liaison Wiki-AI incomplète (fail-closed) : vérifier /wiki/link côté serveur");
      }
      return auth;
    } catch (err) {
      if (err instanceof WikiWriteError) throw err;
      if (err?.safe === true && typeof err.code === "string") {
        throw new WikiWriteError(err.code, err.message, Boolean(err.retryable));
      }
      throw new WikiWriteError("wiki_not_linked",
        "liaison Wiki-AI indisponible (fail-closed) : vérifier /wiki/link côté serveur");
    }
  }
  throw new WikiWriteError(
    "wiki_not_linked",
    "compte Wiki-AI dédié non lié côté serveur MCP : lier le compte Wiki-AI autorisé sur /wiki/link (jamais de mot de passe ni de jeton dans le chat, Git ou l'environnement). En attendant, wiki.draft_propose prépare le brouillon sans le poster.",
  );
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
    human_validated: false,
    moderation: "direct_publication_no_prior_human_review",
    note: "Article publié immédiatement et publiquement sur Wiki-AI (aucune modération préalable, aucun humain ne l'a relu avant publication). Un admin peut le supprimer ensuite.",
  };
}

// État réel non public (supprimé/archivé par un admin) : retour honnête
// deduplicated, jamais une erreur retryable qui pousserait à republier.
function unpublishedResult({ status, articleId, revisionId, draft, hash, title, lang, slug, deprecated }) {
  return {
    status, posted: true, published: false, deduplicated: true,
    ...(deprecated ? { deprecated_alias: "wiki.draft_post", use_instead: "wiki.article_publish" } : {}),
    article_id: articleId ?? null, revision_id: revisionId,
    space: draft?.space ?? null, title: title ?? draft?.title ?? null,
    lang: lang ?? draft?.lang ?? "fr", slug: slug ?? null, url: null, hash,
    admin_can_delete: true,
    human_validated: false,
    moderation: "direct_publication_no_prior_human_review",
    note: "Article identique déjà publié puis supprimé/archivé (admin) : aucun doublon et aucune republication automatique par retry. Demande à l'utilisateur avant tout nouveau contenu.",
  };
}

async function publishRevision(fetchImpl, auth, revisionId, draft, hash, deduplicated, deprecated) {
  const { res, data } = await rest(fetchImpl, auth, "rpc/publish_revision", {
    method: "POST",
    body: JSON.stringify({ _id: revisionId }),
  });
  if (!res.ok) {
    // 55000 = refus métier B1 (révision deleted / article supprimé ou
    // archivé entre le lookup et la RPC) : état final, pas un retry.
    if (data?.code === "55000") {
      return unpublishedResult({ status: "deleted", articleId: null, revisionId, draft, hash, deprecated });
    }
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
  // B1 idempotent : déjà approved mais archivé/supprimé par un admin ->
  // published=false + statut réel. Ce n'est ni un succès ni un retry.
  if (row?.published === false && ["archived", "deleted"].includes(row?.status)) {
    return unpublishedResult({
      status: row.status, articleId, revisionId, draft, hash,
      lang: row.lang, slug: row.slug ?? null, deprecated,
    });
  }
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
  // 'deleted' : admin_delete_article passe les révisions liées en
  // status='deleted' (article_id=null) pour que le contenu supprimé ne
  // reste pas public via revisions ; le marqueur mcp-hash survit et un
  // retry ne doit jamais republier.
  // Filtre serveur sur le marqueur (hash hex, sûr en ilike) : sans lui,
  // un limit sur les révisions récentes manquerait un tombstone deleted
  // ancien et un retry republierait un article supprimé par un admin.
  const existing = await rest(fetchImpl, auth,
    `revisions?author_id=eq.${auth.authorId}&status=in.(pending,approved,deleted)&comment=ilike.*mcp-hash:${hash}*&select=id,title,status,comment,article_id,slug,lang&order=created_at.desc&limit=50`);
  // Fail-closed : si le lookup d'idempotence échoue, ne JAMAIS insérer
  // (doublon ou republication d'un supprimé possibles sans le savoir).
  if (!existing.res.ok || !Array.isArray(existing.data)) {
    throw new WikiWriteError(
      "wiki_publish_unverified",
      "vérification d'idempotence Wiki-AI impossible (lecture des révisions refusée/en erreur) : rien n'a été posté, réessaie le même appel, ne prétends pas que c'est publié",
      true,
    );
  }
  const dups = existing.data.filter((r) => String(r.comment ?? "").includes(`mcp-hash:${hash}`));
  // Priorité stricte : publié réel > tombstone deleted/archivé (bloque)
  // > staging pending. Un pending plus récent ne doit jamais contourner
  // une suppression admin du même contenu.
  let blocked = null;
  for (const dup of dups.filter((r) => r.status === "approved" || r.status === "deleted")) {
    const article = dup.status === "approved" ? await fetchArticle(fetchImpl, auth, dup.article_id) : null;
    if (article?.status === "published" && article.slug) {
      return publishedResult({ article, revisionId: dup.id, draft, hash, deduplicated: true, deprecated });
    }
    blocked ??= unpublishedResult({
      status: article ? article.status : "deleted",
      articleId: dup.article_id ?? null, revisionId: dup.id, draft, hash,
      title: dup.title, lang: dup.lang ?? draft.lang,
      slug: article?.slug ?? dup.slug ?? null, deprecated,
    });
  }
  if (blocked) return blocked;
  const pending = dups.find((r) => r.status === "pending");
  if (pending) {
    // Staging d'un appel précédent (ex. RPC absente alors) : publier celui-ci.
    return publishRevision(fetchImpl, auth, pending.id, draft, hash, true, deprecated);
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
  // review_note/reviewed_at volontairement NON sélectionnés ni exposés :
  // la RPC de publication directe les remplit automatiquement, les
  // montrer ferait croire à une relecture/validation humaine qui n'a
  // pas eu lieu. comment sert uniquement à détecter le marqueur MCP
  // (jamais exposé).
  const { res, data } = await rest(fetchImpl, auth,
    `revisions?id=eq.${revision_id}&select=id,title,status,lang,kind,article_id,slug,comment,created_at,updated_at`);
  if (!res.ok) throw mapHttpError(res.status, "lecture du statut");
  const row = Array.isArray(data) ? data[0] : null;
  if (!row) throw new WikiWriteError("draft_not_found", "révision introuvable ou non visible par le compte lié");
  const article = row.article_id ? await fetchArticle(fetchImpl, auth, row.article_id) : null;
  const published = article?.status === "published";
  // Statut public normalisé : jamais l'état interne de révision
  // (approved/pending/deleted) tel quel — « approved » est l'étape
  // technique de la RPC, pas une approbation humaine.
  const status = published ? "published"
    : article?.status === "archived" ? "archived"
    : row.status === "deleted" || article?.status === "deleted" ||
        (row.article_id && !article) ? "deleted"
    : "pending";
  const viaMcp = /\[MCP Quantum\]|mcp-hash:/.test(String(row.comment ?? ""));
  return {
    revision_id: row.id, title: row.title ?? null, status,
    revision_status: typeof row.status === "string" ? row.status : null,
    lang: row.lang ?? null, kind: row.kind ?? null,
    article_id: row.article_id ?? null,
    article_status: article?.status ?? (status === "deleted" ? "deleted" : null),
    slug: article?.slug ?? row.slug ?? null,
    url: published && article?.slug ? `${WIKI_BASE}/wiki/${article.lang ?? row.lang}/${article.slug}` : null,
    created_at: row.created_at ?? null, updated_at: row.updated_at ?? null,
    published,
    human_validated: viaMcp ? false : null,
    moderation: viaMcp ? "direct_publication_no_prior_human_review" : "unknown",
    note: (published
      ? "Article public. Un admin peut le supprimer."
      : status === "pending"
        ? "Révision de staging non publiée (publication directe non aboutie) : réessayer wiki.article_publish avec le même contenu approuvé."
        : status === "deleted"
          ? "Article supprimé par un admin : un retry du même contenu ne le republiera jamais."
          : "Article archivé/non public (un admin peut l'avoir archivé).") +
      (viaMcp
        ? " Publication directe via MCP sans relecture humaine préalable : human_validated=false, revision_status est un état interne technique (approved ≠ validé par un humain)."
        : " Origine non marquée MCP : ne pas conclure qu'un humain a validé cet article (human_validated=null)."),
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
