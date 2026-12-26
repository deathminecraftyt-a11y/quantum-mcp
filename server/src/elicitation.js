// Approbation dans l'app IA (Claude…) via MCP elicitation (MRTR
// 2026-07-28 : resultType=input_required + elicitation/create, le client
// affiche la carte, puis réessaie avec inputResponses + requestState).
// Décision Nlox 2026-12-21 : aucune carte de permission par action dans
// l'app Quantum (seul le « Tout accepter » initial y reste) ; la demande
// vit dans l'application IA. requestState = HMAC (attacker-controlled),
// lié sujet+client+outil+hash des arguments exacts, 10 min, usage unique
// côté store. « Tout accepter pour la session » choisi DANS l'app IA
// couvre 30 min les écritures non sensibles ; les sensibles demandent
// toujours l'élicitation exacte. Client sans élicitation déclarée
// (_meta absent) : FAIL-CLOSED pour les outils sensibles — runTool
// (tools.js) refuse approval_channel_required, approved=true
// auto-déclaré par l'IA ne vaut pas approbation (audit 2026-12-23).
// Le repli historique ne subsiste que pour les écritures non sensibles.
// Audit MCP unique 2026-12-26 (demande Mahmoudi : outils YourCut
// inutilisables dans les clients sans élicitation) : les écritures
// YourCut plan/enhanced ont DÉJÀ une approbation humaine obligatoire
// sur l'appareil (plan exact signé localement, ou approval_request_id
// signé) — l'élicitation y est une couche en plus, pas la seule. Sans
// élicitation déclarée, elles sont donc dispatchées vers l'appareil,
// qui refuse approval_required / plan_not_approved tant que l'humain
// n'a pas approuvé localement : rien ne s'exécute sans lui. Tous les
// autres outils sensibles (chat/wiki/search/cli/community,
// yourcut.device_revoke) restent fail-closed sans élicitation.
import { createHash, randomUUID } from "node:crypto";
import { sign, verify, hashId } from "./tokens.js";

import { YOURCUT_APPROVAL } from "./yourcut-tools.js";

export const ELICITATION_KEY = "quantum_approval";
const YOURCUT_SENSITIVE_TOOLS = Object.entries(YOURCUT_APPROVAL)
  .filter(([, level]) => level === "plan" || level === "enhanced")
  .map(([name]) => name);
export const ACCEPT_ALL_TTL_SEC = 30 * 60;

/** Écritures YourCut dont l'approbation humaine locale sur l'appareil
 * est obligatoire en aval : repli sans élicitation autorisé. */
export const YOURCUT_DEVICE_APPROVED_TOOLS = new Set(YOURCUT_SENSITIVE_TOOLS);

export const SENSITIVE_TOOLS = new Set([
  "chat.message_send", "wiki.article_publish", "wiki.draft_post",
  "wiki.comment_post", "wiki.link_start", "search.page_type",
  "search.tab_close", "search.bookmark_remove", "search.device_revoke",
  "search.live_view_token", "wiki.space_documents_delete", "cli.run",
  // Installation d'un skill = écriture d'un fichier d'instructions
  // persistant chez le client : sensible, jamais Tout accepter session.
  "hub.skills_install",
  // Ajouts communautaires : publier (public direct) et retirer demandent
  // toujours l'élicitation exacte, jamais couverts par Tout accepter session.
  ...["chat", "wiki", "search"].flatMap((p) => [
    `${p}.community_publish`, `${p}.community_remove`, `${p}.community_withdraw`,
  ]),
  // YourCut plan/enhanced : élicitation exacte dans l'app IA en plus de
  // l'approbation sur l'appareil, jamais Tout accepter session.
  "yourcut.device_revoke",
  ...YOURCUT_SENSITIVE_TOOLS,
]);

const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/** Le client déclare-t-il l'élicitation form (MRTR _meta ou legacy) ? */
export function clientDeclaresElicitation(params) {
  const metas = [params?._meta, params?.arguments?._meta];
  for (const meta of metas) {
    if (!isObj(meta)) continue;
    const caps = meta["io.modelcontextprotocol/clientCapabilities"]
      ?? meta.clientCapabilities ?? meta.capabilities;
    if (isObj(caps) && isObj(caps.elicitation)
        && (caps.elicitation.form !== undefined || caps.elicitation.url !== undefined
            || Object.keys(caps.elicitation).length === 0)) return true;
  }
  return false;
}

