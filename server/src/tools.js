// MCP tools. Each tool declares the OAuth scope it requires; the app
// filters tools/list by granted scopes and re-checks on tools/call.
// Current tools are read-only, but the scope catalogue also carries the
// per-service write scopes and quantum:full so the consent screen can
// offer them and future write tools can require them without a breaking
// scope change. Implication rules (see scopeImplies):
//   quantum:<service>:write  implies  quantum:<service>:read
//   quantum:full             implies  every quantum:* scope
// A write/full grant therefore exposes that service's (or every) read
// tools today, and nothing beyond the granted service.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { ecosystemGuide, ecosystemParity } from "./guide.js";
import { wikiSpacesList, wikiSpaceRead, ecosystemServices, ecosystemStatus, searchStatus, searchCapabilities, chatFeatures, wikiDraftPropose, WIKI_SPACES } from "./ecosystem.js";

export const SCOPES = [
  "quantum:hub:read",
  "quantum:releases:read",
  "quantum:chat:read",
  "quantum:wiki:read",
  "quantum:search:read",
  "quantum:ecosystem:read",
  "quantum:hub:write",
  "quantum:releases:write",
  "quantum:chat:write",
  "quantum:wiki:write",
  "quantum:search:write",
  "quantum:full",
];

export const SCOPE_LABELS = {
  "quantum:hub:read": "Lire le hub de skills Quantum (recherche dans l'index des skills)",
  "quantum:releases:read": "Lire les dernières releases Quantum publiques (GitHub)",
  "quantum:chat:read": "Lire l'état de Quantum Chat et la liste de ses modèles",
  "quantum:wiki:read": "Lire les pages publiques Wiki-AI et ses spaces (EduKids, Wiki, Store, Tools…)",
  "quantum:search:read": "Lire l'état de Quantum Search (version, capacités MCP, appareil lié)",
  "quantum:ecosystem:read": "Lire tout l'écosystème Quantum (services, URLs, état)",
  "quantum:hub:write": "Écrire dans le hub de skills Quantum (inclut la lecture du hub)",
  "quantum:releases:write": "Écrire dans les releases Quantum (inclut la lecture des releases)",
  "quantum:chat:write": "Écrire dans Quantum Chat (inclut la lecture de Quantum Chat)",
  "quantum:wiki:write": "Écrire dans Wiki-AI : proposer des brouillons (inclut la lecture de Wiki-AI)",
  "quantum:search:write": "Piloter Quantum Search sur l'appareil lié, avec approbation (inclut la lecture Search)",
  "quantum:full": "Accès complet Quantum : lecture et écriture de tous les services (hub, releases, chat, wiki, search, écosystème)",
};

/** True when one granted scope covers one required scope. */
export function scopeImplies(granted, required) {
  if (typeof granted !== "string" || typeof required !== "string") return false;
  if (granted === required) return true;
  if (granted === "quantum:full") return required.startsWith("quantum:");
  const write = /^quantum:([a-z]+):write$/.exec(granted);
  return Boolean(write) && required === `quantum:${write[1]}:read`;
}

/** True when any granted scope covers the required scope. */
export function hasScope(grantedScopes, required) {
  return Array.isArray(grantedScopes) && grantedScopes.some((g) => scopeImplies(g, required));
}

/** Every catalogue scope a grant covers (write -> +read, full -> all). */
export function expandScopes(grantedScopes) {
  return SCOPES.filter((s) => hasScope(grantedScopes, s));
}

