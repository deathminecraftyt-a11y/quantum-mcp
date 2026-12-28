// Quantum Control (2026-12-28) : tous les projets, sites, données,
// revues et avancement des IA, sur le MCP Quantum unique.
//
// Sources honnêtes uniquement :
// - catalogue initial vérifié le 2026-12-28 (API publique GitHub du
//   compte deathminecraftyt-a11y : 6 repos publics ; sites testés en
//   HTTP réel le même jour) ;
// - GitHub public + santé HTTP des sites relus en direct, avec cache
//   (10 min GitHub, 5 min sites) pour ne pas brûler les quotas ;
// - avancement des IA et revues : rapports écrits par les IA elles-mêmes
//   via control.progress_report / control.review_add, stockés par compte
//   (sujet OAuth) dans le store existant, jamais exposés publiquement ;
// - Vercel / Lovable / Render / Upstash / YouTube : « non branché »
//   tant qu'aucune connexion ne donne de chiffre réel.
import { createHash } from "node:crypto";
import { updateStoreValue } from "./store.js";

export const CONTROL_SCOPES = ["quantum:control:read", "quantum:control:write"];
export const CONTROL_SCOPE_LABELS = {
  "quantum:control:read": "Lire Quantum Control : tes projets, sites, données, revues et l'avancement de tes IA",
  "quantum:control:write": "Écrire dans Quantum Control : déclarer l'avancement d'une IA et ajouter des revues (inclut la lecture Quantum Control)",
};

export const CONTROL_AGENTS = [
  { id: "omni", name: "Omni", role: "Code et projets Quantum (archange principal)" },
  { id: "solarus", name: "Solarus", role: "Streamer des trois voix : streaming et jeux" },
  { id: "rex-dividestrus", name: "Rex et Dividestrus", role: "Duo réflexion/exécution : Quantum Search parfait" },
  { id: "claude-code", name: "Claude Code", role: "IA de code externe branchée sur le MCP Quantum" },
];

