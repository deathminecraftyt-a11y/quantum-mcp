// Écosystème Quantum : catalogue des services + spaces Wiki-AI.
// Audit 2026-12-20 (Quantum AI / Wiki-AI / Quantum Search). Lecture publique
// uniquement ici ; l'écriture Wiki publie les articles directement et
// publiquement (wiki.article_publish, décision Nlox 2026-12-20, admin peut
// supprimer), wiki.draft_propose reste le repli hors-ligne qui n'envoie rien.
import { createHash } from "node:crypto";
import { GUIDE_VERSION } from "./guide.js";
import { yourcutToolDefs } from "./yourcut-tools.js";

export const WIKI_BASE = "https://wiki-ai.lovable.app";
export const CHAT_BASE = "https://quantum-chat-8wlu.onrender.com";

// 16 spaces Wiki-AI (src/lib/quantum/spaces.ts du repo wiki-ai).
export const WIKI_SPACES = [
  { id: "store", name: "Quantum Store", route: "/store", status: "available", ai: "local", description: "Logiciels libres et commandes d'installation" },
  { id: "tools", name: "Quantum Tools", route: "/tools", status: "available", ai: "local", description: "Utilitaires PDF, image, texte et données 100% locaux" },
  { id: "ai", name: "Quantum AI Studio", route: "/ai-studio", status: "available", ai: "required", description: "Modèles ouverts, prompts et assistant local" },
  { id: "browser", name: "Navigateur", route: "/browser", status: "available", ai: "optional", description: "Navigateur privé anti-traqueurs" },
  { id: "creative", name: "Quantum Creative", route: "/creative", status: "available", ai: "local", description: "Création visuelle, palettes, éditeur SVG" },
  { id: "studio", name: "Studio Vidéo", route: "/studio", status: "partial", ai: "optional", description: "Studio vidéo VidéoFlow (service auto-hébergé requis)" },
  { id: "office", name: "Quantum Office", route: "/office", status: "available", ai: "local", description: "Documents, tableur, notes 100% locaux" },
  { id: "lab", name: "Quantum Lab", route: "/lab", status: "available", ai: "local", description: "Calculatrice, traceur, algèbre, chimie, cahier" },
  { id: "signature", name: "Quantum Signature", route: "/signature", status: "available", ai: "local", description: "Signature électronique locale + certificat PDF" },
  { id: "approvals", name: "Quantum Approbations", route: "/approvals", status: "available", ai: "local", description: "Circuits de validation locaux" },
  { id: "chat", name: "Quantum Chat (Wiki)", route: "/chat", status: "available", ai: "local", description: "Messagerie locale entre utilisateurs" },
  { id: "edukids", name: "EduKids", route: "/edukids", status: "available", ai: "local", description: "Éducation : fiches, quiz/QCM, flashcards, podcasts, coach — installable, sans compte" },
  { id: "wiki", name: "Wiki AI", route: "/encyclopedia", status: "available", ai: "optional", description: "Encyclopédie collaborative bilingue (articles, révisions, modération, quiz)" },
  { id: "settings", name: "Paramètres", route: "/settings", status: "available", ai: "local", description: "Langue et préférences Wiki AI" },
  { id: "skills", name: "Catalogue Skills", route: "/skills-catalogue", status: "available", ai: "optional", description: "Les 731 skills du hub nlox-ai-hub, cherchables et installables par une IA via le MCP Quantum (hub.skills_search/list/read/install)" },
  { id: "admin", name: "Administrator Tools", route: "/admin-tools", status: "available", ai: "local", description: "Administration protégée par mot de passe" },
];

