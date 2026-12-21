// Tests du module durci proposé (fetch simulé, aucun réseau, aucun secret réel).
// Lancer depuis rls-agents/3-mcp/ :
//   node --test tests/wiki-space-documents.hardened.test.js
// À l'intégration dans search-pairing, l'import devient
// "../src/wiki-space-documents.js" (contenu = wiki-space-documents.hardened.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  spaceDocKeyAllowed, validateSpaceDocRef, assertPayloadSafe,
  wikiSpaceDocumentsList, wikiSpaceDocumentsRead,
  wikiSpaceDocumentsWrite, wikiSpaceDocumentsDelete,
} from "../src/wiki-space-documents.js";

const AUTHOR = "11111111-1111-4111-8111-111111111111";
const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
const jwt = (claims) => `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url(claims)}.signature-test`;
const USER_JWT = jwt({ role: "authenticated", sub: AUTHOR, exp: 4102444800 });
const ANON_JWT = jwt({ role: "anon", exp: 4102444800 });
const SERVICE_JWT = jwt({ role: "service_role", exp: 4102444800 });

const AUTH = {
  url: "https://example.supabase.co", key: "sb_publishable_test",
  accessToken: USER_JWT, authorId: AUTHOR,
};
const config = { wikiLink: { resolveAccessToken: async () => AUTH } };
const configWith = (auth) => ({ wikiLink: { resolveAccessToken: async () => auth } });

function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    const { status = 200, body = [], rawText } = handler(url, init) ?? {};
    const text = rawText ?? JSON.stringify(body);
    return {
      ok: status < 300, status,
      text: async () => text,
      json: async () => JSON.parse(text),
    };
  };
  fn.calls = calls;
  return fn;
}
const noNetwork = () => fakeFetch(() => { throw new Error("ne doit pas être appelé"); });
// Flux en 2 temps (approval_hash) : pending sans réseau, puis exécution.
async function approvedWrite(fetchImpl, cfg, args) {
  const pending = await wikiSpaceDocumentsWrite(fetchImpl, cfg, args);
  assert.equal(pending.status, "approval_pending");
  assert.equal(pending.written, false);
  return wikiSpaceDocumentsWrite(fetchImpl, cfg,
    { ...args, approved: true, approval_hash: pending.approval_hash });
}
async function approvedDelete(fetchImpl, cfg, args) {
  const pending = await wikiSpaceDocumentsDelete(fetchImpl, cfg, args);
  assert.equal(pending.status, "approval_pending");
  return wikiSpaceDocumentsDelete(fetchImpl, cfg,
    { ...args, approved: true, approval_hash: pending.approval_hash });
}

// ---------- Régressions du comportement d'origine ----------

test("liste fermée: spaces autorisés et doc_key", () => {
  assert.equal(spaceDocKeyAllowed("office", "notes"), true);
  assert.equal(spaceDocKeyAllowed("office", "doc:rapport-2026"), true);
  assert.equal(spaceDocKeyAllowed("edukids", "flashcards"), true);
  assert.equal(spaceDocKeyAllowed("ai", "prompt:resume"), true);
  assert.equal(spaceDocKeyAllowed("ai", "credentials"), false);
  assert.equal(spaceDocKeyAllowed("tools", "passwords"), false);
  assert.equal(spaceDocKeyAllowed("browser", "history"), false);
  assert.equal(spaceDocKeyAllowed("office", "Notes"), false);
  assert.equal(spaceDocKeyAllowed("office", "../etc"), false);
});

test("spaces interdits refusés avant tout appel réseau", async () => {
  for (const space of ["admin", "settings", "signature", "approvals", "chat", "browser", "wiki"]) {
    const fetchImpl = noNetwork();
    await assert.rejects(
      wikiSpaceDocumentsWrite(fetchImpl, config,
        { space, doc_key: "x", payload: {}, base_version: 0, approved: true }),
      (e) => e.code === "forbidden_space");
    assert.equal(fetchImpl.calls.length, 0);
  }
});

