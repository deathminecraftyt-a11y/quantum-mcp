// Durcissement QA sécurité 2026-12-20 : SSRF, redirections, cache borné.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createHttpClient, decodeEntities, validateSourceUrl } from "../src/http.js";

test("validateSourceUrl refuse les hôtes privés même en https", () => {
  for (const url of ["https://169.254.169.254/", "https://192.168.1.1/", "https://nas.local/", "https://[fd00::1]/"]) {
    assert.throws(() => validateSourceUrl(url), undefined, url);
  }
  assert.ok(validateSourceUrl("https://wiki-ai.lovable.app/"));
});

test("redirection hors origine : aucune requête émise vers la cible", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    return { status: 302, ok: false, url, headers: new Map([["location", "https://169.254.169.254/"]]),
      text: async () => "", arrayBuffer: async () => new ArrayBuffer(0) };
  };
  // headers Map n'a pas .get compatible ? Map.get existe.
  const http = createHttpClient({ fetchImpl });
  await assert.rejects(http.getText("https://wiki-ai.lovable.app/page"));
  assert.equal(calls.length, 1);
});

test("redirection même origine suivie manuellement (max 3)", async () => {
  let n = 0;
  const fetchImpl = async (url) => {
    n += 1;
    if (n === 1) return { status: 301, ok: false, url, headers: { get: (k) => k === "location" ? "/autre" : null } };
    return { status: 200, ok: true, url, headers: { get: () => null },
      arrayBuffer: async () => Buffer.from("contenu") };
  };
  const http = createHttpClient({ fetchImpl });
  assert.equal(await http.getText("https://wiki-ai.lovable.app/page"), "contenu");
  assert.equal(n, 2);
});

test("decodeEntities hors plage ne lève pas", () => {
  assert.equal(decodeEntities("&#999999999;"), "&#999999999;");
  assert.equal(decodeEntities("&#x110000;"), "&#x110000;");
  assert.equal(decodeEntities("caf&#233;"), "café");
});

test("decodeEntities: entités françaises et typographie courantes", () => {
  assert.equal(
    decodeEntities("caf&eacute; &agrave; No&euml;l, fran&ccedil;ais, &oelig;uvre, h&ocirc;tel, fa&ccedil;ade, &Eacute;t&eacute;, &laquo; d&eacute;j&agrave;-vu &raquo;"),
    "café à Noël, français, œuvre, hôtel, façade, Été, « déjà-vu »");
  assert.equal(
    decodeEntities("l&rsquo;article&hellip; test &mdash; suite &ndash; fin, 5&nbsp;&euro;, &copy; &deg;C, &OElig;uvre, &Ccedil;a, na&iuml;f, gar&ccedil;on, &ucirc;, &Agrave;, &Egrave;, &Icirc;, &Uuml;, &yuml;, &aelig;, &szlig;, &sect;3, &para;, &middot;, &ldquo;oui&rdquo;, &lsquo;non&rsquo;, &trade;, &le; &ge; &ne; &infin;"),
    "l’article… test — suite – fin, 5 €, © °C, Œuvre, Ça, naïf, garçon, û, À, È, Î, Ü, ÿ, æ, ß, §3, ¶, ·, “oui”, ‘non’, ™, ≤ ≥ ≠ ∞");
});

test("decodeEntities: inconnu/prototype/contrôles restent bruts, sans décodage partiel", () => {
  assert.equal(decodeEntities("&entiteinconnue; &constructor; &toString; &hasOwnProperty;"),
    "&entiteinconnue; &constructor; &toString; &hasOwnProperty;");
  assert.equal(decodeEntities("&#0; &#xD800; &#x1F; &#x7F;"), "&#0; &#xD800; &#x1F; &#x7F;");
  assert.equal(decodeEntities("&eacute sans point-virgule"), "&eacute sans point-virgule");
  assert.equal(decodeEntities("&amp;eacute;"), "&eacute;"); // pas de double décodage
});
