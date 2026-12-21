// Écosystème Quantum : catalogue des services + spaces Wiki-AI.
// Audit 2026-12-20 (Quantum AI / Wiki-AI / Quantum Search), YourCut AI
// ajouté le 2026-12-21 (alpha, backend local). Lecture publique
// uniquement ici ; l'écriture Wiki publie les articles directement et
// publiquement (wiki.article_publish, décision Nlox 2026-12-20, admin peut
// supprimer), wiki.draft_propose reste le repli hors-ligne qui n'envoie rien.
import { createHash } from "node:crypto";
import { GUIDE_VERSION } from "./guide.js";

export const WIKI_BASE = "https://wiki-ai.lovable.app";
export const CHAT_BASE = "https://quantum-chat-8wlu.onrender.com";
export const YOURCUT_REPO = "https://github.com/deathminecraftyt-a11y/YourCut-ai";

// YourCut AI by Quantum (repo YourCut-ai, yourcut/mcp/scopes.py) : scopes
// du MCP unique et catalogue d'outils classés côté backend local
// (14 lecture ; plan_preview en scope write malgré readOnlyHint ; 19
// écriture). Ces outils vivent dans le serveur MCP local stdio de
// YourCut : tant qu'aucun backend local n'est lié au MCP unique, ils ne
// sont pas exposés ici (mcp: [] ci-dessous, planned_mcp = catalogue).
export const YOURCUT_SCOPES = ["quantum:yourcut:read", "quantum:yourcut:write"];
export const YOURCUT_TOOLS_READ = ["yourcut.project_list", "yourcut.project_get", "yourcut.timeline_get", "yourcut.asset_list", "yourcut.asset_probe", "yourcut.effect_catalog", "yourcut.transition_catalog", "yourcut.history_list", "yourcut.render_status", "yourcut.qa_report", "yourcut.preview_frame", "yourcut.preview_contact_sheet", "yourcut.audio_waveform", "yourcut.captions_get"];
export const YOURCUT_TOOLS_WRITE = ["yourcut.plan_preview", "yourcut.project_create", "yourcut.asset_import", "yourcut.timeline_apply_operations", "yourcut.clip_split", "yourcut.clip_trim", "yourcut.clip_move", "yourcut.transition_set", "yourcut.effect_add", "yourcut.effect_update", "yourcut.keyframe_set", "yourcut.audio_mix_update", "yourcut.captions_update", "yourcut.color_update", "yourcut.voice_generate", "yourcut.render_create", "yourcut.export_interchange", "yourcut.history_undo", "yourcut.history_redo", "yourcut.project_snapshot"];

// 15 spaces Wiki-AI (src/lib/quantum/spaces.ts du repo wiki-ai).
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
  { id: "admin", name: "Administrator Tools", route: "/admin-tools", status: "available", ai: "local", description: "Administration protégée par mot de passe" },
];