const GH = "deathminecraftyt-a11y";
// Catalogue vérifié 2026-12-28 22:17 CET (API publique GitHub + HTTP).
export const CONTROL_PROJECTS = [
  {
    id: "quantum-search", name: "Quantum Search", kind: "Navigateur Android",
    repos: [{ owner: GH, name: "Quantum-Releases", role: "releases publiques (le code n'est pas public sous ce compte, vérifié 2026-12-28)" }],
    sites: [],
    sources: [
      { type: "github-public", connected: true, note: "Releases publiques Quantum-Releases" },
      { type: "rapport-ia", connected: true, note: "Avancement déclaré par Rex et Dividestrus via control.progress_report" },
    ],
  },
  {
    id: "yourcut", name: "YourCut AI", kind: "Montage vidéo (7 modes)",
    repos: [{ owner: GH, name: "YourCut-ai", role: "code principal" }],
    sites: [{ url: "https://yourcut-web.vercel.app", role: "YourCut web (PWA)" }],
    sources: [
      { type: "github-public", connected: true, note: "Repo public YourCut-ai" },
      { type: "http", connected: true, note: "Santé du site yourcut-web" },
      { type: "vercel", connected: false, note: "Déploiements/stats Vercel : connexion requise, aucun chiffre affiché" },
    ],
  },
  {
    id: "quantum-mcp", name: "Quantum MCP + Quantum Control", kind: "MCP unique + tableau de bord",
    repos: [{ owner: GH, name: "quantum-mcp", role: "code principal" }],
    sites: [
      { url: "https://quantum-mcp-nlox.vercel.app", role: "MCP cloud officiel" },
      { url: "https://quantum-mcp-nine.vercel.app", role: "homepage déclarée du repo (à confirmer : deuxième déploiement qui répond)" },
    ],
    sources: [
      { type: "github-public", connected: true, note: "Repo public quantum-mcp" },
      { type: "http", connected: true, note: "Santé des deux URLs Vercel" },
      { type: "vercel", connected: false, note: "Déploiements/logs/quota Vercel : connexion requise" },
      { type: "upstash", connected: false, note: "Usage/quota Upstash : compte requis, aucun chiffre affiché" },
    ],
  },
  {
    id: "quantum-chat", name: "Quantum Chat / Quantum AI", kind: "Chat IA",
    repos: [],
    sites: [{ url: "https://quantum-chat-8wlu.onrender.com", role: "app Quantum Chat (Render)" }],
    sources: [
      { type: "http", connected: true, note: "Test HTTP seulement ; un timeout peut être un réveil Render, pas une preuve de panne" },
      { type: "render", connected: false, note: "Logs/état Render : compte requis" },
    ],
  },
  {
    id: "quantum-desktop", name: "Quantum Desktop / Optimus", kind: "App desktop + vitrine",
    repos: [{ owner: GH, name: "Quantum-Releases", role: "installeurs publics" }],
    sites: [
      { url: "https://quantum-optimus.lovable.app", role: "vitrine Quantum (Lovable)" },
      { url: "https://quantum-optimus.lovable.app/download", role: "page de téléchargement" },
    ],
    sources: [
      { type: "github-public", connected: true, note: "Releases publiques" },
      { type: "http", connected: true, note: "Santé de la vitrine Lovable" },
      { type: "lovable", connected: false, note: "Édition/stats Lovable : compte requis" },
    ],
  },
  {
    id: "wiki-ai", name: "Wiki-AI", kind: "Wiki + 16 spaces",
    repos: [],
    sites: [{ url: "https://wiki-ai.lovable.app", role: "Wiki-AI public (Lovable)" }],
    sources: [
      { type: "http", connected: true, note: "Santé du site public" },
      { type: "lovable", connected: false, note: "Édition/stats Lovable : compte requis" },
    ],
  },
  {
    id: "labo-ai", name: "Labo AI", kind: "Laboratoire IA",
    repos: [{ owner: GH, name: "labo-ai", role: "code principal" }],
    sites: [],
    sources: [
      { type: "github-public", connected: true, note: "Repo public labo-ai" },
      { type: "vercel", connected: false, note: "Aucune URL de déploiement déclarée : à confirmer via le compte Vercel, aucune URL devinée" },
    ],
  },
  {
    id: "hub-skills", name: "Hub skills Quantum", kind: "Catalogue de skills IA",
    repos: [],
    sites: [],
    sources: [
      { type: "mcp-hub", connected: true, note: "Catalogue lisible via hub.skills_list du MCP Quantum (repo non public sous ce compte, vérifié 2026-12-28)" },
    ],
  },
  {
    id: "nloxyt", name: "NloxYt / SpinYT", kind: "Chaîne YouTube + outils",
    repos: [{ owner: GH, name: "SpinYT", role: "code lié à la chaîne" }],
    sites: [],
    sources: [
      { type: "github-public", connected: true, note: "Repo public SpinYT" },
      { type: "youtube", connected: false, note: "Abonnés/vues/analytics YouTube : connexion requise, aucun chiffre affiché" },
    ],
  },
  {
    id: "autres", name: "Autres (fork externe)", kind: "Pas un projet Quantum",
    repos: [{ owner: GH, name: "google-ai-edge-gallery-privacy", role: "fork externe Apache-2.0, marqué non-Quantum" }],
    sites: [],
    sources: [{ type: "github-public", connected: true, note: "Fork public, suivi pour ne rien perdre" }],
  },
];

export const CONTROL_CATALOGUE_VERIFIED_AT = "2026-12-28T22:17:00+01:00";
export const PROGRESS_STATUSES = ["en_cours", "bloque", "termine", "attend_test", "en_pause"];
export const REVIEW_KINDS = ["code", "bug", "decision", "avis"];
export const REVIEW_STATUSES = ["ouvert", "en_cours", "fait", "rejete"];

export class ControlError extends Error {
  constructor(code, message, hint) {
    super(message);
    this.code = code;
    this.safe = true;
    this.retryable = false;
    if (hint) this.hint = hint;
  }
}

const stateKey = (subject) =>
  `control:v1:${createHash("sha256").update(String(subject ?? "anonymous")).digest("hex").slice(0, 32)}`;
const STATE_TTL_SEC = 400 * 24 * 3600;
const emptyState = () => ({ progress: {}, history: [], reviews: [] });
const projectById = (id) => CONTROL_PROJECTS.find((p) => p.id === id) ?? null;
const agentById = (id) => CONTROL_AGENTS.find((a) => a.id === id) ?? null;