export function argsDigest(args) {
  const canon = (v) => Array.isArray(v) ? v.map(canon)
    : isObj(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v;
  return createHash("sha256").update(JSON.stringify(canon(args ?? {}))).digest("hex");
}

/** Résumé sûr pour la carte Claude : jamais de secret ni de texte long. */
export function approvalMessage(toolName, args = {}) {
  const bits = [];
  for (const key of ["url", "query", "title", "label", "selector", "space", "doc_key", "command", "control", "kind", "addon_id"]) {
    if (typeof args[key] === "string" && args[key]) bits.push(`${key}=${args[key].slice(0, 160)}`);
  }
  if (typeof args.text === "string") bits.push(`texte ${args.text.length} caractères`);
  if (typeof args.body === "string") bits.push(`contenu ${args.body.length} caractères`);
  return `Quantum demande votre permission dans cette application IA : ${toolName}`
    + (bits.length ? ` (${bits.join(", ")})` : "")
    + ". Aucune carte ne s'affichera dans l'app Quantum.";
}

export function needsElicitation(tool, args = {}) {
  if (!tool || tool.annotations?.readOnlyHint !== false) return false;
  // Deux temps spaces : le 1er appel (sans hash) ne fait que préparer.
  if ((tool.name === "wiki.space_documents_write" || tool.name === "wiki.space_documents_delete")
      && !args.approval_hash) return false;
  // Publication communautaire en 2 temps : le 1er appel (sans hash) ne
  // publie rien, il prépare le brouillon exact à approuver.
  if (/^(chat|wiki|search)\.community_publish$/.test(tool.name)
      && !args.approval_hash) return false;
  if (tool.name === "wiki.draft_propose") return false; // n'envoie rien
  if (tool.name === "yourcut.plan_preview") return false; // dry-run, zéro mutation
  return true;
}

export function buildInputRequired({ secret, subject, clientId, toolName, args, nowSec }) {
  const nonce = randomUUID();
  const requestState = sign({
    typ: "quantum_elicitation", v: 1, nonce,
    sub: hashId(secret, subject), client: hashId(secret, clientId ?? ""),
    tool: toolName, digest: argsDigest(args),
    iat: nowSec, exp: nowSec + 600,
  }, secret);
  return {
    nonce,
    result: {
      resultType: "input_required",
      inputRequests: {
        [ELICITATION_KEY]: {
          method: "elicitation/create",
          params: {
            mode: "form",
            message: approvalMessage(toolName, args),
            requestedSchema: {
              type: "object",
              properties: {
                decision: {
                  type: "string",
                  title: "Permission Quantum",
                  description: "Autoriser cette action exacte, tout accepter pour la session (non sensible, 30 min), ou refuser.",
                  enum: ["accept_once", "accept_all_session", "decline"],
                  enumNames: ["Autoriser une fois", "Tout accepter pour la session", "Refuser"],
                  default: "decline",
                },
              },
              required: ["decision"],
            },
          },
        },
      },
      requestState,
    },
  };
}

/** Vérifie le retry MRTR. Retourne {decision, nonce} ou null. */
export function verifyElicitationRetry({ secret, subject, clientId, toolName, args, params, nowSec }) {
  const state = verify(params?.requestState, secret, { typ: "quantum_elicitation", nowSec, requireExp: true });
  if (!state || state.tool !== toolName || state.digest !== argsDigest(args)
      || state.sub !== hashId(secret, subject)
      || state.client !== hashId(secret, clientId ?? "")) return null;
  const resp = params?.inputResponses?.[ELICITATION_KEY];
  if (!isObj(resp)) return null;
  if (resp.action === "decline" || resp.action === "cancel") {
    return { decision: "decline", nonce: state.nonce };
  }
  if (resp.action !== "accept") return null;
  const decision = resp.content?.decision;
  if (!["accept_once", "accept_all_session", "decline"].includes(decision)) return null;
  return { decision, nonce: state.nonce };
}

export const acceptAllKey = (secret, subject, clientId) =>
  `elicit-accept-all:${hashId(secret, subject)}:${hashId(secret, clientId ?? "")}`;
export const elicitationNonceKey = (nonce) => `elicit-nonce:${nonce}`;
