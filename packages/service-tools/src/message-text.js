// Extraction du texte d'un message Quantum Chat (chat.conversation_read).
//
// Cause racine bug 2026-12-21 (conversation « A Friendly Greeting From AI »,
// Quantum Zénith 4.2, réponse modèle vide) : le parsing MCP ne lisait que
// `message.text`. Or LibreChat stocke les réponses des endpoints agents /
// modèles de raisonnement dans `message.content[]` (parts `think`, `text`,
// `tool_call`, …) avec `text` souvent vide. Deux pertes possibles, toutes
// deux silencieuses avant ce correctif :
//   1. amont : le pont Quantum Chat (messageRow) ne transmet que `text` et
//      jette `content`/`error`/`unfinished` — le MCP reçoit un vide sans
//      aucun moyen de distinguer « réponse vide en base » de « content
//      parts non transmis » ;
//   2. MCP : même quand `content[]` est transmis, il était ignoré.
// Ici : on extrait text/reasoning/tool_calls de toutes les formes connues
// (LibreChat StoredContentPart + variantes OpenAI), bornées et en whitelist
// (jamais d'arguments ni de sortie d'outil, jamais d'objet amont brut), et
// un texte vide est marqué `empty: true` avec une raison honnête plutôt que
// rendu comme un `text: ""` muet.

const MAX_TEXT = 4_000;
const MAX_REASONING = 2_000;
const MAX_ERROR = 500;
const MAX_PARTS = 100;
const MAX_TOOL_CALLS = 20;

const trunc = (value, max) => (typeof value === "string" ? value.slice(0, max) : null);
const nonBlank = (value) => typeof value === "string" && value.trim().length > 0;

/** Part text payload: "…" | { value: "…" } (LibreChat TextData) | { text: "…" }. */
function partTextValue(value) {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") {
    if (typeof value.value === "string") return value.value;
    if (typeof value.text === "string") return value.text;
  }
  return null;
}

function toolCallName(call) {
  if (!call || typeof call !== "object") return null;
  const name = call.name ?? call.function?.name ?? call.tool_call?.name
    ?? call.tool_call?.function?.name ?? call.type ?? call.tool_call?.type;
  return nonBlank(name) ? name.trim().slice(0, 80) : null;
}

/**
 * Whitelist-extract one upstream message row.
 * Returns { text, empty, empty_reason?, reasoning?, tool_calls?,
 *           part_types?, error?, unfinished?, finish_reason? }.
 * `empty` means: no readable reply text after extraction (reasoning/tool
 * calls may still be present and are reported, never disguised as text).
 */
export function extractMessageText(message) {
  const m = message && typeof message === "object" ? message : {};
  const textParts = [];
  const reasoningParts = [];
  const toolCalls = [];
  const partTypes = [];
  let errorText = null;
  let attachments = 0;

  if (Array.isArray(m.content)) {
    for (const part of m.content.slice(0, MAX_PARTS)) {
      if (!part || typeof part !== "object") continue;
      const type = typeof part.type === "string" ? part.type.slice(0, 40) : "unknown";
      if (!partTypes.includes(type)) partTypes.push(type);
      switch (type) {
        case "text":
        case "text_delta":
        case "output_text":
        case "input_text": {
          const value = partTextValue(part.text);
          if (nonBlank(value)) textParts.push(value);
          break;
        }
        case "refusal": {
          const value = partTextValue(part.refusal ?? part.text);
          if (nonBlank(value)) textParts.push(value);
          break;
        }
        case "steer": {
          const value = partTextValue(part.steer ?? part.text);
          if (nonBlank(value)) textParts.push(value);
          break;
        }
        case "think":
        case "reasoning": {
          const value = partTextValue(part.think ?? part.reasoning ?? part.text);
          if (nonBlank(value)) reasoningParts.push(value);
          break;
        }
        case "tool_call": {
          const name = toolCallName(part);
          if (name && toolCalls.length < MAX_TOOL_CALLS) toolCalls.push(name);
          break;
        }
        case "error": {
          const value = partTextValue(part.error ?? part.text);
          if (nonBlank(value) && !errorText) errorText = value;
          break;
        }
        case "image_file":
        case "image_url":
        case "video_url":
        case "input_audio":
        case "file":
          attachments += 1;
          break;
        default:
          // summary / activity_label / agent_update / ask_user_question /
          // inconnu : type signalé dans part_types, contenu non relayé
          // (ce n'est pas le texte de la réponse).
          break;
      }
    }
  }

  for (const call of [...(Array.isArray(m.tool_calls) ? m.tool_calls : []),
    ...(Array.isArray(m.toolCalls) ? m.toolCalls : [])]) {
    const name = toolCallName(call);
    if (name && toolCalls.length < MAX_TOOL_CALLS && !toolCalls.includes(name)) toolCalls.push(name);
  }
  for (const key of ["reasoning", "reasoning_content", "reasoningContent"]) {
    if (nonBlank(m[key])) reasoningParts.push(m[key]);
  }
  if (!errorText && nonBlank(m.error)) errorText = m.error;

  // `text` legacy non vide = canonique (LibreChat le duplique parfois) ;
  // sinon le texte vit dans les content parts (cas Zénith 4.2).
  const partsText = textParts.join("\n").trim();
  const contentString = typeof m.content === "string" ? m.content : null;
  const rawText = nonBlank(m.text) ? m.text
    : nonBlank(partsText) ? partsText
    : nonBlank(contentString) ? contentString
    : "";
  const text = rawText.slice(0, MAX_TEXT);
  const reasoning = reasoningParts.join("\n").trim().slice(0, MAX_REASONING) || null;
  const empty = !nonBlank(text);

  const out = { text, empty };
  if (reasoning) out.reasoning = reasoning;
  if (toolCalls.length) out.tool_calls = toolCalls;
  if (partTypes.length) out.part_types = partTypes.slice(0, 20);
  if (errorText) out.error = errorText.slice(0, MAX_ERROR);
  if (m.unfinished === true) out.unfinished = true;
  const finishReason = trunc(m.finish_reason ?? m.finishReason, 80);
  if (finishReason) out.finish_reason = finishReason;

  if (empty) {
    const present = [
      reasoning ? "reasoning" : null,
      toolCalls.length ? "tool_calls" : null,
      attachments ? "pièces jointes" : null,
      partTypes.length ? `content parts (${partTypes.join(", ")})` : null,
    ].filter(Boolean);
    if (m.error === true || errorText) {
      out.empty_reason = `upstream_error: Quantum Chat marque ce message en erreur${errorText ? ` (${out.error})` : ""} et aucun texte de réponse n'est stocké.`;
    } else if (m.unfinished === true) {
      out.empty_reason = "unfinished: génération marquée inachevée côté Quantum Chat, aucun texte de réponse stocké.";
    } else if (present.length) {
      out.empty_reason = `no_text_part: aucun texte de réponse, mais le message contient ${present.join(" + ")} (voir reasoning/tool_calls/part_types).`;
    } else {
      // Cas observé le 2026-12-21 : ni texte ni content transmis. Honnête :
      // impossible de trancher côté MCP entre réponse vide en base et
      // content parts jetés par le pont amont (messageRow ne transmet que
      // `text`). Ne jamais présenter ce vide comme une réponse du modèle.
      out.empty_reason = "upstream_empty: Quantum Chat n'a transmis aucun contenu pour ce message (texte vide, ni content parts, ni reasoning, ni tool calls) : réponse modèle vide en base ou content parts non transmis par le pont amont — indistinguable côté MCP, vérifier dans Quantum AI.";
    }
  }
  return out;
}