export const ECOSYSTEM_SERVICES = [
  { id: "quantum-ai", name: "Quantum AI / Quantum Chat", url: CHAT_BASE, kind: "chat", access: "compte Quantum (login + 2FA), inscriptions fermées", mcp: ["chat.status", "chat.models", "chat.models_list", "chat.features", "chat.conversations_list", "chat.conversations_search", "chat.conversation_read", "chat.conversation_create", "chat.conversation_rename", "chat.conversation_archive", "chat.message_draft", "chat.message_send", "chat.image_generate", "chat.video_generate", "chat.image_status", "chat.video_status"] },
  { id: "wiki-ai", name: "Wiki-AI + spaces", url: WIKI_BASE, kind: "wiki+spaces", access: "public en lecture, compte Wiki-AI autorisé lié via wiki.link_start pour publier directement et publiquement (admin peut supprimer)", mcp: ["wiki.status", "wiki.search", "wiki.page_read", "wiki.spaces_list", "wiki.space_read", "wiki.draft_propose", "wiki.article_publish", "wiki.draft_post", "wiki.draft_status", "wiki.comment_post", "wiki.favorite_add", "wiki.favorite_remove", "wiki.link_start", "wiki.article_read", "wiki.categories_list", "wiki.comments_list", "wiki.favorites_list", "wiki.quiz_get", "wiki.quiz_submit", "wiki.article_history", "wiki.media_list", "wiki.profile_read", "wiki.space_documents_list", "wiki.space_documents_read", "wiki.space_documents_write", "wiki.space_documents_delete"] },
  { id: "quantum-search", name: "Quantum Search (Android)", url: "https://github.com/deathminecraftyt-a11y/Quantum-Releases", kind: "navigateur Android", access: "APK public, données locales, appareil à lier pour piloter", mcp: ["search.status", "search.capabilities", "search.device_status", "search.pairing_start", "search.pairing_status", "search.live_view_token", "search.device_revoke", "search.session_control", "search.live_events", "search.command_status", "search.tabs_list", "search.tab_read", "search.tab_screenshot", "search.page_snapshot", "search.fetch_content", "search.run_start", "search.run_status", "search.runs_list", "search.run_control", "search.runs_batch_status", "search.runs_batch_cancel", "search.page_search", "search.history_search", "search.bookmarks_list", "search.tab_open", "search.tab_navigate", "search.tab_close", "search.web_search", "search.page_click", "search.page_type", "search.page_scroll", "search.bookmark_add", "search.bookmark_remove"] },
  { id: "yourcut", name: "YourCut AI by Quantum", url: YOURCUT_REPO, kind: "studio de montage IA (Montage/Effets/Audio, alpha)", access: "alpha, code public sur GitHub, aucun backend hébergé ni installeur stable ; backend local lié requis derrière ce MCP unique (jamais un serveur séparé à connecter); sans appareil lié, yourcut_not_linked ; scopes quantum:yourcut:read/write, approbation du plan exact en plus du scope pour écrire", mcp: ["yourcut.status", "yourcut.device_status", "yourcut.project_list", "yourcut.project_get", "yourcut.timeline_get", "yourcut.asset_list", "yourcut.history_list", "yourcut.render_status", "yourcut.qa_report", "yourcut.pairing_start", "yourcut.plan_preview", "yourcut.plan_apply"], planned_mcp: [...YOURCUT_TOOLS_READ, ...YOURCUT_TOOLS_WRITE].filter((t) => !["yourcut.status", "yourcut.device_status", "yourcut.project_list", "yourcut.project_get", "yourcut.timeline_get", "yourcut.asset_list", "yourcut.history_list", "yourcut.render_status", "yourcut.qa_report", "yourcut.pairing_start", "yourcut.plan_preview", "yourcut.plan_apply"].includes(t)), scopes: YOURCUT_SCOPES, repo: YOURCUT_REPO, backend: "local", backend_linked: false, status: "alpha_local_only", status_check: "local" },
  { id: "hub", name: "Hub skills Quantum", url: null, kind: "skills", access: "repo privé, index via MCP", mcp: ["hub.skills_search"] },
  { id: "releases", name: "Quantum Releases", url: "https://github.com/deathminecraftyt-a11y/Quantum-Releases", kind: "releases", access: "public GitHub", mcp: ["releases.latest", "releases.list", "releases.download_link"] },
  { id: "quantum-mcp", name: "Quantum MCP", url: "https://quantum-mcp-nlox.vercel.app/mcp", kind: "mcp", access: "OAuth compte Quantum, Tout accepter/Choisir/Tout refuser", mcp: ["ecosystem.guide", "ecosystem.parity", "ecosystem.services", "ecosystem.status", "ecosystem.whoami"] },
  // Vérifié en lecture publique le 2026-12-21 : l'URL répond et sert la
  // vitrine Quantum (landing + téléchargement desktop), pas l'app
  // Quantum Chat actuelle (service quantum-ai sur Render). L'ancien texte
  // « publication Lovable en échec » n'est pas prouvé : ne pas l'affirmer,
  // et ne pas promettre la dernière version du code sur cette URL tant
  // qu'une publication Lovable n'a pas été prouvée bout-en-bout.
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
const ecoCaches = new WeakMap();
async function cachedEco(fetchImpl, key, ttlMs, fn) {
  let cache = ecoCaches.get(fetchImpl);
  if (!cache) { cache = new Map(); ecoCaches.set(fetchImpl, cache); }
  const hit = cache.get(key);
  if (hit && hit.exp > Date.now()) return hit.value;
  const value = await fn();
  if (cache.size < 128) cache.set(key, { value, exp: Date.now() + ttlMs });
  return value;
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
    if (s.status_check === "local") return { id: s.id, name: s.name, url: s.url, ok: true, status: "local_backend_not_linked", http_status: null, latency_ms: 0, note: "Backend local YourCut: aucun service hébergé, appareil à lier via yourcut.pairing_start." };
    const started = now();
    try {
      const res = await fetchImpl(s.url, { signal: AbortSignal.timeout(8000) });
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
export const ecosystemStatus = (fetchImpl, now) =>
  cachedEco(fetchImpl, "ecosystem-status", 30_000, () => ecosystemStatusUncached(fetchImpl, now));

export function searchStatus() {
  return {
    service: "quantum-search",
    platform: "Android (WebView Blink + Kotlin), desktop Electron",
    latest_known_release: { version: "0.3.0", build: 93, published_at: "2026-12-17", download: "https://github.com/deathminecraftyt-a11y/Quantum-Releases" },
    device_linked: false,
    note: "Aucun appareil lié au MCP pour l'instant : lecture/pilotage des onglets indisponibles tant que l'appairage (QR/compte Quantum) n'est pas fait dans l'app. Données locales (historique, favoris, QSYNC1) jamais exposées sans liaison.",
  };
}

export function yourcutStatus() {
  return {
    service: "yourcut",
    name: "YourCut AI by Quantum",
    repo: YOURCUT_REPO,
    status: "alpha_local_only",
    modules: ["Montage (yourcut-montage)", "Effets (yourcut-effets)", "Audio (yourcut-audio)", "Noyau IA (yourcut/)"],
    backend: "local",
    backend_linked: false,
    scopes: YOURCUT_SCOPES,
    tools_read: YOURCUT_TOOLS_READ,
    tools_write: YOURCUT_TOOLS_WRITE,
    tools_exposed_in_unique_mcp: [],
    note: "Alpha publique en construction : pas de version stable, pas d'installeur public recommandé, aucun backend hébergé. Le backend est le serveur MCP local stdio de YourCut (aucun port réseau), lecture seule par défaut ; les écritures IA ne sont pas encore branchées et sont refusées proprement plutôt que simulées. Aucun backend local n'est lié au MCP unique pour l'instant : les outils yourcut.* ci-dessus sont le catalogue classé côté YourCut (scopes quantum:yourcut:read/write, write inclut read), pas des outils appelables ici. Scope ≠ approbation : toute écriture exigera en plus l'approbation explicite du plan exact (hash), approbation renforcée pour import/rendu/voix/export/création de projet.",
  };
}

export function searchCapabilities() {
  return {
    adapter: "@quantum/search-adapter 1.2.0",
    relay_protocol: "quantum-search-relay/1",
    capabilities: ["tabs.list", "page.read", "page.screenshot", "page.snapshot", "page.navigate", "page.click", "page.type", "tabs.open", "tabs.close", "page.scroll", "page.search", "search.web", "bookmarks.list", "bookmarks.add", "bookmarks.remove", "history.list"],
    tools_read: ["search.status", "search.capabilities", "search.device_status", "search.tabs_list", "search.tab_read", "search.tab_screenshot", "search.page_snapshot", "search.fetch_content", "search.run_status", "search.runs_list", "search.runs_batch_status", "search.page_search", "search.history_search", "search.bookmarks_list", "search.live_events", "search.command_status", "search.pairing_status"],
    tools_write: ["search.run_start", "search.run_control", "search.runs_batch_cancel", "search.pairing_start", "search.live_view_token", "search.device_revoke", "search.session_control", "search.tab_open", "search.tab_navigate", "search.tab_close", "search.page_click", "search.page_type", "search.page_scroll", "search.web_search", "search.bookmark_add", "search.bookmark_remove"],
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
