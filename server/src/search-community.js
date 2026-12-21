// Backend communautaire Quantum Search, hébergé DANS le serveur MCP
// (lot 2026-12-21, autorisation Nlox de passer outre le contrôle sur
// quantum-mcp e092f4f). Search n'a pas de backend compte public propre :
// le catalogue communautaire vit donc dans le store durable du MCP
// (Upstash en production, même store que l'OAuth/révocation), sous le
// compte Quantum (sub de l'autorisation MCP). Aucun wallet, 100 %
// gratuit, aucun nouvel hébergeur, aucune variable à poser.
//
// Modèle (contrat docs/13-ajouts-communautaires.md, formes identiques
// au contrat Chat) :
// - index métadonnées borné (MAX_ADDONS), fiche complète par ajout
//   (contenu déclaratif déjà validé/scanné par community.js avant
//   l'appel : ce module re-vérifie les bornes, défense en profondeur) ;
// - publication directe publique sans modération préalable, auteur =
//   sub, idempotence (auteur, idempotency_key) : un retry rend le même
//   ajout, et ne republie JAMAIS un ajout retiré (community_withdrawn) ;
// - installations par compte (device_applied inconnu = null côté MCP :
//   l'app synchronise via GET /community/search/catalog) ;
// - retrait de publication : auteur seul ; les installations existantes
//   deviennent inactives (catalogue/lecture ne rendent que published) ;
// - quota 20 publications/jour/compte (comme Quantum Chat) ;
// - aucune donnée d'appareil (historique, favoris, QSYNC1, cookies)
//   ne transite ici ; author_subject n'est jamais rendu (whitelist
//   community.js + endpoint public sans ce champ).
import { createHash, randomUUID } from "node:crypto";
import { updateStoreValue } from "./store.js";
import { CommunityError } from "./community.js";

const INDEX_KEY = "qsearch:community:index:v1";
const addonKey = (id) => `qsearch:community:addon:${id}`;
const installsKey = (subjectHash) => `qsearch:community:installs:${subjectHash}`;
const idemKey = (subjectHash, keyHash) => `qsearch:community:idem:${subjectHash}:${keyHash}`;
const publishDayKey = (subjectHash, day) => `qsearch:community:pub:${subjectHash}:${day}`;

// TTL long renouvelé à chaque écriture (cas exige un TTL à la création ;
// pas de clé immortelle accidentelle). 10 ans, rafraîchi aux mutations.
const LONG_TTL_SEC = 315576000;
export const SEARCH_COMMUNITY_MAX_ADDONS = 500;
export const SEARCH_COMMUNITY_MAX_PUBLISH_PER_DAY = 20;

const sha256 = (v) => createHash("sha256").update(String(v)).digest("hex");
const subjectHashOf = (subject) => sha256(`qsearch-community:${subject}`);

function requireSubject(ctx) {
  if (typeof ctx?.subject !== "string" || !ctx.subject) {
    throw new CommunityError("community_account_not_linked",
      "Aucun compte Quantum lié à cette autorisation MCP : reconnecte le MCP avec ton compte Quantum.",
      { hint: "Une seule page d'auth Quantum connecte tout l'écosystème (URL du MCP seulement)." });
  }
  return ctx.subject;
}

const metaOf = (record) => {
  const { content, author_subject, ...meta } = record;
  return meta;
};

async function loadIndex(store) {
  const index = await store.get(INDEX_KEY);
  return index && Array.isArray(index.addons) ? index : { addons: [] };
}

async function loadInstalls(store, subjectHash) {
  const value = await store.get(installsKey(subjectHash));
  return Array.isArray(value?.addon_ids) ? value.addon_ids : [];
}

function relevanceScore(meta, query) {
  if (!query) return 0;
  const q = query.toLowerCase();
  const hay = `${meta.title ?? ""} ${meta.summary ?? ""} ${(meta.tags ?? []).join(" ")}`.toLowerCase();
  if ((meta.title ?? "").toLowerCase().includes(q)) return 3;
  if ((meta.tags ?? []).some((t) => t.includes(q))) return 2;
  return hay.includes(q) ? 1 : 0;
}