export const ECOSYSTEM_SERVICES = [
  { id: "quantum-ai", name: "Quantum AI / Quantum Chat", url: CHAT_BASE, kind: "chat", access: "compte Quantum (login + 2FA), inscriptions fermées", mcp: ["chat.status", "chat.models", "chat.models_list", "chat.features", "chat.conversations_list", "chat.conversations_search", "chat.conversation_read", "chat.conversation_create", "chat.conversation_rename", "chat.conversation_archive", "chat.message_draft", "chat.message_send", "chat.image_generate", "chat.video_generate", "chat.image_status", "chat.video_status", "chat.community_catalog", "chat.community_read", "chat.community_publish", "chat.community_install", "chat.community_remove", "chat.community_withdraw"] },
  { id: "wiki-ai", name: "Wiki-AI + spaces", url: WIKI_BASE, kind: "wiki+spaces", access: "public en lecture, compte Wiki-AI de chaque utilisateur lié via « Continuer avec Quantum » pour publier directement et publiquement sous son propre compte (admin peut supprimer ; wiki.link_start = opérateur serveur seulement)", mcp: ["wiki.status", "wiki.search", "wiki.page_read", "wiki.spaces_list", "wiki.space_read", "wiki.draft_propose", "wiki.article_publish", "wiki.draft_post", "wiki.draft_status", "wiki.comment_post", "wiki.favorite_add", "wiki.favorite_remove", "wiki.link_start", "wiki.article_read", "wiki.categories_list", "wiki.comments_list", "wiki.favorites_list", "wiki.quiz_get", "wiki.quiz_submit", "wiki.article_history", "wiki.media_list", "wiki.profile_read", "wiki.space_documents_list", "wiki.space_documents_read", "wiki.space_documents_write", "wiki.space_documents_delete", "wiki.community_catalog", "wiki.community_read", "wiki.community_publish", "wiki.community_install", "wiki.community_remove", "wiki.community_withdraw"] },
  { id: "quantum-search", name: "Quantum Search (Android)", url: "https://github.com/deathminecraftyt-a11y/Quantum-Releases", kind: "navigateur Android", access: "APK public, données locales, appareil à lier pour piloter", mcp: ["search.status", "search.capabilities", "search.device_status", "search.pairing_start", "search.pairing_status", "search.live_view_token", "search.device_revoke", "search.session_control", "search.live_events", "search.command_status", "search.tabs_list", "search.tab_read", "search.tab_screenshot", "search.page_snapshot", "search.fetch_content", "search.run_start", "search.run_status", "search.runs_list", "search.run_control", "search.runs_batch_status", "search.runs_batch_cancel", "search.page_search", "search.history_search", "search.bookmarks_list", "search.tab_open", "search.tab_navigate", "search.tab_close", "search.web_search", "search.page_click", "search.page_type", "search.page_scroll", "search.bookmark_add", "search.bookmark_remove", "search.community_catalog", "search.community_read", "search.community_publish", "search.community_install", "search.community_remove", "search.community_withdraw"] },
  { id: "hub", name: "Hub skills Quantum", url: null, kind: "skills", access: "repo privé, catalogue+contenus via MCP", mcp: ["hub.skills_search", "hub.skills_list", "hub.skills_read", "hub.skills_install"] },
  { id: "releases", name: "Quantum Releases", url: "https://github.com/deathminecraftyt-a11y/Quantum-Releases", kind: "releases", access: "public GitHub", mcp: ["releases.latest", "releases.list", "releases.download_link"] },
  // YourCut phase B : outils dans le registre, listés/appelables
  // seulement si le drapeau serveur QUANTUM_YOURCUT_ACCOUNT (actif par défaut, kill-switch =0) est posé
  // (activé par défaut, kill-switch =0) et le scope yourcut accordé ; tools/list
  // fait foi, ce catalogue ne promet rien kill-switch =0.
  { id: "yourcut", name: "YourCut AI by Quantum", url: "https://github.com/deathminecraftyt-a11y/YourCut-ai", kind: "montage vidéo (appareil lié)", access: "compte Quantum + appareil YourCut lié (yourcut.pairing_start) ; surface MCP activée par défaut (kill-switch serveur =0), activée par défaut, kill-switch =0 ; 92 outils dispatch dont SoundCraft DAW", mcp: yourcutToolDefs().map((t) => t.name) },
  { id: "quantum-mcp", name: "Quantum MCP", url: "https://quantum-mcp-nlox.vercel.app/mcp", kind: "mcp", access: "OAuth compte Quantum, Tout accepter/Choisir/Tout refuser", mcp: ["ecosystem.guide", "ecosystem.parity", "ecosystem.services", "ecosystem.status", "ecosystem.whoami", "cli.catalog", "cli.run"] },
  // Vérifié en lecture publique le 2026-12-21 : l'URL répond et sert la
  // vitrine Quantum (landing + téléchargement desktop), pas l'app
  // Quantum Chat actuelle (service quantum-ai sur Render). L'ancien texte
  // « publication Lovable en échec » n'est pas prouvé : ne pas l'affirmer,
  // et ne pas promettre la dernière version du code sur cette URL tant
  // qu'une publication Lovable n'a pas été prouvée bout-en-bout.
  { id: "quantum-control", name: "Quantum Control", url: "https://quantum-mcp-nlox.vercel.app/control", kind: "tableau de bord projets", access: "page publique catalogue/sites ; avancement IA et revues privés via outils control.* (scopes quantum:control:read/write, reconnexion cloud requise ; local actif par défaut)", mcp: ["control.overview", "control.projects_list", "control.project_get", "control.agents_list", "control.progress_report", "control.reviews_list", "control.review_add"] },
  { id: "quantum-optimus", name: "Quantum AI (Lovable)", url: "https://quantum-optimus.lovable.app", kind: "web", access: "public, vitrine Quantum joignable (vérifié 2026-12-21) ; ce n'est pas l'app Quantum Chat actuelle (voir quantum-ai) ; publication Lovable de la dernière version du code non vérifiée", mcp: [] },
  // Fiche publique vérifiée en lecture navigateur le 2026-12-21 (Quantum,
  // 0 avis) ; la surveillance serveur reçoit un 403 anti-bot Trustpilot :
  // attendu, pas une panne Quantum (voir EXPECTED_BLOCKED ci-dessous).
  { id: "trustpilot", name: "Trustpilot Quantum", url: "https://www.trustpilot.com/review/quantum-chat-8wlu.onrender.com", kind: "présence", access: "public (fiche vérifiée 2026-12-21, 0 avis) ; 403 anti-bot attendu côté surveillance serveur, pas une panne Quantum", mcp: [] },
];

