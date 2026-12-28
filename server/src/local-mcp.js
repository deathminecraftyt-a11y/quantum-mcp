// Mode local du MCP Quantum (2026-12-28) : le même catalogue d'outils que
// le cloud public, lancé sur l'appareil de l'utilisateur pour un client IA
// local (Claude Desktop, client MCP générique) via stdio.
//
// Principes :
// - Aucun Upstash, aucun quota : l'état vit dans un fichier local
//   (<dataDir>/store.json), les secrets sont générés sur l'appareil au
//   premier lancement (<dataDir>/secrets.json, mode 0600) et ne sont
//   jamais journalisés ni rendus par un outil.
// - Pas d'OAuth en local : le transport stdio est déjà la frontière de
//   confiance (seul un programme lancé par l'utilisateur peut parler au
//   processus). Les scopes restent appliqués : défaut lecture partout +
//   YourCut lecture/écriture, élargissable par QUANTUM_MCP_LOCAL_SCOPES.
// - Les outils sensibles gardent le fail-closed d'élicitation du cloud
//   (clientApproval=null) : approved=true auto-déclaré ne suffit pas.
// - Le cloud public (app.js + Vercel + OAuth) n'est pas touché.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { SCOPES, TOOLS, toolByName, runTool, loadSkillsIndex, validateToolArguments, hasScope } from "./tools.js";
import { createStore } from "./store.js";
import { createSearchDeviceService } from "./search-device.js";
import { createSearchCommunityBackend } from "./search-community.js";
import { createCloudBrowser } from "./search-cloud.js";
import { createRunLedger } from "./search-live.js";
import { createYourcutDeviceService } from "./yourcut-device.js";
import { isYourcutTool } from "./yourcut-tools.js";
import { createControlService } from "./control.js";
import { wikiWriteConfigFromEnv } from "./wiki-write.js";
import { GUIDE_MARKDOWN, PARITY, SERVER_INSTRUCTIONS } from "./guide.js";

export const LOCAL_DEFAULT_SCOPES = [
  "quantum:hub:read", "quantum:releases:read", "quantum:chat:read",
  "quantum:wiki:read", "quantum:search:read", "quantum:ecosystem:read",
  "quantum:yourcut:read", "quantum:yourcut:write",
  "quantum:control:read", "quantum:control:write",
];

export function localDataDir(env = process.env) {
  return env.QUANTUM_MCP_LOCAL_DATA_DIR || join(homedir(), ".quantum-mcp");
}

function loadOrCreateSecrets(dataDir, env) {
  const path = join(dataDir, "secrets.json");
  let stored = {};
  if (existsSync(path)) {
    try { stored = JSON.parse(readFileSync(path, "utf8")); } catch { stored = {}; }
  }
  const pick = (envValue, storedValue) =>
    (typeof envValue === "string" && envValue.length >= 32) ? envValue
      : (typeof storedValue === "string" && storedValue.length >= 32) ? storedValue
        : randomBytes(48).toString("hex");
  const secrets = {
    secret: pick(env.QUANTUM_MCP_SECRET, stored.secret),
    yourcutPepper: pick(env.QUANTUM_YOURCUT_PEPPER, stored.yourcutPepper),
  };
  if (secrets.yourcutPepper === secrets.secret) {
    secrets.yourcutPepper = randomBytes(48).toString("hex");
  }
  // Ne persiste que ce qui n'est pas fourni par l'environnement.
  const toStore = {};
  if (!env.QUANTUM_MCP_SECRET) toStore.secret = secrets.secret;
  if (!env.QUANTUM_YOURCUT_PEPPER) toStore.yourcutPepper = secrets.yourcutPepper;
  if (Object.keys(toStore).length) {
    writeFileSync(path, JSON.stringify(toStore), { mode: 0o600 });
  }
  return secrets;
}

export function parseLocalScopes(env = process.env) {
  const raw = String(env.QUANTUM_MCP_LOCAL_SCOPES ?? "").trim();
  if (!raw) return [...LOCAL_DEFAULT_SCOPES];
  const requested = raw.split(/[\s,]+/).filter(Boolean);
  const unknown = requested.filter((s) => !SCOPES.includes(s));
  if (unknown.length) {
    throw new Error(`QUANTUM_MCP_LOCAL_SCOPES inconnu: ${unknown.join(" ")} (parmi: ${SCOPES.join(" ")})`);
  }
  return requested;
}