test("write: sans approval_hash rien n'est écrit; hash + approved strict exigés ensuite", async () => {
  const fetchImpl = noNetwork();
  const args = { space: "office", doc_key: "notes", payload: [], base_version: 0 };
  const pending = await wikiSpaceDocumentsWrite(fetchImpl, config, args);
  assert.equal(pending.status, "approval_pending");
  assert.match(pending.approval_hash, /^[0-9a-f]{64}$/);
  for (const approved of [undefined, false, "true", 1]) {
    await assert.rejects(
      wikiSpaceDocumentsWrite(fetchImpl, config,
        { ...args, approved, approval_hash: pending.approval_hash }),
      (e) => e.code === "approval_required");
  }
  // Contenu modifié après approbation = refus, aucun réseau.
  await assert.rejects(
    wikiSpaceDocumentsWrite(fetchImpl, config,
      { ...args, payload: [{ x: 1 }], approved: true, approval_hash: pending.approval_hash }),
    (e) => e.code === "approval_hash_mismatch");
  await assert.rejects(
    wikiSpaceDocumentsDelete(fetchImpl, config,
      { space: "office", doc_key: "notes", base_version: 2, approved: true, approval_hash: pending.approval_hash }),
    (e) => e.code === "approval_hash_mismatch");
  for (const base_version of [undefined, -1, 1.5, "0", 2147483648, NaN]) {
    await assert.rejects(
      wikiSpaceDocumentsWrite(fetchImpl, config,
        { space: "office", doc_key: "notes", payload: [], approved: true, base_version }),
      (e) => e.code === "validation");
  }
  assert.equal(fetchImpl.calls.length, 0);
});

test("quota création: 100 documents vivants = quota_exceeded, aucun RPC", async () => {
  const rows = Array.from({ length: 100 }, (_, i) => ({
    space: "office", doc_key: "notes", version: 1, created_at: "t", updated_at: "t",
  }));
  const fetchImpl = fakeFetch((url) => ({ body: url.includes("rpc/") ? [] : rows }));
  await assert.rejects(
    approvedWrite(fetchImpl, config,
      { space: "lab", doc_key: "notebook", payload: [], base_version: 0 }),
    (e) => e.code === "quota_exceeded");
  assert.ok(fetchImpl.calls.every((c) => !c.url.includes("rpc/")));
});

test("list: métadonnées seulement, filtre propriétaire, en-têtes publishable+jeton", async () => {
  const fetchImpl = fakeFetch(() => ({ body: [
    { space: "office", doc_key: "notes", version: 3, created_at: "t0", updated_at: "t1", payload: { secret: "ne doit pas sortir" } },
  ] }));
  const out = await wikiSpaceDocumentsList(fetchImpl, config, { space: "office" });
  assert.equal(out.total, 1);
  assert.equal(out.returned, 1);
  assert.equal(out.truncated, false);
  assert.equal("payload" in out.documents[0], false);
  const { url, init } = fetchImpl.calls[0];
  assert.ok(url.startsWith("https://example.supabase.co/rest/v1/space_documents?"));
  assert.ok(url.includes(`user_id=eq.${AUTHOR}`));
  assert.ok(!url.includes("payload"), "select sans payload");
  assert.equal(init.headers.authorization, `Bearer ${USER_JWT}`);
  assert.equal(init.headers.apikey, "sb_publishable_test");
  assert.equal(init.redirect, "error");
});