export function wikiSpacesList() {
  return { base_url: WIKI_BASE, total: WIKI_SPACES.length, spaces: WIKI_SPACES.map((s) => ({ ...s, url: WIKI_BASE + s.route })) };
}


// Cache par instance (latence bench 2026-12-20), clé par fetchImpl.
// Singleflight (audit 2026-12-23, agent 09) : N appels concurrents sur
// cache froid/expiré partagent UN remplissage amont au lieu de N.
// Étiquette honnête : cached + cache_age_ms sur une copie superficielle
// (l'objet caché n'est jamais muté) ; un échec n'est pas mis en cache
// et libère le singleflight pour l'appel suivant.
const ecoCaches = new WeakMap();
const ecoPending = new WeakMap();
function labelCached(value, cached, ageMs) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? { ...value, cached, cache_age_ms: Math.max(0, Math.round(ageMs)) }
    : value;
}
async function cachedEco(fetchImpl, key, ttlMs, fn, now = Date.now) {
  let cache = ecoCaches.get(fetchImpl);
  if (!cache) { cache = new Map(); ecoCaches.set(fetchImpl, cache); }
  let pending = ecoPending.get(fetchImpl);
  if (!pending) { pending = new Map(); ecoPending.set(fetchImpl, pending); }
  const hit = cache.get(key);
  if (hit && hit.exp > now()) return labelCached(hit.value, true, now() - hit.storedAt);
  if (pending.has(key)) {
    const value = await pending.get(key);
    const stored = cache.get(key);
    return labelCached(value, true, stored ? now() - stored.storedAt : 0);
  }
  const flight = (async () => {
    const value = await fn();
    if (cache.size < 128 || cache.has(key))
      cache.set(key, { value, storedAt: now(), exp: now() + ttlMs });
    return value;
  })();
  pending.set(key, flight);
  try {
    return labelCached(await flight, false, 0);
  } finally {
    if (pending.get(key) === flight) pending.delete(key);
  }
}