// Cache par instance, clé par fetchImpl (même patron que ecosystem.js) :
// GitHub 10 min, sites 5 min, singleflight. Un échec n'est pas caché.
const caches = new WeakMap();
function cached(fetchImpl, key, ttlMs, now, fn) {
  let c = caches.get(fetchImpl);
  if (!c) { c = new Map(); caches.set(fetchImpl, c); }
  const hit = c.get(key);
  if (hit && hit.exp > now()) return Promise.resolve({ value: hit.value, cached: true, age_ms: now() - hit.at });
  if (hit?.promise) return hit.promise.then((value) => ({ value, cached: true, age_ms: 0 }));
  const promise = (async () => {
    const value = await fn();
    c.set(key, { value, at: now(), exp: now() + ttlMs });
    return value;
  })();
  c.set(key, { promise, exp: 0, at: now() });
  return promise.then(
    (value) => ({ value, cached: false, age_ms: 0 }),
    (err) => { c.delete(key); throw err; },
  );
}

async function fetchGithubRepos(fetchImpl, now) {
  const { value, cached: wasCached, age_ms } = await cached(fetchImpl, "github-repos", 600_000, now, async () => {
    const res = await fetchImpl(
      `https://api.github.com/users/${GH}/repos?per_page=100&sort=pushed&direction=desc&type=owner`,
      { headers: { accept: "application/vnd.github+json", "user-agent": "quantum-control" },
        signal: AbortSignal.timeout(8000) },
    );
    if (!res.ok) throw new Error(`github_http_${res.status}`);
    const rows = await res.json();
    const byName = {};
    for (const r of Array.isArray(rows) ? rows : []) {
      byName[r.name] = {
        full_name: r.full_name, url: r.html_url, description: r.description ?? null,
        language: r.language ?? null, pushed_at: r.pushed_at ?? null,
        stars: r.stargazers_count ?? null,
        open_issues_and_prs: r.open_issues_count ?? null,
        homepage: r.homepage || null, fork: r.fork === true,
        archived: r.archived === true,
      };
    }
    return { byName, total_public_repos: Object.keys(byName).length, checked_at: new Date(now()).toISOString() };
  });
  return { ...value, cached: wasCached, cache_age_ms: age_ms, source: "API publique GitHub" };
}

async function checkSites(fetchImpl, now) {
  const urls = [...new Set(CONTROL_PROJECTS.flatMap((p) => p.sites.map((s) => s.url)))];
  const { value, cached: wasCached, age_ms } = await cached(fetchImpl, "site-health", 300_000, now, async () => {
    const out = {};
    await Promise.all(urls.map(async (url) => {
      const started = now();
      try {
        const res = await fetchImpl(url, { signal: AbortSignal.timeout(6000) });
        try { await res.body?.cancel?.(); } catch { /* corps déjà fermé */ }
        out[url] = { url, ok: res.ok, http_status: res.status,
          latency_ms: Math.max(0, now() - started),
          status: res.ok ? "ok" : "error", checked_at: new Date(now()).toISOString() };
      } catch (err) {
        out[url] = { url, ok: false, http_status: null,
          latency_ms: Math.max(0, now() - started), status: "error",
          error: err?.name ?? "fetch_failed", checked_at: new Date(now()).toISOString(),
          note: "Timeout possible (réveil d'hébergeur gratuit) : pas une preuve de panne définitive." };
      }
    }));
    return out;
  });
  return { byUrl: value, cached: wasCached, cache_age_ms: age_ms, source: "test HTTP réel" };
}