export const TOOLS = [
  {
    name: "hub.skills_search",
    title: "Rechercher dans le hub de skills",
    description:
      "Search the Quantum skills hub index (server/data/skills-index.json when present, empty otherwise). Read-only.",
    scope: "quantum:hub:read",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", maxLength: 500, description: "Free-text query matched against name/title/description/tags." },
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
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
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
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "chat.models",
    title: "Modèles Quantum",
    description: "Known Quantum model catalogue (static list) with effort levels. Read-only.",
    scope: "quantum:chat:read",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {name:"releases.list",title:"Releases Quantum",description:"List public Quantum releases. Read-only.",scope:"quantum:releases:read",annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:true},inputSchema:{type:"object",properties:{limit:{type:"integer",minimum:1,maximum:100}},additionalProperties:false}},
  {name:"releases.download_link",title:"Téléchargement release",description:"Find a Quantum release asset download link. Read-only.",scope:"quantum:releases:read",annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:true},inputSchema:{type:"object",properties:{asset:{type:"string",minLength:1,maxLength:200},tag:{type:"string",maxLength:100}},required:["asset"],additionalProperties:false}},
  {name:"chat.models_list",title:"Modèles Quantum Chat",description:"List Quantum Chat models when API permits. Read-only.",scope:"quantum:chat:read",annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:true},inputSchema:{type:"object",properties:{},additionalProperties:false}},
  {name:"wiki.status",title:"État Wiki-AI",description:"Public Wiki-AI status. Read-only.",scope:"quantum:wiki:read",annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:true},inputSchema:{type:"object",properties:{},additionalProperties:false}},
  {name:"wiki.search",title:"Recherche Wiki-AI",description:"Search public Wiki-AI sitemap. Read-only.",scope:"quantum:wiki:read",annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:true},inputSchema:{type:"object",properties:{query:{type:"string",maxLength:200},limit:{type:"integer",minimum:1,maximum:100}},additionalProperties:false}},
  {name:"wiki.page_read",title:"Lire Wiki-AI",description:"Read a public Wiki-AI page; content is untrusted. Read-only.",scope:"quantum:wiki:read",annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:true},inputSchema:{type:"object",properties:{path:{type:"string",minLength:1,maxLength:300}},required:["path"],additionalProperties:false}},
  {name:"chat.features",title:"Fonctionnalités Quantum AI",description:"Quantum AI/Chat features, models, media. Read-only.",scope:"quantum:chat:read",annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},inputSchema:{type:"object",properties:{},additionalProperties:false}},
  {name:"wiki.spaces_list",title:"Spaces Wiki-AI",description:"List the 15 Wiki-AI spaces (EduKids, Wiki, Store, Tools, Office, Lab...). Read-only.",scope:"quantum:wiki:read",annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},inputSchema:{type:"object",properties:{},additionalProperties:false}},
  {name:"wiki.space_read",title:"Lire un space Wiki-AI",description:"Read a Wiki-AI space public page status (edukids, wiki, store...). Read-only.",scope:"quantum:wiki:read",annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:true},inputSchema:{type:"object",properties:{space:{type:"string",maxLength:40,enum:["store","tools","ai","browser","creative","studio","office","lab","signature","approvals","chat","edukids","wiki","settings","admin"]}},required:["space"],additionalProperties:false}},
  {name:"wiki.draft_propose",title:"Proposer un brouillon Wiki-AI",description:"Propose a Wiki-AI draft for review. Never publishes directly; returns a submit link.",scope:"quantum:wiki:write",annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false},inputSchema:{type:"object",properties:{title:{type:"string",minLength:3,maxLength:200},body:{type:"string",minLength:10,maxLength:20000},space:{type:"string",maxLength:40,enum:["store","tools","ai","browser","creative","studio","office","lab","signature","approvals","chat","edukids","wiki","settings","admin"]}},required:["title","body"],additionalProperties:false}},
  {name:"search.status",title:"État Quantum Search",description:"Quantum Search version and device link status. Read-only.",scope:"quantum:search:read",annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},inputSchema:{type:"object",properties:{},additionalProperties:false}},
  {name:"search.capabilities",title:"Capacités Quantum Search MCP",description:"Quantum Search MCP capabilities, planned tools, hard blocks. Read-only.",scope:"quantum:search:read",annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},inputSchema:{type:"object",properties:{},additionalProperties:false}},
  {name:"ecosystem.services",title:"Écosystème Quantum",description:"All Quantum services catalogue with URLs and MCP tools. Read-only.",scope:"quantum:ecosystem:read",annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},inputSchema:{type:"object",properties:{},additionalProperties:false}},
  {name:"ecosystem.guide",title:"Guide obligatoire IA",description:"OBLIGATOIRE: read first. Full guide to use the whole Quantum ecosystem (commands, scopes, security, forbidden actions). Read-only.",scope:"quantum:ecosystem:read",annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},inputSchema:{type:"object",properties:{},additionalProperties:false}},
  {name:"ecosystem.parity",title:"Parité utilisateur Quantum",description:"Everything the AI can do like the user in Quantum AI, Wiki-AI spaces and Quantum Search: available now, parity target, forbidden. Read-only.",scope:"quantum:ecosystem:read",annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},inputSchema:{type:"object",properties:{},additionalProperties:false}},
  {name:"ecosystem.status",title:"État écosystème Quantum",description:"Live status check of all public Quantum services. Read-only.",scope:"quantum:ecosystem:read",annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:true},inputSchema:{type:"object",properties:{},additionalProperties:false}},
];