async function wikiSpaceReadUncached(fetchImpl, spaceId) {
  const space = WIKI_SPACES.find((s) => s.id === spaceId);
  if (!space) throw new Error(`space inconnu: ${spaceId} (parmi: ${WIKI_SPACES.map((s) => s.id).join(", ")})`);
  const url = WIKI_BASE + space.route;
  let reachable = false, http_status = null, title = null;
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(8000) });
    http_status = res.status; reachable = res.ok;
    const html = await res.text().catch(() => "");
    title = /<title>([^<]{1,200})<\/title>/i.exec(html)?.[1]?.trim() ?? null;
  } catch { /* reachable reste false */ }
  return { space: { ...space, url }, reachable, http_status, page_title: title, note: "Contenu public seulement ; les données locales du space (localStorage) ne sont pas synchronisées serveur." };
}

export function ecosystemServices() {
  return { total: ECOSYSTEM_SERVICES.length, services: ECOSYSTEM_SERVICES };
}

// Statuts HTTP attendus et non-erreur par service : Trustpilot bloque
// les requêtes serveur (403 anti-bot) alors que la fiche publique est
// joignable en navigateur (vérifié 2026-12-21). Un tel statut donne
// status "expected_blocked" et ok:true (pas une panne Quantum) ; tout
// autre statut non-2xx (404, 5xx...) reste une vraie erreur signalée.
const EXPECTED_BLOCKED = {
  trustpilot: { statuses: [403], note: "403 anti-bot Trustpilot attendu côté serveur ; fiche publique vérifiée en navigateur, pas une panne Quantum." },
};

async function ecosystemStatusUncached(fetchImpl, now) {
  const targets = ECOSYSTEM_SERVICES.filter((s) => s.url && !s.url.endsWith("/mcp"));
  // quantum-search et releases pointent la même URL GitHub : un seul
  // fetch partagé au lieu de deux requêtes identiques en parallèle
  // (latence + charge amont, constat live 2026-12-21).
  const byUrl = new Map();
  const checkUrl = (s) => {
    if (!byUrl.has(s.url)) byUrl.set(s.url, (async () => {
    const started = now();
    try {
      const res = await fetchImpl(s.url, { signal: AbortSignal.timeout(8000) });
      // En-têtes seuls : annuler le corps pour libérer la connexion.
      try { await res.body?.cancel?.(); } catch { /* corps déjà fermé */ }
      const base = { http_status: res.status, latency_ms: Math.max(0, now() - started) };
      if (res.ok) return { ...base, ok: true, status: "ok" };
      return { ...base, ok: false, status: "error" };
    } catch (err) {
      return { ok: false, status: "error", http_status: null, latency_ms: Math.max(0, now() - started), error: err?.name ?? "fetch_failed" };
    }
    })());
    return byUrl.get(s.url);
  };
  const checks = await Promise.allSettled(targets.map(async (s) => {
    const shared = await checkUrl(s);
    // Le verdict HTTP est partagé, l'identité du service ne l'est pas ;
    // l'expected_blocked reste propre au service (Trustpilot seul).
    const rest = shared;
    if (rest.ok || rest.http_status === null)
      return { id: s.id, name: s.name, url: s.url, ...rest };
    const expected = EXPECTED_BLOCKED[s.id];
    if (expected?.statuses.includes(rest.http_status))
      return { id: s.id, name: s.name, url: s.url, ...rest, ok: true, status: "expected_blocked", note: expected.note };
    return { id: s.id, name: s.name, url: s.url, ...rest };
  }));
  // Donnée structurée uniquement : aucun texte impératif ici. La
  // directive « lis d'abord ecosystem.guide » vit dans les instructions
  // d'initialisation du serveur (SERVER_INSTRUCTIONS, guide.js) ; dans
  // un résultat d'outil, elle serait perçue comme une injection.
  // guide_version permet au client de savoir quelle version du guide
  // est en vigueur sans qu'on lui ordonne quoi que ce soit.
  return { checked_at: new Date(now()).toISOString(), guide_version: GUIDE_VERSION, services: checks.map((c) => c.value) };
}