export function createControlService({ store, fetchImpl = globalThis.fetch, now = () => Date.now() } = {}) {
  if (!store) return null;

  async function readState(subject) {
    const raw = await store.get(stateKey(subject));
    if (!raw || typeof raw !== "object") return emptyState();
    return {
      progress: raw.progress && typeof raw.progress === "object" ? raw.progress : {},
      history: Array.isArray(raw.history) ? raw.history : [],
      reviews: Array.isArray(raw.reviews) ? raw.reviews : [],
    };
  }

  async function liveData(live) {
    if (live === false) {
      return { github: null, sites: null,
        note: "live=false : catalogue vérifié le 2026-12-28 seulement, aucun appel réseau." };
    }
    const [gh, sites] = await Promise.allSettled([fetchGithubRepos(fetchImpl, now), checkSites(fetchImpl, now)]);
    return {
      github: gh.status === "fulfilled" ? gh.value
        : { byName: {}, total_public_repos: null, checked_at: new Date(now()).toISOString(),
            source: "API publique GitHub", error: "github_unreachable",
            note: "GitHub injoignable à cet instant : chiffres GitHub absents, pas inventés." },
      sites: sites.status === "fulfilled" ? sites.value : null,
    };
  }

  function projectView(project, live, state) {
    const repos = project.repos.map((r) => ({
      ...r,
      github: live.github?.byName?.[r.name] ?? null,
      github_source: live.github ? `API publique GitHub, vérifié ${live.github.checked_at}` : "non relu (live=false)",
    }));
    const sites = project.sites.map((s) => ({
      ...s,
      health: live.sites?.byUrl?.[s.url] ?? null,
      health_source: live.sites ? "test HTTP réel (cache 5 min)" : "non relu (live=false)",
    }));
    const agents = Object.values(state.progress).filter((p) => p.project_id === project.id);
    const reviews = state.reviews.filter((r) => r.project_id === project.id && r.status === "ouvert");
    return { id: project.id, name: project.name, kind: project.kind, repos, sites,
      sources: project.sources, agents_en_cours: agents, revues_ouvertes: reviews.length };
  }

  function agentsView(state) {
    return CONTROL_AGENTS.map((a) => {
      const p = state.progress[a.id] ?? null;
      return { ...a, rapport: p,
        etat: p ? p.status : "aucun_rapport",
        note: p ? `Déclaré par ${a.name} le ${p.updated_at} (source : rapport IA via MCP).`
          : "Aucun rapport reçu : l'IA doit appeler control.progress_report, rien n'est deviné." };
    });
  }

  return {
    async overview(subject, { live = true } = {}) {
      const [state, data] = await Promise.all([readState(subject), liveData(live)]);
      const projects = CONTROL_PROJECTS.map((p) => projectView(p, data, state));
      return {
        service: "Quantum Control",
        checked_at: new Date(now()).toISOString(),
        catalogue_verified_at: CONTROL_CATALOGUE_VERIFIED_AT,
        catalogue_source: "API publique GitHub (deathminecraftyt-a11y) + tests HTTP réels, 2026-12-28",
        compteurs: {
          projets: projects.length,
          repos_publics_github: data.github?.total_public_repos ?? null,
          sites_ok: data.sites ? Object.values(data.sites.byUrl).filter((s) => s.ok).length : null,
          sites_total: data.sites ? Object.keys(data.sites.byUrl).length : null,
          revues_ouvertes: state.reviews.filter((r) => r.status === "ouvert").length,
          agents_avec_rapport: Object.keys(state.progress).length,
          agents_total: CONTROL_AGENTS.length,
        },
        vue_royalis: agentsView(state),
        projets: projects,
        revues: state.reviews.slice(-50).reverse(),
        historique_recent: state.history.slice(-20).reverse(),
        donnees: {
          github: data.github ? { source: data.github.source, checked_at: data.github.checked_at,
            cached: data.github.cached, total_public_repos: data.github.total_public_repos,
            error: data.github.error ?? null } : null,
          sites: data.sites ? { source: data.sites.source, cached: data.sites.cached } : null,
          non_branche: ["Vercel (déploiements/stats)", "Lovable (édition/stats)", "Render (logs)",
            "Upstash (quota)", "YouTube (analytics)"],
          note: "Non branché = aucun chiffre affiché pour ces sources, jamais un chiffre inventé.",
        },
        ...(data.note ? { note: data.note } : {}),
      };
    },

    async projectsList(subject, { live = true } = {}) {
      const [state, data] = await Promise.all([readState(subject), liveData(live)]);
      const projects = CONTROL_PROJECTS.map((p) => projectView(p, data, state));
      return { total: projects.length, checked_at: new Date(now()).toISOString(),
        catalogue_verified_at: CONTROL_CATALOGUE_VERIFIED_AT, projets: projects };
    },

    async projectGet(subject, projectId, { live = true } = {}) {
      const project = projectById(projectId);
      if (!project) throw new ControlError("unknown_project",
        `Projet inconnu: ${String(projectId).slice(0, 60)}`,
        `Ids valides: ${CONTROL_PROJECTS.map((p) => p.id).join(", ")}`);
      const [state, data] = await Promise.all([readState(subject), liveData(live)]);
      return { checked_at: new Date(now()).toISOString(), projet: projectView(project, data, state),
        revues: state.reviews.filter((r) => r.project_id === project.id).slice(-50).reverse(),
        historique: state.history.filter((h) => h.project_id === project.id).slice(-20).reverse() };
    },

    async agentsList(subject) {
      const state = await readState(subject);
      return { total: CONTROL_AGENTS.length, checked_at: new Date(now()).toISOString(),
        agents: agentsView(state) };
    },

    async progressReport(subject, args = {}) {
      const agent = agentById(args.agent_id);
      if (!agent) throw new ControlError("unknown_agent",
        `Agent inconnu: ${String(args.agent_id).slice(0, 60)}`,
        `Ids valides: ${CONTROL_AGENTS.map((a) => a.id).join(", ")}`);
      const project = projectById(args.project_id);
      if (!project) throw new ControlError("unknown_project",
        `Projet inconnu: ${String(args.project_id).slice(0, 60)}`,
        `Ids valides: ${CONTROL_PROJECTS.map((p) => p.id).join(", ")}`);
      if (!PROGRESS_STATUSES.includes(args.status)) throw new ControlError("invalid_status",
        `Statut invalide: ${String(args.status).slice(0, 60)}`,
        `Statuts valides: ${PROGRESS_STATUSES.join(", ")}`);
      const percent = args.percent === undefined || args.percent === null ? null : Number(args.percent);
      if (percent !== null && (!Number.isInteger(percent) || percent < 0 || percent > 100)) {
        throw new ControlError("invalid_percent", "percent doit être un entier de 0 à 100.");
      }
      const summary = String(args.summary ?? "").trim();
      if (!summary || summary.length > 1000) throw new ControlError("invalid_summary",
        "summary requis, 1000 caractères maximum, en français simple.");
      const entry = {
        agent_id: agent.id, project_id: project.id, status: args.status, percent,
        summary,
        blocker: args.blocker ? String(args.blocker).slice(0, 500) : null,
        proof: args.proof ? String(args.proof).slice(0, 500) : null,
        updated_at: new Date(now()).toISOString(),
        source: "rapport IA via control.progress_report",
      };
      await updateStoreValue(store, stateKey(subject), (current) => {
        const state = current && typeof current === "object"
          ? { progress: current.progress ?? {}, history: current.history ?? [], reviews: current.reviews ?? [] }
          : emptyState();
        state.progress[agent.id] = entry;
        state.history = [...state.history, entry].slice(-200);
        return { value: state, ttlSec: STATE_TTL_SEC };
      }, { ttlSec: STATE_TTL_SEC });
      return { recorded: true, rapport: entry,
        note: "Avancement enregistré pour ce compte. Il reste privé : visible via les outils control.* du même compte, jamais sur la page publique." };
    },

    async reviewsList(subject, { project_id = null, status = null, live = true } = {}) {
      if (project_id && !projectById(project_id)) throw new ControlError("unknown_project",
        `Projet inconnu: ${String(project_id).slice(0, 60)}`,
        `Ids valides: ${CONTROL_PROJECTS.map((p) => p.id).join(", ")}`);
      if (status && !REVIEW_STATUSES.includes(status)) throw new ControlError("invalid_status",
        `Statut invalide: ${String(status).slice(0, 60)}`,
        `Statuts valides: ${REVIEW_STATUSES.join(", ")}`);
      const [state, data] = await Promise.all([readState(subject), liveData(live)]);
      const reviews = state.reviews
        .filter((r) => (!project_id || r.project_id === project_id) && (!status || r.status === status))
        .slice(-100).reverse();
      const github = CONTROL_PROJECTS
        .filter((p) => !project_id || p.id === project_id)
        .flatMap((p) => p.repos.map((r) => ({
          project_id: p.id, repo: `${r.owner}/${r.name}`,
          open_issues_and_prs: data.github?.byName?.[r.name]?.open_issues_and_prs ?? null,
          source: data.github ? `API publique GitHub, vérifié ${data.github.checked_at} (issues + PR ouvertes confondues)` : "non relu (live=false)",
        })));
      return { total: reviews.length, checked_at: new Date(now()).toISOString(),
        revues: reviews, github_issues_pr: github };
    },

    async reviewAdd(subject, args = {}) {
      const project = projectById(args.project_id);
      if (!project) throw new ControlError("unknown_project",
        `Projet inconnu: ${String(args.project_id).slice(0, 60)}`,
        `Ids valides: ${CONTROL_PROJECTS.map((p) => p.id).join(", ")}`);
      if (!REVIEW_KINDS.includes(args.kind)) throw new ControlError("invalid_kind",
        `Type invalide: ${String(args.kind).slice(0, 60)}`,
        `Types valides: ${REVIEW_KINDS.join(", ")}`);
      const title = String(args.title ?? "").trim();
      if (!title || title.length > 200) throw new ControlError("invalid_title",
        "title requis, 200 caractères maximum.");
      let url = null;
      if (args.url) {
        try {
          const u = new URL(String(args.url));
          if (u.protocol !== "https:") throw new Error("https only");
          url = u.toString().slice(0, 500);
        } catch { throw new ControlError("invalid_url", "url doit être une URL https valide."); }
      }
      const review = {
        id: `rev-${createHash("sha256").update(`${subject}|${title}|${now()}`).digest("hex").slice(0, 12)}`,
        project_id: project.id, kind: args.kind, title,
        detail: args.detail ? String(args.detail).slice(0, 2000) : null,
        url, status: "ouvert",
        created_by: args.agent_id && agentById(args.agent_id) ? args.agent_id : "ia",
        created_at: new Date(now()).toISOString(),
        source: "ajoutée via control.review_add",
      };
      await updateStoreValue(store, stateKey(subject), (current) => {
        const state = current && typeof current === "object"
          ? { progress: current.progress ?? {}, history: current.history ?? [], reviews: current.reviews ?? [] }
          : emptyState();
        state.reviews = [...state.reviews, review].slice(-500);
        return { value: state, ttlSec: STATE_TTL_SEC };
      }, { ttlSec: STATE_TTL_SEC });
      return { recorded: true, revue: review };
    },

    // Vue publique de la page /control : catalogue + santé + GitHub
    // public seulement. Aucun rapport d'IA, aucune revue privée.
    async publicOverview() {
      const data = await liveData(true);
      const state = emptyState();
      return {
        checked_at: new Date(now()).toISOString(),
        catalogue_verified_at: CONTROL_CATALOGUE_VERIFIED_AT,
        agents: CONTROL_AGENTS,
        projets: CONTROL_PROJECTS.map((p) => projectView(p, data, state)),
        github_total_public_repos: data.github?.total_public_repos ?? null,
      };
    },
  };
}