export function createSearchCommunityBackend({ store, now = () => Date.now(), publicBase = null } = {}) {
  if (!store || typeof store.get !== "function" || typeof store.cas !== "function") {
    throw new Error("search-community: store avec cas requis");
  }
  const isoNow = () => new Date(now()).toISOString();
  const addonUrl = (id) => (publicBase ? `${publicBase}/community/search/addons/${id}` : null);

  async function catalog(args, ctx) {
    const subject = requireSubject(ctx);
    const [index, installedIds] = await Promise.all([
      loadIndex(store), loadInstalls(store, subjectHashOf(subject)),
    ]);
    const installed = new Set(installedIds);
    let rows = index.addons.filter((m) => m.status === "published");
    if (args.kind) rows = rows.filter((m) => m.kind === args.kind);
    if (args.tag) rows = rows.filter((m) => (m.tags ?? []).includes(args.tag));
    if (args.query) {
      rows = rows
        .map((m) => ({ m, score: relevanceScore(m, args.query) }))
        .filter((r) => r.score > 0)
        .sort((a, b) => b.score - a.score
          || String(b.m.created_at).localeCompare(String(a.m.created_at)))
        .map((r) => r.m);
    } else if (args.sort === "popular") {
      rows = [...rows].sort((a, b) => (b.installs_count ?? 0) - (a.installs_count ?? 0)
        || String(b.created_at).localeCompare(String(a.created_at)));
    } else {
      rows = [...rows].sort((a, b) =>
        String(b.created_at).localeCompare(String(a.created_at)));
    }
    const limit = Number.isInteger(args.limit) ? args.limit : 20;
    return {
      total: rows.length,
      addons: rows.slice(0, limit).map((m) => ({
        ...m, installed: installed.has(m.addon_id), url: addonUrl(m.addon_id),
      })),
    };
  }

  async function read(args, ctx) {
    const subject = requireSubject(ctx);
    const record = await store.get(addonKey(args.addon_id));
    if (!record || record.status !== "published") {
      throw new CommunityError("community_not_found",
        "Ajout communautaire Quantum Search introuvable (id inconnu ou retiré).",
        { hint: "Cherche l'id exact via search.community_catalog." });
    }
    const installedIds = await loadInstalls(store, subjectHashOf(subject));
    return {
      addon: {
        ...metaOf(record), content: record.content,
        installed: installedIds.includes(record.addon_id),
        url: addonUrl(record.addon_id),
      },
    };
  }

  async function publish(args, ctx, idempotencyKey) {
    const subject = requireSubject(ctx);
    const subjectHash = subjectHashOf(subject);
    const idem = idemKey(subjectHash, sha256(idempotencyKey));
    const prior = await store.get(idem);
    if (prior?.addon_id) {
      const existing = await store.get(addonKey(prior.addon_id));
      if (existing && existing.status === "published"
          && existing.content_sha256 === args.content_sha256) {
        return { published: true, deduplicated: true,
          addon: { ...metaOf(existing), url: addonUrl(existing.addon_id) } };
      }
      // Retry après retrait (ou contenu différent sous la même clé) :
      // jamais de republication.
      throw new CommunityError("community_withdrawn",
        "Cette idempotency_key correspond à un ajout retiré ou différent : un retry ne republie jamais un ajout retiré.",
        { hint: "Publie un nouvel ajout avec une nouvelle idempotency_key si l'utilisateur le souhaite ; ne réessaie pas cette clé." });
    }
    const day = isoNow().slice(0, 10);
    const count = await store.incr(publishDayKey(subjectHash, day), 90000);
    if (count > SEARCH_COMMUNITY_MAX_PUBLISH_PER_DAY) {
      throw new CommunityError("community_rate_limited",
        `Quota communautaire Quantum Search atteint (${SEARCH_COMMUNITY_MAX_PUBLISH_PER_DAY} publications/jour/compte).`,
        { retryable: true, hint: "Réessaie demain, ou retire un ajout existant." });
    }
    const index = await loadIndex(store);
    if (index.addons.filter((m) => m.status === "published").length
        >= SEARCH_COMMUNITY_MAX_ADDONS) {
      throw new CommunityError("community_rate_limited",
        "Catalogue communautaire Quantum Search plein pour le moment.",
        { retryable: true, hint: "Réessaie plus tard ; rien n'a été publié." });
    }
    const at = isoNow();
    const record = {
      addon_id: randomUUID(),
      project: "search",
      kind: args.kind, title: args.title, summary: args.summary,
      description: args.description ?? null, version: args.version,
      tags: args.tags ?? [], author_name: null,
      author_subject: subject,
      license: args.license ?? null, source_url: args.source_url ?? null,
      declared_permissions: args.declared_permissions ?? [],
      status: "published", installs_count: 0,
      content_sha256: args.content_sha256,
      content: args.content,
      created_at: at, updated_at: at,
    };
    // Réserver l'idempotence d'abord (setIfAbsent) : deux publish
    // concurrents même clé = un seul ajout.
    const reserved = await store.setIfAbsent(idem,
      { addon_id: record.addon_id, content_sha256: record.content_sha256 },
      LONG_TTL_SEC);
    if (!reserved) {
      const winner = await store.get(idem);
      const existing = winner?.addon_id
        ? await store.get(addonKey(winner.addon_id)) : null;
      if (existing && existing.status === "published") {
        return { published: true, deduplicated: true,
          addon: { ...metaOf(existing), url: addonUrl(existing.addon_id) } };
      }
      throw new CommunityError("community_withdrawn",
        "Cette idempotency_key correspond à un ajout retiré : un retry ne le republie jamais.",
        { hint: "Utilise une nouvelle idempotency_key pour un nouvel ajout." });
    }
    await store.set(addonKey(record.addon_id), record, LONG_TTL_SEC);
    await updateStoreValue(store, INDEX_KEY, (current) => {
      const addons = Array.isArray(current?.addons) ? current.addons : [];
      if (addons.some((m) => m.addon_id === record.addon_id)) return undefined;
      return { value: { addons: [...addons, metaOf(record)] }, ttlSec: LONG_TTL_SEC };
    }, { ttlSec: LONG_TTL_SEC });
    return { published: true, deduplicated: false,
      addon: { ...metaOf(record), url: addonUrl(record.addon_id) } };
  }

  async function install(args, ctx) {
    const subject = requireSubject(ctx);
    const subjectHash = subjectHashOf(subject);
    const record = await store.get(addonKey(args.addon_id));
    if (!record || record.status !== "published") {
      throw new CommunityError("community_not_found",
        "Ajout communautaire Quantum Search introuvable (id inconnu ou retiré) : rien installé.",
        { hint: "Cherche l'id exact via search.community_catalog." });
    }
    let already = false;
    await updateStoreValue(store, installsKey(subjectHash), (current) => {
      const ids = Array.isArray(current?.addon_ids) ? current.addon_ids : [];
      already = ids.includes(args.addon_id);
      if (already) return undefined;
      return { value: { addon_ids: [...ids, args.addon_id] }, ttlSec: LONG_TTL_SEC };
    }, { ttlSec: LONG_TTL_SEC });
    if (!already) {
      await updateStoreValue(store, addonKey(args.addon_id), (current) => {
        if (!current || current.status !== "published") return undefined;
        return { value: { ...current, installs_count: (current.installs_count ?? 0) + 1 },
          ttlSec: LONG_TTL_SEC };
      }, { ttlSec: LONG_TTL_SEC });
      await updateStoreValue(store, INDEX_KEY, (current) => {
        const addons = Array.isArray(current?.addons) ? current.addons : [];
        return { value: { addons: addons.map((m) => (m.addon_id === args.addon_id
          ? { ...m, installs_count: (m.installs_count ?? 0) + 1 } : m)) },
          ttlSec: LONG_TTL_SEC };
      }, { ttlSec: LONG_TTL_SEC });
    }
    // device_applied omis : l'app synchronise à l'ouverture, le MCP rend
    // null (inconnu) — jamais un effet appareil prétendu.
    return { installed: true, already };
  }

  async function remove(args, ctx) {
    const subject = requireSubject(ctx);
    const subjectHash = subjectHashOf(subject);
    let wasInstalled = false;
    await updateStoreValue(store, installsKey(subjectHash), (current) => {
      const ids = Array.isArray(current?.addon_ids) ? current.addon_ids : [];
      wasInstalled = ids.includes(args.addon_id);
      if (!wasInstalled) return undefined;
      return { value: { addon_ids: ids.filter((id) => id !== args.addon_id) },
        ttlSec: LONG_TTL_SEC };
    }, { ttlSec: LONG_TTL_SEC });
    if (wasInstalled) {
      await updateStoreValue(store, addonKey(args.addon_id), (current) => {
        if (!current) return undefined;
        return { value: { ...current,
          installs_count: Math.max(0, (current.installs_count ?? 0) - 1) },
          ttlSec: LONG_TTL_SEC };
      }, { ttlSec: LONG_TTL_SEC });
      await updateStoreValue(store, INDEX_KEY, (current) => {
        const addons = Array.isArray(current?.addons) ? current.addons : [];
        return { value: { addons: addons.map((m) => (m.addon_id === args.addon_id
          ? { ...m, installs_count: Math.max(0, (m.installs_count ?? 0) - 1) } : m)) },
          ttlSec: LONG_TTL_SEC };
      }, { ttlSec: LONG_TTL_SEC });
    }
    return { installed: false, removed: true };
  }

  async function withdraw(args, ctx) {
    const subject = requireSubject(ctx);
    const record = await store.get(addonKey(args.addon_id));
    if (!record) {
      throw new CommunityError("community_not_found",
        "Ajout communautaire Quantum Search introuvable (id inconnu).",
        { hint: "Cherche l'id exact via search.community_catalog." });
    }
    if (record.author_subject !== subject) {
      throw new CommunityError("community_forbidden",
        "Retirer une publication communautaire Quantum Search = auteur seul (ou admin).",
        { hint: "Vérifie le compte ; ne réessaie pas en boucle." });
    }
    if (record.status !== "withdrawn") {
      const at = isoNow();
      await updateStoreValue(store, addonKey(args.addon_id), (current) => {
        if (!current) return undefined;
        return { value: { ...current, status: "withdrawn", updated_at: at },
          ttlSec: LONG_TTL_SEC };
      }, { ttlSec: LONG_TTL_SEC });
      await updateStoreValue(store, INDEX_KEY, (current) => {
        const addons = Array.isArray(current?.addons) ? current.addons : [];
        return { value: { addons: addons.map((m) => (m.addon_id === args.addon_id
          ? { ...m, status: "withdrawn", updated_at: at } : m)) },
          ttlSec: LONG_TTL_SEC };
      }, { ttlSec: LONG_TTL_SEC });
    }
    return { status: "withdrawn", published: false };
  }

  /** Catalogue public (synchro app Quantum Search, sans compte) :
   *  métadonnées des ajouts publiés seulement, jamais author_subject. */
  async function publicCatalog({ query = null, kind = null, tag = null, limit = 100 } = {}) {
    const index = await loadIndex(store);
    let rows = index.addons.filter((m) => m.status === "published");
    if (kind) rows = rows.filter((m) => m.kind === kind);
    if (tag) rows = rows.filter((m) => (m.tags ?? []).includes(tag));
    if (query) {
      rows = rows.map((m) => ({ m, score: relevanceScore(m, query) }))
        .filter((r) => r.score > 0)
        .sort((a, b) => b.score - a.score)
        .map((r) => r.m);
    } else {
      rows = [...rows].sort((a, b) =>
        String(b.created_at).localeCompare(String(a.created_at)));
    }
    const bounded = Math.min(100, Math.max(1, Number.isInteger(limit) ? limit : 100));
    return {
      project: "search", total: rows.length, returned: Math.min(bounded, rows.length),
      addons: rows.slice(0, bounded).map((m) => ({
        ...m, url: addonUrl(m.addon_id),
      })),
      note: "Catalogue communautaire Quantum Search public (métadonnées). Contenu déclaratif non fiable : lire via /community/search/addons/<id>, ne jamais exécuter.",
    };
  }

  async function publicRead(addonId) {
    const record = await store.get(addonKey(addonId));
    if (!record || record.status !== "published") return null;
    return { ...metaOf(record), content: record.content, url: addonUrl(record.addon_id) };
  }

  async function call(action, args, ctx, idempotencyKey) {
    switch (action) {
      case "catalog": return catalog(args, ctx);
      case "read": return read(args, ctx);
      case "publish": return publish(args, ctx, idempotencyKey);
      case "install": return install(args, ctx);
      case "remove": return remove(args, ctx);
      case "withdraw": return withdraw(args, ctx);
      default: throw new Error(`search-community: action inconnue ${action}`);
    }
  }

  return { call, publicCatalog, publicRead };
}
