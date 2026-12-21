// Fixtures chat.conversation_read : extraction texte/reasoning/tool calls
// et marquage honnête des réponses vides (bug 2026-12-21, Zénith 4.2 :
// réponse modèle rendue text:"" sans explication).
import { test } from "node:test";
import assert from "node:assert/strict";
import { extractMessageText } from "../src/message-text.js";

test("texte legacy non vide : canonique, pas de doublon avec les parts", () => {
  const r = extractMessageText({
    text: "Bonjour !",
    content: [{ type: "text", text: "Bonjour !" }],
  });
  assert.equal(r.text, "Bonjour !");
  assert.equal(r.empty, false);
  assert.equal(r.empty_reason, undefined);
});

test("cas Zénith 4.2 : text vide, réponse dans content parts think+text", () => {
  const r = extractMessageText({
    sender: "Quantum Zénith 4.2",
    text: "",
    content: [
      { type: "think", think: "Saluer chaleureusement." },
      { type: "text", text: "Bonjour ! Ravi de vous voir." },
    ],
  });
  assert.equal(r.text, "Bonjour ! Ravi de vous voir.");
  assert.equal(r.empty, false);
  assert.equal(r.reasoning, "Saluer chaleureusement.");
  assert.deepEqual(r.part_types, ["think", "text"]);
});

test("parts LibreChat TextData {value} et variantes OpenAI", () => {
  const r = extractMessageText({
    text: "",
    content: [
      { type: "think", think: { value: "réflexion" } },
      { type: "text", text: { value: "Réponse A" } },
      { type: "output_text", text: "Réponse B" },
    ],
  });
  assert.equal(r.text, "Réponse A\nRéponse B");
  assert.equal(r.reasoning, "réflexion");
});

test("content string et reasoning_content plats", () => {
  const r = extractMessageText({ text: "", content: "Texte plat", reasoning_content: "pensée" });
  assert.equal(r.text, "Texte plat");
  assert.equal(r.reasoning, "pensée");
  assert.equal(r.empty, false);
});

test("reasoning seul : empty:true, raison no_text_part, reasoning conservé", () => {
  const r = extractMessageText({
    text: "",
    content: [{ type: "think", think: "Je réfléchis mais ne réponds pas." }],
  });
  assert.equal(r.text, "");
  assert.equal(r.empty, true);
  assert.match(r.empty_reason, /^no_text_part:/);
  assert.equal(r.reasoning, "Je réfléchis mais ne réponds pas.");
});

test("tool calls seuls : noms seulement, jamais arguments/sorties", () => {
  const r = extractMessageText({
    text: "",
    content: [{
      type: "tool_call",
      tool_call: { name: "web_search", args: { q: "secret-query" }, output: "secret-output" },
    }],
    tool_calls: [{ function: { name: "calculator", arguments: "{\"x\":1}" } }],
  });
  assert.equal(r.empty, true);
  assert.match(r.empty_reason, /^no_text_part:/);
  assert.deepEqual(r.tool_calls, ["web_search", "calculator"]);
  assert.ok(!JSON.stringify(r).includes("secret"));
});

test("vide amont total (cas observé) : empty:true + upstream_empty honnête", () => {
  // Forme exacte rendue par le pont Quantum Chat actuel (messageRow ne
  // transmet que text) quand la réponse vit dans content[] côté base.
  const r = extractMessageText({ sender: "Quantum Zénith 4.2", isCreatedByUser: false, text: "" });
  assert.equal(r.text, "");
  assert.equal(r.empty, true);
  assert.match(r.empty_reason, /^upstream_empty:/);
  assert.match(r.empty_reason, /indistinguable côté MCP/);
});

test("erreur et unfinished amont : raisons distinctes", () => {
  const err = extractMessageText({ text: "", error: true, content: [{ type: "error", error: "provider down" }] });
  assert.equal(err.empty, true);
  assert.match(err.empty_reason, /^upstream_error:/);
  assert.equal(err.error, "provider down");
  const un = extractMessageText({ text: "", unfinished: true, finish_reason: "length" });
  assert.equal(un.empty, true);
  assert.match(un.empty_reason, /^unfinished:/);
  assert.equal(un.unfinished, true);
  assert.equal(un.finish_reason, "length");
});

test("pièces jointes / parts non-texte : signalées, contenu non relayé", () => {
  const r = extractMessageText({
    text: "",
    content: [
      { type: "image_file", image_file: { file_id: "f1", filepath: "/secret/path.png" } },
      { type: "summary", content: [{ type: "text", text: "résumé interne" }] },
    ],
  });
  assert.equal(r.empty, true);
  assert.match(r.empty_reason, /^no_text_part:/);
  assert.deepEqual(r.part_types, ["image_file", "summary"]);
  assert.ok(!JSON.stringify(r).includes("/secret/path.png"));
  assert.ok(!JSON.stringify(r).includes("résumé interne"));
});

test("bornes : texte/reasoning tronqués, message null ou hostile", () => {
  const r = extractMessageText({ text: "x".repeat(9_000), reasoning: "y".repeat(9_000) });
  assert.equal(r.text.length, 4_000);
  assert.equal(r.reasoning.length, 2_000);
  for (const bad of [null, undefined, "texte", 42, { content: "ok", text: null }, { content: [null, { type: 7 }, { type: "text", text: 5 }] }]) {
    const out = extractMessageText(bad);
    assert.equal(typeof out.text, "string");
    assert.equal(typeof out.empty, "boolean");
    if (out.empty) assert.match(out.empty_reason, /^(upstream_empty|no_text_part|upstream_error|unfinished):/);
  }
});