// Définitions MCP des outils control.* (registre unique tools.js).
// Chaque propriété porte sa description (anti-dérive guide-parity).
const _s = (description, extra = {}) => ({ type: "string", description, ...extra });
const _sn = (description) => ({ type: ["string", "null"], description });
const _b = (description) => ({ type: "boolean", description });
const _i = (description) => ({ type: "integer", description });
const _in = (description) => ({ type: ["integer", "null"], description });
const _arr = (description, items = { type: "object", additionalProperties: true }) =>
  ({ type: "array", description, items });
const _obj = (description, properties = {}, required = []) =>
  ({ type: "object", description, properties, ...(required.length ? { required } : {}),
     additionalProperties: true });
const _projectIds = CONTROL_PROJECTS.map((p) => p.id);
const _agentIds = CONTROL_AGENTS.map((a) => a.id);
const _live = _b("Relire GitHub public et la santé des sites en direct (cache anti-quota). Défaut true ; false = catalogue vérifié 2026-12-28 seulement.");
const _projectOut = _obj("Projet Quantum Control avec repos, sites, sources et revues ouvertes.", {
  id: _s("Identifiant stable du projet."), name: _s("Nom du projet."),
  kind: _s("Type du projet en français simple."),
  repos: _arr("Repos GitHub du projet avec données publiques relues ou null."),
  sites: _arr("Sites du projet avec santé HTTP réelle ou null."),
  sources: _arr("Sources de données du projet, branchées ou non branchées."),
  agents_en_cours: _arr("Rapports d'avancement IA sur ce projet (privés, ce compte)."),
  revues_ouvertes: _i("Nombre de revues ouvertes privées sur ce projet."),
}, ["id", "name", "kind", "repos", "sites", "sources", "revues_ouvertes"]);
const _agentOut = _obj("Agent IA Royalis et son dernier rapport d'avancement.", {
  id: _s("Identifiant stable de l'agent."), name: _s("Nom de l'agent."),
  role: _s("Rôle de l'agent."), rapport: { type: ["object", "null"], description: "Dernier rapport déclaré, ou null si aucun rapport reçu." },
  etat: _s("Statut du dernier rapport, ou aucun_rapport."),
  note: _s("Source et date du rapport, ou explication honnête si aucun."),
}, ["id", "name", "role", "etat", "note"]);
const _reviewOut = _obj("Revue privée Quantum Control.", {
  id: _s("Identifiant de la revue."), project_id: _s("Projet concerné."),
  kind: _s("Type : code, bug, decision ou avis."), title: _s("Titre court de la revue."),
  detail: _sn("Détail de la revue, ou null."), url: _sn("URL https liée, ou null."),
  status: _s("Statut : ouvert, en_cours, fait ou rejete."),
  created_by: _s("Agent ou IA qui a ajouté la revue."),
  created_at: _s("Date de création ISO."), source: _s("Source de la revue."),
}, ["id", "project_id", "kind", "title", "status", "created_at"]);
const _reportOut = _obj("Rapport d'avancement déclaré par une IA.", {
  agent_id: _s("Agent qui déclare."), project_id: _s("Projet concerné."),
  status: _s("Statut : en_cours, bloque, termine, attend_test ou en_pause."),
  percent: _in("Avancement déclaré 0-100, ou null si non déclaré."),
  summary: _s("Résumé en français simple de ce qui est fait et ce qui reste."),
  blocker: _sn("Blocage exact, ou null."), proof: _sn("Preuve : commit, tests, lien, ou null."),
  updated_at: _s("Date du rapport ISO."), source: _s("Source du rapport."),
}, ["agent_id", "project_id", "status", "summary", "updated_at"]);

