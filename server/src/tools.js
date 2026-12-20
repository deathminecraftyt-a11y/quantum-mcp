// Read-only MCP tools. Each tool declares the OAuth scope it requires;
// the app filters tools/list by granted scopes and re-checks on tools/call.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

export const SCOPES = ["quantum:hub:read", "quantum:releases:read", "quantum:chat:read"];

export const SCOPE_LABELS = {
  "quantum:hub:read": "Lire le hub de skills Quantum (recherche dans l'index des skills)",
  "quantum:releases:read": "Lire les dernières releases Quantum publiques (GitHub)",
  "quantum:chat:read": "Lire l'état de Quantum Chat et la liste de ses modèles",
};

export const TOOLS = [
  {
    name: "hub.skills_search",
    title: "Rechercher dans le hub de skills",
    description:
      "Search the Quantum skills hub index (server/data/skills-index.json when present, empty otherwise). Read-only.",
    scope: "quantum:hub:read",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Free-text query matched against name/title/description/tags." },
        limit: { type: "integer", minimum: 1, maximum: 50, default: 20 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "releases.latest",
    title: "Dernières releases Quantum",
    description:
      "Latest public releases of deathminecraftyt-a11y/Quantum-Releases from the GitHub API. Read-only.",
    scope: "quantum:releases:read",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 20, default: 5 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "chat.status",
    title: "État de Quantum Chat",
    description: "Health check of the Quantum Chat service (quantum-chat on Render). Read-only.",
    scope: "quantum:chat:read",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "chat.models",
    title: "Modèles Quantum",
    description: "Known Quantum model catalogue (static list) with effort levels. Read-only.",
    scope: "quantum:chat:read",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
];

export const toolByName = (name) => TOOLS.find((t) => t.name === name) ?? null;

// Known Quantum house models (catalogue decided 2026-12-18; Zénith 4.2 is default).
export const QUANTUM_MODELS = [
  { id: "nano", name: "Nano", default: false },
  { id: "zenith-4.2", name: "Zénith 4.2", default: true },
  { id: "k3-pro", name: "K3 Pro", default: false },
  { id: "ultra", name: "Ultra", default: false },
  { id: "astra", name: "Astra", default: false },
];
export const EFFORT_LEVELS = ["Normal", "Ultra", "Max"];

const DEFAULT_INDEX_PATH = join(dirname(fileURLToPath(import.meta.url)), "..", "data", "skills-index.json");

/** Load the skills index if present; absent/corrupt file => empty index (never throws). */
export function loadSkillsIndex(path = DEFAULT_INDEX_PATH) {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    const list = Array.isArray(parsed) ? parsed : parsed?.skills;
    return Array.isArray(list) ? list.filter((s) => s && typeof s === "object") : [];
  } catch {
    return [];
  }
}

function clampLimit(value, fallback, max) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(n, max);
}

function searchSkills(index, query, limit) {
  const terms = String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const haystack = (s) =>
    [s.name, s.title, s.description, s.path, ...(Array.isArray(s.tags) ? s.tags : [])]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
  const matched = terms.length
    ? index.filter((s) => terms.every((t) => haystack(s).includes(t)))
    : index;
  return {
    query: query ?? "",
    index_size: index.length,
    total: matched.length,
    results: matched.slice(0, limit).map((s) => ({
      name: s.name ?? s.title ?? null,
      title: s.title ?? null,
      description: s.description ?? null,
      path: s.path ?? null,
      tags: Array.isArray(s.tags) ? s.tags : [],
    })),
  };
}

async function latestReleases(fetchImpl, limit) {
  const url = `https://api.github.com/repos/deathminecraftyt-a11y/Quantum-Releases/releases?per_page=${limit}`;
  const res = await fetchImpl(url, {
    headers: { accept: "application/vnd.github+json", "user-agent": "quantum-mcp/1.0" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`GitHub API responded ${res.status}`);
  const releases = await res.json();
  return {
    repository: "deathminecraftyt-a11y/Quantum-Releases",
    releases: (Array.isArray(releases) ? releases : []).map((r) => ({
      tag: r.tag_name ?? null,
      name: r.name ?? null,
      published_at: r.published_at ?? null,
      prerelease: Boolean(r.prerelease),
      url: r.html_url ?? null,
      assets: (Array.isArray(r.assets) ? r.assets : []).map((a) => ({
        name: a.name ?? null,
        size: a.size ?? null,
        download_url: a.browser_download_url ?? null,
      })),
    })),
  };
}

async function chatStatus(fetchImpl, chatBase, now) {
  const url = `${chatBase}/health`;
  const started = now();
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(10_000) });
    return {
      service: "quantum-chat",
      url: chatBase,
      health_url: url,
      ok: res.ok,
      http_status: res.status,
      latency_ms: Math.max(0, now() - started),
      checked_at: new Date(now()).toISOString(),
    };
  } catch (err) {
    return {
      service: "quantum-chat",
      url: chatBase,
      health_url: url,
      ok: false,
      http_status: null,
      latency_ms: Math.max(0, now() - started),
      checked_at: new Date(now()).toISOString(),
      error: err?.name ?? "fetch_failed",
    };
  }
}

/**
 * Run a tool. Returns structured data; throws Error with a safe message on
 * upstream failure (the app turns it into an MCP isError result).
 * ctx: { fetchImpl, skillsIndex, chatBase, now }
 */
export async function runTool(name, args = {}, ctx) {
  switch (name) {
    case "hub.skills_search":
      return searchSkills(ctx.skillsIndex ?? [], args.query, clampLimit(args.limit, 20, 50));
    case "releases.latest":
      return latestReleases(ctx.fetchImpl, clampLimit(args.limit, 5, 20));
    case "chat.status":
      return chatStatus(ctx.fetchImpl, ctx.chatBase, ctx.now);
    case "chat.models":
      return {
        source: "known Quantum catalogue (static list)",
        models: QUANTUM_MODELS,
        effort_levels: EFFORT_LEVELS,
      };
    default:
      throw new Error(`unknown tool: ${name}`);
  }
}