test("read/write/delete: chemins heureux inchangés, aucun payload ré-émis en écriture", async () => {
  const readFetch = fakeFetch(() => ({ body: [
    { space: "lab", doc_key: "notebook", payload: [{ id: "e1" }], version: 2, created_at: "t0", updated_at: "t1" },
  ] }));
  const read = await wikiSpaceDocumentsRead(readFetch, config, { space: "lab", doc_key: "notebook" });
  assert.equal(read.version, 2);
  assert.deepEqual(read.payload, [{ id: "e1" }]);

  const writeFetch = fakeFetch(() => ({ body: [
    { space: "office", doc_key: "notes", version: 1, updated_at: "t1" },
  ] }));
  const written = await approvedWrite(writeFetch, config, {
    space: "office", doc_key: "notes", payload: [{ id: "n1", text: "bonjour" }],
    base_version: 0, approved: true,
  });
  assert.equal(written.status, "written");
  assert.equal("payload" in written, false);
  assert.ok(writeFetch.calls.at(-1).url.endsWith("/rest/v1/rpc/space_doc_put"));
  const sent = JSON.parse(writeFetch.calls.at(-1).init.body);
  assert.deepEqual(Object.keys(sent).sort(),
    ["p_base_version", "p_doc_key", "p_payload", "p_space"],
    "aucun user_id envoyé: l'identité vient de auth.uid() côté RPC");

  const deleteFetch = fakeFetch(() => ({ body: [
    { space: "store", doc_key: "favorites", version: 4, deleted_at: "t2" },
  ] }));
  const deleted = await approvedDelete(deleteFetch, config, {
    space: "store", doc_key: "favorites", base_version: 3, approved: true,
  });
  assert.equal(deleted.status, "deleted");
  assert.ok(deleteFetch.calls.at(-1).url.endsWith("/rest/v1/rpc/space_doc_delete"));
});

test("conflit de version (message, code 40001, unique 23505) = erreur typée", async () => {
  for (const body of [
    { message: "version_conflict: server version is 5" },
    { code: "40001", message: "serialization failure" },
    { code: "23505", message: "duplicate key value violates unique constraint" },
  ]) {
    const fetchImpl = fakeFetch(() => ({ status: 409, body }));
    await assert.rejects(
      approvedWrite(fetchImpl, config, {
        space: "office", doc_key: "notes", payload: [], base_version: 3, approved: true,
      }),
      (e) => e.code === "version_conflict" && /relis/.test(e.message) &&
        !/server version is 5|duplicate key/.test(e.message));
  }
});

// ---------- Jamais service-role, publishable + jeton lié ----------

test("clé/jeton service-role refusés avant réseau, sous toutes leurs formes", async () => {
  const badAuths = [
    { ...AUTH, key: "sb_secret_test123456" },
    { ...AUTH, key: SERVICE_JWT },                       // JWT service_role en clé
    { ...AUTH, accessToken: SERVICE_JWT },               // JWT service_role en jeton
    { ...AUTH, key: "prefix-service_role-suffix" },
    { ...AUTH, key: USER_JWT },                          // jeton utilisateur comme clé
    { ...AUTH, accessToken: ANON_JWT },                  // anon comme jeton
    { ...AUTH, accessToken: jwt({ role: "authenticated", sub: "22222222-2222-4222-8222-222222222222", exp: 4102444800 }) },
    { ...AUTH, accessToken: jwt({ role: "authenticated", sub: AUTHOR, exp: 1000000000 }) }, // expiré
    { ...AUTH, url: "http://example.supabase.co" },
    { ...AUTH, url: "https://example.supabase.co@evil.example" },
    { ...AUTH, url: "https://example.supabase.co/rest/v1" },
    { ...AUTH, url: "https://localhost" },
    { ...AUTH, url: "https://127.0.0.1" },
    { ...AUTH, key: "sb_publishable_test\ninjection" },
    { ...AUTH, authorId: "pas-un-uuid" },
  ];
  for (const auth of badAuths) {
    const fetchImpl = noNetwork();
    await assert.rejects(wikiSpaceDocumentsList(fetchImpl, configWith(auth), {}),
      (e) => ["wiki_not_linked", "wiki_auth_expired"].includes(e.code) &&
        !e.message.includes("sb_secret") && !e.message.includes(SERVICE_JWT));
    assert.equal(fetchImpl.calls.length, 0);
  }
  // Formes légitimes acceptées : clé anon JWT legacy, jeton opaque interne.
  for (const auth of [{ ...AUTH, key: ANON_JWT }, { ...AUTH, key: "publishable-test", accessToken: "user-token-test" }]) {
    const fetchImpl = fakeFetch(() => ({ body: [] }));
    const out = await wikiSpaceDocumentsList(fetchImpl, configWith(auth), {});
    assert.equal(out.total, 0);
  }
});