export const CONTROL_TOOL_DEFS = [
  { name: "control.overview", title: "Quantum Control : vue complète",
    description: "Vue complète Quantum Control du compte : Vue Royalis (avancement Omni, Solarus, Rex et Dividestrus, Claude Code), tous les projets avec repos GitHub publics relus, santé HTTP réelle des sites, revues privées et sources de données branchées ou non branchées. Chaque chiffre porte sa source et sa date ; aucun chiffre inventé. Lecture seule, scope quantum:control:read.",
    scope: "quantum:control:read",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    inputSchema: { type: "object", properties: { live: _live }, additionalProperties: false },
    outputSchema: _obj("Vue complète Quantum Control.", {
      service: _s("Nom du service."), checked_at: _s("Date de vérification ISO."),
      catalogue_verified_at: _s("Date de vérification du catalogue initial."),
      catalogue_source: _s("Source du catalogue initial."),
      compteurs: _obj("Compteurs simples sourcés."),
      vue_royalis: _arr("Agents Royalis et leur avancement déclaré.", _agentOut),
      projets: _arr("Tous les projets regroupés.", _projectOut),
      revues: _arr("Revues privées récentes du compte.", _reviewOut),
      historique_recent: _arr("Historique récent des rapports IA.", _reportOut),
      donnees: _obj("État des sources de données, branchées et non branchées."),
      note: _s("Note honnête éventuelle (live=false)."),
    }, ["service", "checked_at", "compteurs", "vue_royalis", "projets", "revues", "donnees"]) },
  { name: "control.projects_list", title: "Quantum Control : tous les projets",
    description: "Liste tous les projets Quantum regroupés (Quantum Search, YourCut, quantum-mcp, Quantum Chat, Desktop, Wiki-AI, labo-ai, hub skills, NloxYt, autres) avec repos GitHub publics relus en direct, santé HTTP réelle des sites et sources branchées ou non branchées. Lecture seule, scope quantum:control:read.",
    scope: "quantum:control:read",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    inputSchema: { type: "object", properties: { live: _live }, additionalProperties: false },
    outputSchema: _obj("Liste des projets Quantum Control.", {
      total: _i("Nombre de projets."), checked_at: _s("Date de vérification ISO."),
      catalogue_verified_at: _s("Date de vérification du catalogue initial."),
      projets: _arr("Projets avec repos, sites et sources.", _projectOut),
    }, ["total", "checked_at", "projets"]) },
  { name: "control.project_get", title: "Quantum Control : un projet en détail",
    description: "Détail d'un projet Quantum Control par son id exact : repos GitHub publics relus, sites et santé HTTP réelle, sources de données, revues privées et historique des rapports IA du compte. Lecture seule, scope quantum:control:read.",
    scope: "quantum:control:read",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    inputSchema: { type: "object", properties: {
      project_id: _s("Id exact du projet (control.projects_list les donne).", { enum: _projectIds }),
      live: _live,
    }, required: ["project_id"], additionalProperties: false },
    outputSchema: _obj("Détail d'un projet Quantum Control.", {
      checked_at: _s("Date de vérification ISO."), projet: _projectOut,
      revues: _arr("Revues privées du projet.", _reviewOut),
      historique: _arr("Historique des rapports IA du projet.", _reportOut),
    }, ["checked_at", "projet", "revues", "historique"]) },
  { name: "control.agents_list", title: "Quantum Control : avancement des IA",
    description: "Avancement déclaré des IA Royalis (Omni, Solarus, Rex et Dividestrus, Claude Code) pour ce compte : statut, %, résumé, blocage, preuve et date du dernier rapport. Aucun rapport = aucun_rapport honnête, jamais deviné. Lecture seule, scope quantum:control:read.",
    scope: "quantum:control:read",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    outputSchema: _obj("Agents Royalis et avancement déclaré.", {
      total: _i("Nombre d'agents."), checked_at: _s("Date de vérification ISO."),
      agents: _arr("Agents et dernier rapport.", _agentOut),
    }, ["total", "checked_at", "agents"]) },
  { name: "control.progress_report", title: "Quantum Control : déclarer son avancement",
    description: "Une IA déclare son avancement réel sur un projet : statut (en_cours, bloque, termine, attend_test, en_pause), % optionnel, résumé français simple, blocage exact et preuve (commit, tests, lien). Enregistré privé par compte, visible via control.agents_list et control.overview du même compte. Écriture, scope quantum:control:write.",
    scope: "quantum:control:write",
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    inputSchema: { type: "object", properties: {
      agent_id: _s("Id exact de l'agent qui déclare.", { enum: _agentIds }),
      project_id: _s("Id exact du projet concerné.", { enum: _projectIds }),
      status: _s("Statut réel de l'avancement.", { enum: PROGRESS_STATUSES }),
      percent: { type: "integer", minimum: 0, maximum: 100,
        description: "Avancement déclaré de 0 à 100, seulement si mesuré honnêtement." },
      summary: _s("Résumé français simple : fait, reste, attend le test.", { minLength: 1, maxLength: 1000 }),
      blocker: _s("Blocage exact si bloqué, sinon omettre.", { maxLength: 500 }),
      proof: _s("Preuve vérifiable : commit, tests x/x, lien, date.", { maxLength: 500 }),
    }, required: ["agent_id", "project_id", "status", "summary"], additionalProperties: false },
    outputSchema: _obj("Rapport d'avancement enregistré.", {
      recorded: _b("true si le rapport est enregistré."),
      rapport: _reportOut, note: _s("Portée privée du rapport."),
    }, ["recorded", "rapport", "note"]) },
  { name: "control.reviews_list", title: "Quantum Control : revues",
    description: "Revues privées du compte (code à relire, bugs, décisions en attente de feu vert, avis) filtrables par projet et statut, plus les issues + PR ouvertes GitHub publiques par repo avec source datée. Lecture seule, scope quantum:control:read.",
    scope: "quantum:control:read",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    inputSchema: { type: "object", properties: {
      project_id: _s("Filtrer sur un projet exact.", { enum: _projectIds }),
      status: _s("Filtrer sur un statut exact.", { enum: REVIEW_STATUSES }),
      live: _live,
    }, additionalProperties: false },
    outputSchema: _obj("Revues Quantum Control et GitHub public.", {
      total: _i("Nombre de revues privées rendues."),
      checked_at: _s("Date de vérification ISO."),
      revues: _arr("Revues privées du compte.", _reviewOut),
      github_issues_pr: _arr("Issues + PR ouvertes GitHub publiques par repo."),
    }, ["total", "checked_at", "revues", "github_issues_pr"]) },
  { name: "control.review_add", title: "Quantum Control : ajouter une revue",
    description: "Ajoute une revue privée au compte : code à relire, bug, décision en attente du feu vert de Mahmoudi, ou avis utilisateur, sur un projet exact, avec détail et URL https optionnels. Écriture, scope quantum:control:write.",
    scope: "quantum:control:write",
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    inputSchema: { type: "object", properties: {
      project_id: _s("Id exact du projet concerné.", { enum: _projectIds }),
      kind: _s("Type de revue.", { enum: REVIEW_KINDS }),
      title: _s("Titre court et clair de la revue.", { minLength: 1, maxLength: 200 }),
      detail: _s("Détail utile pour décider, en français simple.", { maxLength: 2000 }),
      url: _s("URL https liée (PR, issue, page), optionnelle.", { maxLength: 500 }),
      agent_id: _s("Agent qui ajoute la revue, si connu.", { enum: _agentIds }),
    }, required: ["project_id", "kind", "title"], additionalProperties: false },
    outputSchema: _obj("Revue ajoutée.", {
      recorded: _b("true si la revue est enregistrée."), revue: _reviewOut,
    }, ["recorded", "revue"]) },
];
export const isControlTool = (name) => typeof name === "string" && name.startsWith("control.");