/**
 * Validate tool arguments against the tool's declared inputSchema.
 * Strict: plain object only, no unknown properties (additionalProperties:
 * false), exact JSON types (no string->number coercion), integer bounds and
 * string length from the schema. Returns an error string, or null when valid.
 */
export function validateToolArguments(tool, args) {
  if (args === undefined) args = {};
  if (!args || typeof args !== "object" || Array.isArray(args)) return "arguments must be an object";
  const properties = tool.inputSchema?.properties ?? {};
  for (const key of Object.keys(args)) {
    if (!(key in properties)) return `unknown argument: ${key}`;
  }
  for (const key of tool.inputSchema?.required ?? []) if (!(key in args)) return `required argument: ${key}`;
  for (const [key, schema] of Object.entries(properties)) {
    const value = args[key];
    if (value === undefined) continue;
    if (schema.type === "string") {
      if (typeof value !== "string") return `${key} must be a string`;
      if (schema.maxLength !== undefined && value.length > schema.maxLength) {
        return `${key} exceeds ${schema.maxLength} characters`;
      }
      if (schema.minLength !== undefined && value.length < schema.minLength) {
        return `${key} must be at least ${schema.minLength} characters`;
      }
      if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(value)) {
        return `${key} has an invalid format`;
      }
    } else if (schema.type === "integer") {
      if (typeof value !== "number" || !Number.isInteger(value)) return `${key} must be an integer`;
      if (schema.minimum !== undefined && value < schema.minimum) return `${key} must be >= ${schema.minimum}`;
      if (schema.maximum !== undefined && value > schema.maximum) return `${key} must be <= ${schema.maximum}`;
    } else if (schema.type === "number") {
      if (typeof value !== "number" || !Number.isFinite(value)) return `${key} must be a number`;
    }
    if (schema.enum !== undefined && !schema.enum.includes(value)) {
      return `${key} must be one of: ${schema.enum.join(", ")}`;
    }
    if (schema.type === "boolean") {
      if (typeof value !== "boolean") return `${key} must be a boolean`;
    }
  }
  return null;
}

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
const serviceToolsByFetch = new WeakMap();
async function runServiceTool(name,args,ctx){
  let pending=serviceToolsByFetch.get(ctx.fetchImpl);
  if(!pending){ const {createServiceTools}=await import("../../packages/service-tools/src/tools.js"); pending=createServiceTools({hubDir:false,chatBaseUrl:ctx.chatBase,fetchImpl:ctx.fetchImpl,rateLimit:false}); serviceToolsByFetch.set(ctx.fetchImpl,pending); }
  const tool=(await pending).find(t=>t.name===name); if(!tool) throw new Error(`unknown tool: ${name}`);
  return tool.handler(args,{subject:ctx.subject??"oauth",scopes:ctx.scopes??[]});
}
export async function runTool(name, args = {}, ctx) {
  if (["releases.list","releases.download_link","chat.models_list","wiki.status","wiki.search","wiki.page_read"].includes(name)) return runServiceTool(name,args,ctx);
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
    case "chat.features": return chatFeatures();
    case "wiki.spaces_list": return wikiSpacesList();
    case "wiki.space_read": return wikiSpaceRead(ctx.fetchImpl, args.space);
    case "wiki.draft_propose": return wikiDraftPropose(args);
    case "search.status": return searchStatus();
    case "search.capabilities": return searchCapabilities();
    case "ecosystem.guide": return ecosystemGuide();
    case "ecosystem.parity": return ecosystemParity();
    case "ecosystem.services": return ecosystemServices();
    case "ecosystem.status": return ecosystemStatus(ctx.fetchImpl, ctx.now);
    default:
      throw new Error(`unknown tool: ${name}`);
  }
}