export const wikiSpaceRead = (fetchImpl, spaceId) =>
  cachedEco(fetchImpl, `space:${spaceId}`, 60_000, () => wikiSpaceReadUncached(fetchImpl, spaceId));
// Statut écosystème : 30 s de cache, les checks amont sont le coût.
export const ecosystemStatus = (fetchImpl, now = Date.now) =>
  cachedEco(fetchImpl, "ecosystem-status", 30_000, () => ecosystemStatusUncached(fetchImpl, now), now);

// Dernière release Quantum Search connue en repli, si l'API GitHub est
// injoignable. La source de vérité est le dépôt public Quantum-Releases
// (même lecture que releases.list) : le build codé en dur restait faux
// après chaque publication (93 annoncé alors que le 116/117 existait).
export const SEARCH_RELEASE_FALLBACK = {
  version: "0.3.0",
  build: 117,
  published_at: "2026-12-22",
  download: "https://github.com/deathminecraftyt-a11y/Quantum-Releases/releases/download/quantum-search-android-0.3.0-117/Quantum-0.3.0-117.apk",
  tag: "quantum-search-android-0.3.0-117",
  prerelease: true,
  channel: "prerelease",
  // Inconnus en repli codé en dur : null explicite, jamais inventés.
  size_bytes: null,
  sha256: null,
  latest_stable: null,
  warning: "Préversion (channel=prerelease) connue en repli local (source=fallback-known, API GitHub injoignable ou sans APK) : peut être périmée. releases.download_link sans tag renvoie la dernière STABLE GitHub, possiblement un build inférieur ; préciser le tag pour ce build.",
  source: "fallback-known",
};

/** Canal explicite d'une release GitHub : stable ou prerelease. */
export function releaseChannel(release) {
  return release?.prerelease ? "prerelease" : "stable";
}

/**
 * SHA-256 normalisé depuis le digest GitHub d'un asset
 * ("sha256:<64 hex>" ou hex nu) ; null si absent/illisible.
 */
export function normalizeSha256(digest) {
  const m = /^(?:sha256:)?([0-9a-fA-F]{64})$/.exec(String(digest ?? "").trim());
  return m ? m[1].toLowerCase() : null;
}

function normalizeSizeBytes(size) {
  return Number.isInteger(size) && size >= 0 ? size : null;
}

/**
 * Comparaison mise à jour honnête : sans build installé connu,
 * update_available vaut null (inconnu), jamais false inventé.
 */
export function searchReleaseUpdate(latest, installedBuild) {
  const installed = Number.isInteger(installedBuild) && installedBuild >= 0
    ? installedBuild : null;
  const to = Number.isInteger(latest?.build) ? latest.build : null;
  return {
    installed_build: installed,
    update_available: installed === null || to === null ? null : to > installed,
    from_build: installed,
    to_build: to,
    channel: latest?.channel ?? (latest?.prerelease ? "prerelease" : "stable"),
  };
}

/**
 * Choisit la release Android Quantum Search au build le plus élevé parmi
 * les releases GitHub publiques (préversions incluses, brouillons exclus).
 * Pur et testable : aucun fetch ici.
 */
function searchReleaseCandidates(releases) {
  const out = [];
  for (const release of Array.isArray(releases) ? releases : []) {
    if (!release || release.draft) continue;
    for (const asset of Array.isArray(release.assets) ? release.assets : []) {
      const match = /^Quantum-(\d+\.\d+\.\d+)-(\d+)\.apk$/.exec(asset?.name ?? "");
      if (!match) continue;
      out.push({
        version: match[1],
        build: Number(match[2]),
        published_at: String(release.published_at ?? "").slice(0, 10),
        download: asset.browser_download_url ?? release.html_url ?? SEARCH_RELEASE_FALLBACK.download,
        tag: release.tag_name ?? null,
        prerelease: Boolean(release.prerelease),
        channel: releaseChannel(release),
        size_bytes: normalizeSizeBytes(asset.size),
        sha256: normalizeSha256(asset.digest),
        source: "quantum-releases-github",
      });
    }
  }
  return out;
}