test("sans liaison: fail-closed; erreur wikiLink assainie (code gardé, message remplacé)", async () => {
  const fetchImpl = noNetwork();
  await assert.rejects(wikiSpaceDocumentsList(fetchImpl, {}, {}),
    (e) => e.code === "wiki_not_linked");
  const leaky = { wikiLink: { resolveAccessToken: async () => {
    const err = new Error(`détail amont avec jeton ${USER_JWT} et sb_secret_xyz`);
    err.code = "wiki_link_revoked"; err.safe = true; err.retryable = false;
    throw err;
  } } };
  await assert.rejects(wikiSpaceDocumentsList(fetchImpl, leaky, {}),
    (e) => e.code === "wiki_link_revoked" &&
      !e.message.includes(USER_JWT) && !e.message.includes("sb_secret"));
  const unknown = { wikiLink: { resolveAccessToken: async () => {
    const err = new Error("quoi que ce soit");
    err.code = "code_invente"; err.safe = true;
    throw err;
  } } };
  await assert.rejects(wikiSpaceDocumentsList(fetchImpl, unknown, {}),
    (e) => e.code === "wiki_not_linked");
  assert.equal(fetchImpl.calls.length, 0);
});

// ---------- Scan anti-secret récursif + JSON strict + 256 Kio ----------

test("payload: secrets en valeur (formes élargies) et en clé", () => {
  const secretValues = [
    "sk-abcdefghijklmnop1234", "sk-proj-abcdefghijklmnop1234",
    "sk_live_abcdefghijklmnop1234", "whsec_abcdefghijklmnop1234",
    "gho_abcdefghijklmnopqrstuv", "glpat-abcdefghijklmnop",
    "AIza" + "a".repeat(35), "npm_" + "a".repeat(24),
    "hf_" + "a".repeat(24), "sb_secret_abcdefgh",
    "mot de passe password: hunter2", 'api_key = "abcdef"',
    "sk-\u200babcdefghijklmnop1234", // zero-width inséré
    USER_JWT,
  ];
  for (const v of secretValues) {
    assert.throws(() => assertPayloadSafe({ note: v }),
      (e) => e.code === "secret_detected", v.slice(0, 24));
  }
  const secretKeys = [
    "api_key", "openai_api_key", "x-api-key", "client_secret", "secret_key",
    "user_password", "password_hash", "session_token", "token", "auth",
    "authorization", "cookie", "totp", "privateKey",
  ];
  for (const k of secretKeys) {
    assert.throws(() => assertPayloadSafe({ [k]: "x" }),
      (e) => e.code === "secret_detected", k);
  }
  // Secret porté par la clé elle-même, et imbriqué profond.
  assert.throws(() => assertPayloadSafe({ "sk-abcdefghijklmnop1234": 1 }),
    (e) => e.code === "secret_detected");
  assert.throws(() => assertPayloadSafe({ a: [{ b: { note: "ghp_" + "a".repeat(24) } }] }),
    (e) => e.code === "secret_detected");
  // Usages légitimes non bloqués.
  const ok = assertPayloadSafe({
    title: "Notes", tokens: 1200, token_count: 42, author: "Nlox",
    cookieConsent: true, items: [1, 2, null, true],
  });
  assert.ok(ok.bytes > 0 && /^[0-9a-f]{64}$/.test(ok.sha256));
});

