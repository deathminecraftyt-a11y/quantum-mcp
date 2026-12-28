#!/usr/bin/env node
// MCP Quantum en local, transport stdio (Claude Desktop et clients MCP
// locaux génériques). Une commande :
//
//   node server/stdio.js
//
// Aucun Upstash, aucun quota, aucune clé à fournir : l'état et les
// secrets vivent dans ~/.quantum-mcp (QUANTUM_MCP_LOCAL_DATA_DIR pour
// changer). stdout est réservé au protocole MCP ; les logs vont sur
// stderr. Voir docs/16-mcp-local-et-cloud.md.
import { createInterface } from "node:readline";
import { createLocalMcp } from "./src/local-mcp.js";

const local = createLocalMcp();
console.error(`quantum-mcp local (stdio): ${local.toolCount} outils, données ${local.dataDir}, store ${local.storeKind}`);

const rl = createInterface({ input: process.stdin, terminal: false });
for await (const line of rl) {
  const trimmed = line.trim();
  if (!trimmed) continue;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })}\n`);
    continue;
  }
  const messages = Array.isArray(msg) ? msg : [msg];
  for (const one of messages) {
    const response = await local.handleMessage(one);
    if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
  }
}
