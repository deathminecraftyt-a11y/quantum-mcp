#!/usr/bin/env node
// CLI Quantum locale, derrière le MCP unique.
// Méthode inspirée de CLI-Anything (HKUDS, Apache-2.0) réimplémentée en
// propre : aucun code tiers copié, aucune installation de harness, aucun
// shell, aucun subprocess. Chaque projet Quantum (chat, wiki, search, hub,
// releases, ecosystem, yourcut, control) expose ses commandes « quantum <projet> <commande> »
// dérivées du registre d'outils MCP ; l'exécution passe par l'outil MCP
// cli.run, qui re-contrôle scopes et approbations côté serveur.
//
// Usage :
//   node cli/quantum.mjs catalog [projet]        catalogue JSON (hors ligne)
//   node cli/quantum.mjs run "quantum wiki search" '{"query":"Quantum"}'
//        exécution via le MCP (QUANTUM_MCP_TOKEN requis, jamais journalisé)
//   node cli/quantum.mjs help
import { TOOLS, hasScope } from "../server/src/tools.js";
import { buildCliCatalog, parseCliCommand } from "../server/src/cli-bridge.js";

const ENDPOINT = process.env.QUANTUM_MCP_URL || "https://quantum-mcp-nlox.vercel.app/mcp";
const [cmd, ...rest] = process.argv.slice(2);

function fail(message) {
  console.error(JSON.stringify({ ok: false, error: message }));
  process.exit(1);
}

if (!cmd || cmd === "help" || cmd === "--help") {
  console.log(JSON.stringify({
    cli: "quantum",
    usage: [
      "quantum catalog [chat|wiki|search|hub|releases|ecosystem|cli|yourcut|control]",
      'quantum run "quantum <projet> <commande>" \'<arguments JSON>\'',
    ],
    shell: false,
    note: "Exécution via le MCP Quantum unique (cli.run) ; scopes et approbations re-contrôlés côté serveur. QUANTUM_MCP_TOKEN requis pour run, jamais affiché.",
  }, null, 2));
} else if (cmd === "catalog") {
  const project = rest[0] ?? null;
  if (project && !["chat", "wiki", "search", "hub", "releases", "ecosystem", "cli", "yourcut", "control"].includes(project))
    fail(`projet inconnu: ${project}`);
  // Catalogue public complet hors ligne (noms/scopes seulement, aucun secret) ;
  // le catalogue MCP cli.catalog, lui, est filtré par les scopes accordés.
  const tools = process.env.QUANTUM_YOURCUT_ACCOUNT !== "0"
    ? TOOLS : TOOLS.filter((t) => !t.name.startsWith("yourcut."));
  console.log(JSON.stringify(buildCliCatalog(tools, ["quantum:full"], hasScope, project), null, 2));
} else if (cmd === "run") {
  const [command, argsJson] = rest;
  if (!command || !parseCliCommand(command))
    fail('commande invalide : format exact "quantum <projet> <commande>" (voir catalog)');
  let args = {};
  if (argsJson !== undefined) {
    try { args = JSON.parse(argsJson); } catch { fail("arguments : JSON invalide"); }
    if (!args || typeof args !== "object" || Array.isArray(args)) fail("arguments : objet JSON requis");
  }
  const token = process.env.QUANTUM_MCP_TOKEN;
  if (!token) fail("QUANTUM_MCP_TOKEN absent : connecte le MCP Quantum (compte Quantum) et fournis le jeton par l'environnement, jamais en argument.");
  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "cli.run", arguments: { command, arguments: args } },
    }),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* SSE ou erreur brute ci-dessous */ }
  if (!res.ok || !data) fail(`MCP HTTP ${res.status}`);
  console.log(JSON.stringify(data.result ?? data.error ?? data, null, 2));
  if (data.error || data.result?.isError) process.exit(1);
} else {
  fail(`commande inconnue: ${cmd} (catalog | run | help)`);
}