test("payload: JSON strict, taille 256 Kio, profondeur, circulaire", () => {
  assert.throws(() => assertPayloadSafe("texte"), (e) => e.code === "validation");
  assert.throws(() => assertPayloadSafe({ big: "a".repeat(300000) }),
    (e) => e.code === "validation");
  // Frontière exacte : 262144 octets admis, 262145 refusés.
  const frame = JSON.stringify({ t: "" }).length;
  assertPayloadSafe({ t: "a".repeat(262144 - frame) });
  assert.throws(() => assertPayloadSafe({ t: "a".repeat(262145 - frame) }),
    (e) => e.code === "validation");
  let deep = {}; let cur = deep;
  for (let i = 0; i < 20; i++) { cur.next = {}; cur = cur.next; }
  assert.throws(() => assertPayloadSafe(deep), (e) => e.code === "validation");
  const circular = {}; circular.self = circular;
  assert.throws(() => assertPayloadSafe(circular), (e) => e.code === "validation");
  for (const bad of [
    { v: undefined }, { v: () => 1 }, { v: 10n }, { v: NaN }, { v: Infinity },
    { v: new Date(0) }, { v: new Map() }, { __proto__: { polluted: true } },
    { constructor: "x" },
  ]) {
    assert.throws(() => assertPayloadSafe(bad), (e) => e.code === "validation");
  }
  assert.equal({}.polluted, undefined);
});

// ---------- Erreurs typées sans fuite, not_deployed honnête ----------

test("not_deployed seulement sur preuve; delete absent = document_not_found", async () => {
  const notDeployedBodies = [
    { code: "PGRST205", message: "Could not find the table 'public.space_documents' in the schema cache" },
    { code: "PGRST202", message: "Could not find the function public.space_doc_put" },
    { code: "42P01", message: 'relation "public.space_documents" does not exist' },
    { code: "42501", message: "permission denied for function space_doc_put" },
  ];
  for (const body of notDeployedBodies) {
    const fetchImpl = fakeFetch(() => ({ status: 404, body }));
    await assert.rejects(wikiSpaceDocumentsList(fetchImpl, config, {}),
      (e) => e.code === "space_documents_not_deployed" &&
        !/schema cache|permission denied/.test(e.message));
  }
  // 404 générique : pas d'affirmation « migration absente ».
  const generic404 = fakeFetch(() => ({ status: 404, body: { message: "not found" } }));
  await assert.rejects(wikiSpaceDocumentsList(generic404, config, {}),
    (e) => e.code === "wiki_validation" && /HTTP 404/.test(e.message));
  // Delete d'un document absent (P0002) : document_not_found, pas not_deployed.
  const deleteMissing = fakeFetch(() => ({
    status: 404, body: { code: "P0002", message: "document not found" },
  }));
  await assert.rejects(
    approvedDelete(deleteMissing, config,
      { space: "store", doc_key: "favorites", base_version: 1, approved: true }),
    (e) => e.code === "document_not_found");
  // Auth requise (42501) vs refus d'auth HTTP.
  const authRequired = fakeFetch(() => ({
    status: 403, body: { code: "42501", message: "authentication required" },
  }));
  await assert.rejects(wikiSpaceDocumentsList(authRequired, config, {}),
    (e) => e.code === "wiki_auth_expired");
});

test("aucune fuite: corps amont, identifiants fournis, statut seul", async () => {
  const leakyUpstream = fakeFetch(() => ({
    status: 400,
    body: { code: "22023", message: `détail interne ${USER_JWT} sb_secret_abcdefgh` },
  }));
  await assert.rejects(
    approvedWrite(leakyUpstream, config, {
      space: "office", doc_key: "notes", payload: [], base_version: 0, approved: true,
    }),
    (e) => !e.message.includes(USER_JWT) && !e.message.includes("sb_secret"));
  // doc_key hostile non ré-émis dans le message.
  assert.throws(
    () => validateSpaceDocRef({ space: "office", doc_key: "sk-abcdefghijklmnop1234\ninjection" }),
    (e) => e.code === "doc_key_not_allowed" && !e.message.includes("sk-"));
  assert.throws(
    () => validateSpaceDocRef({ space: "x".repeat(5000), doc_key: "notes" }),
    (e) => e.code === "unknown_space" && e.message.length < 300);
  assert.throws(
    () => validateSpaceDocRef({ space: "nope", doc_key: "x" }),
    (e) => e.code === "unknown_space");
  assert.throws(
    () => validateSpaceDocRef({ space: "ai", doc_key: "config" }),
    (e) => e.code === "doc_key_not_allowed");
});