export function createLocalMcp(options = {}) {
  const env = options.env ?? process.env;
  const dataDir = options.dataDir ?? localDataDir(env);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const { secret, yourcutPepper } = loadOrCreateSecrets(dataDir, env);
  const now = options.now ?? (() => Date.now());
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const chatBase = (env.QUANTUM_CHAT_URL ?? "https://quantum-chat-8wlu.onrender.com").replace(/\/$/, "");
  const baseUrl = env.QUANTUM_MCP_LOCAL_BASE_URL ?? "http://127.0.0.1:8787";
  const grantedScopes = options.scopes ?? parseLocalScopes(env);
  const skillsIndex = options.skillsIndex ?? loadSkillsIndex(options.skillsIndexPath);
  // Store fichier local uniquement : on retire toute config Upstash de
  // l'environnement transmis pour garantir « sans Upstash, sans quota ».
  const storeEnv = { ...env };
  delete storeEnv.UPSTASH_REDIS_REST_URL; delete storeEnv.UPSTASH_REDIS_REST_TOKEN;
  delete storeEnv.KV_REST_API_URL; delete storeEnv.KV_REST_API_TOKEN;
  const store = createStore({
    storeMode: "file",
    storeFile: join(dataDir, "store.json"),
    now,
  }, storeEnv);
  const subject = env.QUANTUM_MCP_LOCAL_SUBJECT ?? "local-owner";
  const searchDevice = createSearchDeviceService({ store, now, baseUrl, signingSecret: secret });
  const yourcutDevice = createYourcutDeviceService({
    store, now, baseUrl, subjectPepper: yourcutPepper, dispatchPaused: false,
  });

  const rpcError = (id, code, message) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

  async function handleMessage(msg) {
    if (!msg || typeof msg !== "object" || Array.isArray(msg) || msg.jsonrpc !== "2.0"
        || typeof msg.method !== "string") {
      return rpcError(msg?.id, -32600, "Invalid Request");
    }
    if (msg.id === undefined) return null; // notification : jamais exécutée
    const result = (value) => ({ jsonrpc: "2.0", id: msg.id, result: value });
    switch (msg.method) {
      case "initialize": {
        const requested = msg.params?.protocolVersion;
        const supported = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28"];
        return result({
          protocolVersion: supported.includes(requested) ? requested : "2025-06-18",
          capabilities: { tools: {}, resources: {}, prompts: {} },
          serverInfo: { name: "quantum-mcp-local", title: "Quantum MCP (local)", version: "1.0.0" },
          instructions: SERVER_INSTRUCTIONS,
        });
      }
      case "ping":
        return result({});
      case "tools/list":
        return result({
          tools: TOOLS.filter((t) => hasScope(grantedScopes, t.scope))
            .map(({ scope, ...tool }) => ({
              ...tool,
              outputSchema: tool.outputSchema ?? { type: "object", additionalProperties: true },
            })),
        });
      case "resources/list":
        return result({ resources: [
          { uri: "quantum://guide-ia", name: "Guide obligatoire IA", title: "Dossier obligatoire IA Quantum", description: "À lire avant tout autre outil: commandes, fonctionnalités, sécurité, interdits.", mimeType: "text/markdown" },
          { uri: "quantum://parite-utilisateur", name: "Parité utilisateur", title: "Parité utilisateur Quantum", description: "Disponible maintenant vs parité cible vs interdit, projet par projet (ne pas promettre la cible).", mimeType: "application/json" },
        ] });
      case "resources/read": {
        const uri = msg.params?.uri;
        if (uri === "quantum://guide-ia") return result({ contents: [{ uri, mimeType: "text/markdown", text: GUIDE_MARKDOWN }] });
        if (uri === "quantum://parite-utilisateur") return result({ contents: [{ uri, mimeType: "application/json", text: JSON.stringify(PARITY, null, 2) }] });
        return rpcError(msg.id, -32602, "ressource inconnue: quantum://guide-ia ou quantum://parite-utilisateur");
      }
      case "prompts/list":
        return result({ prompts: [{ name: "guide-ia-obligatoire", title: "Guide obligatoire IA Quantum", description: "Charge le dossier obligatoire avant d'utiliser l'écosystème Quantum." }] });
      case "prompts/get": {
        if (msg.params?.name !== "guide-ia-obligatoire") return rpcError(msg.id, -32602, "prompt inconnu");
        return result({ description: "Dossier obligatoire IA Quantum", messages: [{ role: "user", content: { type: "text", text: GUIDE_MARKDOWN } }] });
      }
      case "tools/call": {
        if (!msg.params || typeof msg.params.name !== "string") {
          return rpcError(msg.id, -32602, "Invalid params: name requis");
        }
        const tool = toolByName(msg.params.name);
        if (!tool) return rpcError(msg.id, -32602, `unknown tool: ${msg.params.name.slice(0, 128)}`);
        if (!hasScope(grantedScopes, tool.scope)) {
          return rpcError(msg.id, -32003,
            `insufficient_scope: ${tool.scope} requis (mode local: élargir QUANTUM_MCP_LOCAL_SCOPES)`);
        }
        const argsError = validateToolArguments(tool, msg.params.arguments);
        if (argsError) return rpcError(msg.id, -32602, `Invalid arguments: ${argsError}`);
        try {
          const data = await runTool(tool.name, msg.params.arguments ?? {}, {
            clientApproval: null,
            fetchImpl, skillsIndex, chatBase, now,
            wikiWrite: wikiWriteConfigFromEnv(env),
            searchDevice,
            searchCloud: createCloudBrowser({ store, fetchImpl, now }),
            searchRun: createRunLedger({ store, now }),
            searchCommunity: createSearchCommunityBackend({ store, now, publicBase: baseUrl }),
            yourcutDevice, yourcutEnabled: true,
            control: createControlService({ store, fetchImpl, now }),
            subject, scopes: grantedScopes, clientId: "quantum-mcp-local",
            catalogueScopes: SCOPES,
            bridgeSecret: "",
          });
          return result({
            content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
            structuredContent: data,
            isError: false,
          });
        } catch (err) {
          if (err?.safe === true && typeof err.code === "string") {
            const error = { code: err.code, message: err.message, retryable: Boolean(err.retryable),
              ...(typeof err.hint === "string" && err.hint ? { hint: err.hint } : {}),
              ...(err.details && typeof err.details === "object" && !Array.isArray(err.details)
                ? { details: err.details } : {}) };
            return result({
              content: [{ type: "text", text: JSON.stringify({ error }) }],
              structuredContent: { error },
              isError: true,
            });
          }
          return result({
            content: [{ type: "text", text: `Erreur ${tool.name}: échec de la source amont` }],
            isError: true,
          });
        }
      }
      default:
        return rpcError(msg.id, -32601, `Method not found: ${msg.method.slice(0, 128)}`);
    }
  }

  return {
    handleMessage,
    dataDir,
    storeKind: store.kind,
    scopes: grantedScopes,
    toolCount: TOOLS.filter((t) => hasScope(grantedScopes, t.scope)).length,
  };
}