const byBuildThenDate = (a, b) =>
  b.build - a.build || String(b.published_at).localeCompare(String(a.published_at));

export function parseLatestSearchRelease(releases) {
  const candidates = searchReleaseCandidates(releases).sort(byBuildThenDate);
  const best = candidates[0] ?? null;
  if (!best) return null;
  const stable = candidates.find((c) => c.channel === "stable") ?? null;
  return {
    ...best,
    latest_stable: stable,
    warning: best.channel === "prerelease"
      ? `Préversion (channel=prerelease, build ${best.build}) : releases.download_link sans tag renvoie la dernière STABLE GitHub${stable ? ` (build ${stable.build})` : ""}, possiblement inférieure ; préciser le tag ${best.tag ?? ""} pour télécharger ce build.`
      : null,
  };
}

/** Dernière release Android STABLE (préversions exclues), ou null. */
export function parseLatestStableSearchRelease(releases) {
  return searchReleaseCandidates(releases)
    .filter((c) => c.channel === "stable").sort(byBuildThenDate)[0] ?? null;
}

async function latestSearchReleaseUncached(fetchImpl) {
  try {
    const res = await fetchImpl(
      "https://api.github.com/repos/deathminecraftyt-a11y/Quantum-Releases/releases?per_page=30",
      {
        headers: { accept: "application/vnd.github+json", "user-agent": "quantum-mcp/1.0" },
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!res.ok) return { ...SEARCH_RELEASE_FALLBACK };
    return parseLatestSearchRelease(await res.json()) ?? { ...SEARCH_RELEASE_FALLBACK };
  } catch {
    return { ...SEARCH_RELEASE_FALLBACK };
  }
}

export const latestSearchRelease = (fetchImpl) =>
  cachedEco(fetchImpl, "search-latest-release", 60_000, () => latestSearchReleaseUncached(fetchImpl));

export async function searchStatus(fetchImpl, installedBuild = null) {
  const latest = fetchImpl
    ? await latestSearchRelease(fetchImpl)
    : { ...SEARCH_RELEASE_FALLBACK };
  return {
    service: "quantum-search",
    platform: "Android (WebView Blink + Kotlin), desktop Electron",
    latest_known_release: {
      ...latest,
      ...searchReleaseUpdate(latest,
        installedBuild && typeof installedBuild === "object"
          ? installedBuild.installed_build : installedBuild),
    },
    device_linked: false,
    note: "Aucun appareil lié au MCP pour l'instant : lecture/pilotage des onglets indisponibles tant que l'appairage (QR/compte Quantum) n'est pas fait dans l'app. Données locales (historique, favoris, QSYNC1) jamais exposées sans liaison.",
  };
}

export function searchCapabilities() {
  return {
    adapter: "@quantum/search-adapter 1.2.0",
    relay_protocol: "quantum-search-relay/1",
    capabilities: ["tabs.list", "page.read", "page.screenshot", "page.snapshot", "page.navigate", "page.click", "page.type", "tabs.open", "tabs.close", "page.scroll", "page.search", "search.web", "bookmarks.list", "bookmarks.add", "bookmarks.remove", "history.list"],
    tools_read: ["search.status", "search.capabilities", "search.device_status", "search.tabs_list", "search.tab_read", "search.tab_screenshot", "search.page_snapshot", "search.fetch_content", "search.run_status", "search.runs_list", "search.runs_batch_status", "search.page_search", "search.history_search", "search.bookmarks_list", "search.live_events", "search.command_status", "search.pairing_status", "search.community_catalog", "search.community_read"],
    tools_write: ["search.run_start", "search.run_control", "search.runs_batch_cancel", "search.pairing_start", "search.live_view_token", "search.device_revoke", "search.session_control", "search.tab_open", "search.tab_navigate", "search.tab_close", "search.page_click", "search.page_type", "search.page_scroll", "search.web_search", "search.bookmark_add", "search.bookmark_remove", "search.community_publish", "search.community_install", "search.community_remove", "search.community_withdraw"],
    planned: ["search.shields_status", "search.downloads_list", "search.backup_status"],
    hard_blocks: ["onglets privés jamais listés/lus/pilotés", "mots de passe/OTP/paiement bloqués", "cookies/captcha toujours utilisateur", "domaines sensibles (banque/mail/santé/compte/État) bloqués", "navigation https uniquement, IP littérales et identifiants dans URL bloqués", "approbation par action sur l'appareil + vue live Pause/Reprendre/Arrêter", "coffre/QSYNC1/cookies jamais exposés"],
    pairing: "search.pairing_start -> QR signé/code 10 min + search.pairing_status -> confirmation dans l'app Quantum Search (Réglages > IA / MCP > Lier cet appareil). Sans appareil lié, les outils répondent device_not_linked.",
    device_linked: false,
  };
}

export function chatFeatures() {
  return {
    service: "quantum-chat",
    url: CHAT_BASE,
    models: ["Nano", "Zénith 4.2 (défaut)", "K3 Pro", "Ultra", "Astra"],
    efforts: ["Normal", "Ultra", "Max"],
    features: ["chat IA (OpenRouter gratuit, modèles différents par palier, fallback gratuit)", "compte unique Quantum + 2FA, inscriptions fermées", "photo Cloudflare FLUX + fallback Pollinations", "vidéo Agnes 720p", "consentement MCP Tout accepter/Choisir/Tout refuser", "fond personnalisé bleu royal"],
    mcp_access: "statut/modèles + conversations du compte lié (lire/créer/renommer/archiver), brouillon, envoi approuvé par hash, image/vidéo + polling statut — via pont signé MCP->Chat (déployé et vérifié en ligne le 2026-12-21 : whoami, models_list, conversations, image/video_status) ; si le pont devient indisponible, erreur typée CHAT_BRIDGE_NOT_DEPLOYED honnête, jamais de faux succès",
  };
}

const SECRET_LIKE = /(sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[A-Z0-9]{16}|Bearer\s+[A-Za-z0-9._-]{20,}|password\s*[:=]\s*\S+|-----BEGIN [A-Z ]*PRIVATE KEY-----)/i;
export const WIKI_WRITE_FORBIDDEN = ["admin", "settings", "signature", "approvals", "chat", "browser"];
export function wikiDraftPropose({ title, body, space }) {
  const target = space ?? "wiki";
  if (!WIKI_SPACES.some((s) => s.id === target)) throw new Error(`space inconnu: ${target}`);
  if (WIKI_WRITE_FORBIDDEN.includes(target)) throw new Error(`écriture interdite dans le space ${target}`);
  if (SECRET_LIKE.test(title) || SECRET_LIKE.test(body)) throw new Error("contenu refusé: motif de secret détecté");
  const hash = createHash("sha256").update(`${target}\n${title}\n${body}`).digest("hex");
  const issueTitle = encodeURIComponent(`[Brouillon ${target}] ${title}`.slice(0, 200));
  // Corps hors URL (historique/logs/referrer) : seul le titre voyage.
  return {
    status: "draft_proposed",
    published: false,
    sent: false,
    space: target,
    title,
    body_chars: body.length,
    hash,
    submit_url: `https://github.com/deathminecraftyt-a11y/wiki-ai/issues/new?title=${issueTitle}`,
    note: "Lien de proposition hors-ligne, rien n'est envoyé ni publié par cet outil. Pour publier réellement et immédiatement en public, utilise wiki.article_publish après approbation du contenu exact (compte Wiki lié requis) ; un admin peut supprimer l'article ensuite.",
  };
}