test("réponses incohérentes refusées sans rien rendre ni confirmer", async () => {
  // Ligne d'un autre space / doc_key hors liste / version absurde en list.
  for (const row of [
    { space: "lab", doc_key: "notebook", version: 1 },
    { space: "office", doc_key: "credentials", version: 1 },
    { space: "office", doc_key: "notes", version: 0 },
    { space: "office", doc_key: "notes", version: "3" },
  ]) {
    const fetchImpl = fakeFetch(() => ({ body: [row] }));
    await assert.rejects(wikiSpaceDocumentsList(fetchImpl, config, { space: "office" }),
      (e) => e.code === "wiki_upstream_unavailable");
  }
  // Read : autre document que demandé, doublon, secret stocké hors MCP.
  const wrongDoc = fakeFetch(() => ({ body: [
    { space: "office", doc_key: "calc", payload: {}, version: 1 },
  ] }));
  await assert.rejects(
    wikiSpaceDocumentsRead(wrongDoc, config, { space: "office", doc_key: "notes" }),
    (e) => e.code === "wiki_upstream_unavailable");
  const storedSecret = fakeFetch(() => ({ body: [
    { space: "office", doc_key: "notes", payload: { note: "sk-abcdefghijklmnop1234" }, version: 1 },
  ] }));
  await assert.rejects(
    wikiSpaceDocumentsRead(storedSecret, config, { space: "office", doc_key: "notes" }),
    (e) => e.code === "secret_detected" && !e.message.includes("sk-"));
  // Write : version rendue != base+1 ou autre doc = non confirmé, pas « written ».
  for (const row of [
    { space: "office", doc_key: "notes", version: 7, updated_at: "t" },
    { space: "office", doc_key: "calc", version: 1, updated_at: "t" },
  ]) {
    const fetchImpl = fakeFetch(() => ({ body: [row] }));
    await assert.rejects(
      approvedWrite(fetchImpl, config, {
        space: "office", doc_key: "notes", payload: [], base_version: 0, approved: true,
      }),
      (e) => e.code === "wiki_upstream_unavailable" && e.retryable === false);
  }
  // Corps 200 non-JSON / non-tableau / énorme : upstream, jamais un faux succès.
  const malformed = fakeFetch(() => ({ status: 200, rawText: "<html>proxy</html>" }));
  await assert.rejects(wikiSpaceDocumentsList(malformed, config, {}),
    (e) => e.code === "wiki_upstream_unavailable");
  const huge = fakeFetch(() => ({ status: 200, rawText: "a".repeat(1048577) }));
  await assert.rejects(wikiSpaceDocumentsList(huge, config, {}),
    (e) => e.code === "wiki_upstream_unavailable");
});

test("réseau coupé: lecture retryable, mutation résultat inconnu non retryable", async () => {
  const down = async () => { throw new Error("socket hang up avec détail interne"); };
  await assert.rejects(wikiSpaceDocumentsList(down, config, {}),
    (e) => e.code === "wiki_upstream_unavailable" && e.retryable === true &&
      !e.message.includes("socket"));
  await assert.rejects(
    approvedWrite(down, config, {
      space: "office", doc_key: "notes", payload: [], base_version: 0, approved: true,
    }),
    (e) => e.code === "wiki_upstream_unavailable" && !e.message.includes("socket"));
});

test("limit strict, args non-objet, fetch json()-only toléré", async () => {
  const fetchImpl = noNetwork();
  for (const limit of [0, 101, 1.5, "50"]) {
    await assert.rejects(wikiSpaceDocumentsList(fetchImpl, config, { limit }),
      (e) => e.code === "validation");
  }
  await assert.rejects(wikiSpaceDocumentsList(fetchImpl, config, "office"),
    (e) => e.code === "validation");
  assert.equal(fetchImpl.calls.length, 0);
  const jsonOnly = async () => ({ ok: true, status: 200, json: async () => [] });
  assert.equal((await wikiSpaceDocumentsList(jsonOnly, config, {})).total, 0);
});
