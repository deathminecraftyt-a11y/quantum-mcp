// Store persistence guards: an ephemeral store in production must fail
// closed (never silently fall back to /tmp or memory, where revocation
// would hold per instance only), and revocation must survive a redeploy
// (a brand-new app instance on the same backend).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.js";
import {
  createStore, FileStore, MemoryStore, storeHealth, StoreError, updateStoreValue, UpstashStore,
} from "../src/store.js";

const UPSTASH = { UPSTASH_REDIS_REST_URL: "https://upstash.example", UPSTASH_REDIS_REST_TOKEN: "test-token" };

test("createStore: Upstash à moitié configuré = erreur, jamais de repli /tmp", () => {
  // Le cas réel Vercel preview: URL posée, token seulement en production.
  assert.throws(() => createStore({}, { VERCEL: "1", VERCEL_ENV: "preview", UPSTASH_REDIS_REST_URL: UPSTASH.UPSTASH_REDIS_REST_URL }), StoreError);
  assert.throws(() => createStore({}, { UPSTASH_REDIS_REST_TOKEN: "x" }), StoreError);
  assert.throws(() => createStore({}, { KV_REST_API_URL: "https://kv.example" }), StoreError);
  assert.throws(() => createStore({}, { KV_REST_API_TOKEN: "x" }), StoreError);
  // Valeur vide = absente: URL + token vide reste à moitié configuré.
  assert.throws(() => createStore({}, { UPSTASH_REDIS_REST_URL: UPSTASH.UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN: "  " }), StoreError);
  // Mode explicite = choix de l'opérateur, variables Upstash ignorées.
  assert.equal(createStore({}, { QUANTUM_MCP_STORE: "memory", UPSTASH_REDIS_REST_URL: UPSTASH.UPSTASH_REDIS_REST_URL }).kind, "memory");
});

test("createStore: Vercel production sans Upstash = refusé (fail-closed)", () => {
  const prod = { VERCEL: "1", VERCEL_ENV: "production", NODE_ENV: "production" };
  assert.throws(() => createStore({}, prod), /Store éphémère refusé/);
  assert.throws(() => createStore({}, { ...prod, QUANTUM_MCP_STORE: "memory" }), StoreError);
  assert.throws(() => createStore({}, { ...prod, QUANTUM_MCP_STORE: "file" }), StoreError);
  assert.throws(() => createStore({}, { ...prod, QUANTUM_MCP_STORE_FILE: "/data/store.json" }), StoreError);
  // Avec Upstash complet: backend persistant, c'est la config prod réelle.
  assert.equal(createStore({}, { ...prod, ...UPSTASH }).kind, "upstash");
  assert.equal(createStore({}, { ...prod, KV_REST_API_URL: "https://kv.example", KV_REST_API_TOKEN: "x" }).kind, "upstash");
  // Échappatoire explicite uniquement.
  assert.equal(createStore({}, { ...prod, QUANTUM_MCP_ALLOW_EPHEMERAL_STORE: "1" }).kind, "file");
  // Preview sans Upstash: /tmp toléré (tokens isolés par iss), mais visible.
  const preview = createStore({}, { VERCEL: "1", VERCEL_ENV: "preview" });
  assert.equal(preview.kind, "file");
  assert.equal(preview.path, "/tmp/quantum-mcp-store.json");
});

test("createStore: memory et /tmp refusés en NODE_ENV=production, Render sans disque persistant refusé", () => {
  assert.throws(() => createStore({}, { NODE_ENV: "production", QUANTUM_MCP_STORE: "memory" }), StoreError);
  assert.equal(createStore({}, { NODE_ENV: "production", QUANTUM_MCP_STORE: "memory", QUANTUM_MCP_ALLOW_EPHEMERAL_STORE: "1" }).kind, "memory");
  assert.throws(() => createStore({}, { NODE_ENV: "production", QUANTUM_MCP_STORE_FILE: "/tmp/store.json" }), StoreError);
  // Mono-hôte avec disque persistant: fichier légitime en production.
  assert.equal(createStore({}, { NODE_ENV: "production", QUANTUM_MCP_STORE_FILE: "/var/lib/quantum/store.json" }).kind, "file");
  // Render: disque par défaut effacé au redéploiement.
  assert.throws(() => createStore({}, { RENDER: "true", NODE_ENV: "production" }), StoreError);
  assert.equal(createStore({}, { RENDER: "true", NODE_ENV: "production", ...UPSTASH }).kind, "upstash");
  assert.equal(createStore({}, { RENDER: "true", NODE_ENV: "production", QUANTUM_MCP_STORE_FILE: "/data/store.json" }).kind, "file");
  // Dev local inchangé.
  assert.equal(createStore({}, { QUANTUM_MCP_STORE: "memory" }).kind, "memory");
  assert.equal(createStore({}, {}).kind, "file");
});

// --- Révocation vs redéploiement, au niveau app -----------------------------
const SECRET = "test-secret-0123456789-0123456789-abcd";
const BRIDGE_SECRET = "test-bridge-0123456789-0123456789-abcd";
const BASE = "https://quantum-mcp.example";
const HEADERS = { host: "quantum-mcp.example", "x-forwarded-proto": "https" };
const REDIRECT = "https://client.example/callback";
const b64url = (b) => Buffer.from(b).toString("base64url");
const decodePayload = (token) => JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString());

function makeApp(extra = {}) {
  return createApp({
    secret: SECRET, bridgeSecret: BRIDGE_SECRET, baseUrl: BASE,
    fetchImpl: async () => { throw new Error("unexpected fetch"); },
    skillsIndex: [], ...extra,
  });
}
const get = (app, path) => app.handle({ method: "GET", url: path, headers: HEADERS });
const postJson = (app, path, data, headers = {}) =>
  app.handle({ method: "POST", url: path, headers: { ...HEADERS, "content-type": "application/json", ...headers }, body: JSON.stringify(data) });
const postForm = (app, path, data) =>
  app.handle({ method: "POST", url: path, headers: { ...HEADERS, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(data).toString() });

async function fullFlow(app) {
  const reg = await postJson(app, "/register", { redirect_uris: [REDIRECT] });
  assert.equal(reg.status, 201, reg.body);
  const clientId = JSON.parse(reg.body).client_id;
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const authorize = await get(app, `/authorize?${new URLSearchParams({
    response_type: "code", client_id: clientId, redirect_uri: REDIRECT,
    code_challenge: challenge, code_challenge_method: "S256", scope: "quantum:hub:read",
  })}`);
  assert.equal(authorize.status, 302, authorize.body);
  const req = decodePayload(new URL(authorize.headers.location).searchParams.get("req"));
  const iat = Math.floor(Date.now() / 1000);
  const assertionBody = b64url(JSON.stringify({
    typ: "bridge_assertion", iss: "quantum-chat", aud: "quantum-mcp", sub: "user-2",
    decision: "allow", scope: "quantum:hub:read", client_id: clientId, redirect_uri: REDIRECT,
    state: req.state, code_challenge: challenge, code_challenge_method: "S256",
    resource: req.resource, callback: req.callback, req_jti: req.jti,
    iat, exp: iat + 120, jti: randomUUID(),
  }));
  const assertion = `${assertionBody}.${b64url(createHmac("sha256", BRIDGE_SECRET).update(assertionBody).digest())}`;
  const callback = await postForm(app, "/bridge/callback", { assertion });
  assert.equal(callback.status, 302, callback.body);
  const code = new URL(callback.headers.location).searchParams.get("code");
  const redeemed = await postForm(app, "/token", {
    grant_type: "authorization_code", code, client_id: clientId, redirect_uri: REDIRECT, code_verifier: verifier,
  });
  assert.equal(redeemed.status, 200, redeemed.body);
  return { clientId, tokens: JSON.parse(redeemed.body) };
}

test("révocation survit à un redéploiement (nouvelle instance, même backend)", async () => {
  const backend = new MemoryStore(); // joue le rôle d'Upstash: état hors processus
  const app1 = makeApp({ store: backend });
  const { clientId, tokens } = await fullFlow(app1);
  const ping = (app) => postJson(app, "/mcp", { jsonrpc: "2.0", id: 1, method: "ping" }, { authorization: `Bearer ${tokens.access_token}` });
  assert.equal((await ping(app1)).status, 200);
  // Redéploiement: nouvelle instance, même backend. Révocation là-bas…
  const app2 = makeApp({ store: backend });
  assert.equal((await postForm(app2, "/revoke", { token: tokens.refresh_token, client_id: clientId })).status, 200);
  // …puis encore un redéploiement: la révocation tient toujours.
  const app3 = makeApp({ store: backend });
  assert.equal((await ping(app3)).status, 401);
  const refreshed = await postForm(app3, "/token", { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: clientId });
  assert.equal(refreshed.status, 400);
});

test("health honnête: backend exposé, 503 si store refusé en production", async () => {
  const okApp = makeApp({ store: new MemoryStore() });
  const ok = await get(okApp, "/healthz");
  assert.equal(ok.status, 200);
  assert.equal(JSON.parse(ok.body).store, "memory");

  const brokenProd = makeApp({ env: { VERCEL: "1", VERCEL_ENV: "production", NODE_ENV: "production" } });
  const health = await get(brokenProd, "/healthz");
  assert.equal(health.status, 503);
  assert.deepEqual(
    (({ ok, store }) => ({ ok, store }))(JSON.parse(health.body)),
    { ok: false, store: null },
  );
  // Et les routes OAuth échouent fermées, pas de repli éphémère silencieux.
  assert.equal((await postJson(brokenProd, "/register", { redirect_uris: [REDIRECT] })).status, 500);
});

// --- Garde-fous étendus, preview, préfixes ----------------------------------
test("createStore: storeMemory et chemins tmp reconnus refusés en production", () => {
  assert.throws(() => createStore({ storeMemory: true }, { NODE_ENV: "production" }), StoreError);
  assert.equal(
    createStore({ storeMemory: true }, { NODE_ENV: "production", QUANTUM_MCP_ALLOW_EPHEMERAL_STORE: "1" }).kind,
    "memory",
  );
  for (const file of ["/var/tmp/store.json", "tmp/store.json", "./tmp/store.json"]) {
    assert.throws(() => createStore({}, { NODE_ENV: "production", QUANTUM_MCP_STORE_FILE: file }), StoreError, file);
  }
  assert.throws(
    () => createStore({}, { NODE_ENV: "production", TMPDIR: "/srv/scratch", QUANTUM_MCP_STORE_FILE: "/srv/scratch/store.json" }),
    StoreError,
  );
  // Store mémoire injecté: refusé sur Vercel production, toléré en embedding
  // NODE_ENV=production hors Vercel (choix de code explicite, compat tests).
  assert.throws(() => createStore({ store: new MemoryStore() }, { VERCEL_ENV: "production" }), StoreError);
  assert.equal(createStore({ store: new MemoryStore() }, { NODE_ENV: "production" }).kind, "memory");
});

test("createStore: symlink vers /tmp refusé en production", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qmcp-store-test-"));
  try {
    await symlink(tmpdir(), join(dir, "link"));
    assert.throws(
      () => createStore({}, { NODE_ENV: "production", QUANTUM_MCP_STORE_FILE: join(dir, "link", "store.json") }),
      StoreError,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("preview Vercel: NODE_ENV=production ne refuse plus l'éphémère documenté, mais Upstash à moitié configuré refuse toujours", () => {
  // État réel 2026-12-20: URL preview posée, token production seulement.
  // Le code seul ne répare pas la preview: il faut poser le token (base ou
  // préfixe séparés) ou retirer l'URL de la cible preview.
  assert.throws(
    () => createStore({}, { VERCEL: "1", VERCEL_ENV: "preview", NODE_ENV: "production", UPSTASH_REDIS_REST_URL: UPSTASH.UPSTASH_REDIS_REST_URL }),
    /à moitié configuré/,
  );
  const preview = createStore({}, { VERCEL: "1", VERCEL_ENV: "preview", NODE_ENV: "production" });
  assert.equal(preview.kind, "file");
  assert.equal(preview.path, "/tmp/quantum-mcp-store.json");
  assert.equal(preview.durability, "ephemeral");
  assert.equal(
    createStore({}, { VERCEL_ENV: "preview", NODE_ENV: "production", QUANTUM_MCP_STORE: "memory" }).kind,
    "memory",
  );
});

// Faux Upstash REST: transcrit la sémantique des commandes utilisées,
// y compris le CAS Lua (égalité profonde). Ne prouve pas l'exécution Lua
// par un vrai Redis, seulement le chemin client et le contrat.
function fakeUpstash({ fail = false, weird = null } = {}) {
  const data = new Map();
  const seen = { keys: [], commands: [] };
  const fetchImpl = async (url, init) => {
    if (fail) throw new Error("network down, token=secret-token-xyz");
    const args = JSON.parse(init.body);
    const [cmd, ...rest] = args;
    seen.commands.push(cmd);
    const reply = (result) => ({ ok: true, status: 200, json: async () => ({ result }) });
    if (weird && cmd === weird.cmd) return reply(weird.result);
    switch (cmd) {
      case "PING": return reply("PONG");
      case "GET": seen.keys.push(rest[0]); return reply(data.get(rest[0]) ?? null);
      case "SET": {
        seen.keys.push(rest[0]);
        if (rest.includes("NX") && data.has(rest[0])) return reply(null);
        data.set(rest[0], rest[1]);
        return reply("OK");
      }
      case "DEL": seen.keys.push(rest[0]); return reply(data.delete(rest[0]) ? 1 : 0);
      case "GETDEL": {
        seen.keys.push(rest[0]);
        const value = data.get(rest[0]) ?? null;
        data.delete(rest[0]);
        return reply(value);
      }
      case "EVAL": {
        const [script, , key, ...argv] = rest;
        seen.keys.push(key);
        if (script.includes("deepEqual")) {
          const [expected, value] = argv;
          const raw = data.get(key) ?? null;
          if (expected === "" ? raw !== null : raw === null) return reply(0);
          if (expected !== "") {
            let current;
            try { current = JSON.parse(raw); } catch { return reply(-1); }
            if (JSON.stringify(current) !== JSON.stringify(JSON.parse(expected))) return reply(0);
          }
          if (value === "") data.delete(key); else data.set(key, value);
          return reply(1);
        }
        if (script.includes("INCRBY")) {
          const n = Number(data.get(key) ?? 0) + Number(argv[1]);
          data.set(key, String(n));
          return reply(n);
        }
        throw new Error("script Lua inconnu du faux Upstash");
      }
      default: throw new Error(`commande inconnue: ${cmd}`);
    }
  };
  return { fetchImpl, seen, data };
}

test("préfixe Upstash: production inchangé qmcp:, preview isolé qmcp-preview:, explicite prioritaire", async () => {
  const prod = fakeUpstash();
  const prodStore = createStore(
    { storeFetchImpl: prod.fetchImpl },
    { VERCEL_ENV: "production", NODE_ENV: "production", ...UPSTASH },
  );
  await prodStore.set("k", { v: 1 }, 60);
  assert.deepEqual(prod.seen.keys, ["qmcp:k"]);

  const preview = fakeUpstash();
  const previewStore = createStore(
    { storeFetchImpl: preview.fetchImpl },
    { VERCEL_ENV: "preview", NODE_ENV: "production", ...UPSTASH },
  );
  await previewStore.set("k", { v: 1 }, 60);
  assert.deepEqual(preview.seen.keys, ["qmcp-preview:k"]);

  const explicit = fakeUpstash();
  const explicitStore = createStore(
    { storeFetchImpl: explicit.fetchImpl },
    { VERCEL_ENV: "preview", ...UPSTASH, QUANTUM_MCP_STORE_PREFIX: "custom:" },
  );
  await explicitStore.set("k", { v: 1 }, 60);
  assert.deepEqual(explicit.seen.keys, ["custom:k"]);
});

// --- Clone, CAS, update atomique --------------------------------------------
test("MemoryStore: valeurs clonées, mutation externe sans effet sur le store", async () => {
  const store = new MemoryStore();
  const original = { revoked: false, nested: { n: 1 } };
  await store.set("k", original, 60);
  original.revoked = true;
  const read = await store.get("k");
  assert.equal(read.revoked, false);
  read.nested.n = 99;
  assert.equal((await store.get("k")).nested.n, 1);
  await assert.rejects(() => store.set("bad", undefined, 60), StoreError);
  await assert.rejects(() => store.set("bad", { self: null }, 60).then(() => {
    const circular = {};
    circular.self = circular;
    return store.set("bad", circular, 60);
  }), StoreError);
});

test("cas mémoire: création, remplacement TTL conservé, suppression, mismatch", async () => {
  let nowMs = 1_000_000;
  const store = new MemoryStore(() => nowMs);
  await assert.rejects(() => store.cas("k", null, { n: 1 }), StoreError); // TTL requis à la création
  assert.equal(await store.cas("k", null, { n: 1 }, 100), true);
  assert.equal(await store.cas("k", null, { n: 2 }, 100), false); // déjà présent
  assert.equal(await store.cas("k", { n: 9 }, { n: 2 }), false); // mismatch
  nowMs += 90_000;
  assert.equal(await store.cas("k", { n: 1 }, { n: 2 }), true); // TTL d'origine conservé
  nowMs += 11_000;
  assert.equal(await store.get("k"), null); // expiré à l'échéance initiale
  assert.equal(await store.cas("k", null, { n: 3 }, 100), true);
  assert.equal(await store.cas("k", { n: 3 }, null), true);
  assert.equal(await store.get("k"), null);
});

test("updateStoreValue: concurrence mémoire sans perte, abort, fail-closed", async () => {
  const store = new MemoryStore();
  await Promise.all(Array.from({ length: 10 }, () =>
    updateStoreValue(store, "counter", (cur) => ({ value: { n: (cur?.n ?? 0) + 1 }, ttlSec: 60 }), { retries: 20 })));
  assert.equal((await store.get("counter")).n, 10);

  const aborted = await updateStoreValue(store, "counter", () => undefined);
  assert.equal(aborted.updated, false);
  assert.equal((await store.get("counter")).n, 10);

  // Un store sans cas ne dégrade jamais en get+set non atomique.
  await assert.rejects(
    () => updateStoreValue({ get: async () => null, set: async () => {} }, "k", () => ({ value: 1, ttlSec: 1 })),
    StoreError,
  );
  // Conflit persistant: abandon explicite, pas d'écriture forcée.
  const alwaysConflict = { get: async () => ({ n: 0 }), cas: async () => false };
  await assert.rejects(
    () => updateStoreValue(alwaysConflict, "k", () => ({ value: { n: 1 } }), { retries: 3 }),
    /conflit persistant/,
  );
});

test("FileStore: cas et update concurrents entre instances, fichier 0600, entrée corrompue refusée", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qmcp-store-test-"));
  const path = join(dir, "store.json");
  try {
    const a = new FileStore(path);
    const b = new FileStore(path); // autre instance, même fichier (redéploiement)
    assert.equal(await a.cas("device", null, { revoked: false, seen: 0 }, 3600), true);
    // Révocation via CAS depuis b pendant que a incrémente: aucune résurrection.
    await Promise.all([
      updateStoreValue(b, "device", (cur) => ({ value: { ...cur, revoked: true } }), { retries: 20 }),
      ...Array.from({ length: 6 }, () =>
        updateStoreValue(a, "device", (cur) => ({ value: { ...cur, seen: cur.seen + 1 } }), { retries: 20 })),
    ]);
    const final = await a.get("device");
    assert.equal(final.revoked, true);
    assert.equal(final.seen, 6);
    assert.equal((await stat(path)).mode & 0o777, 0o600);

    // Entrée malformée = corruption, jamais un reset silencieux.
    await writeFile(path, JSON.stringify({ version: 1, entries: { fam: { value: { revoked: true }, exp: "jamais" } } }));
    await assert.rejects(() => a.get("fam"), StoreError);
    const health = await storeHealth(a, { cacheMs: 0 });
    assert.equal(health.ok, false);
    assert.equal(health.error, "store_unavailable");
    assert.ok(!JSON.stringify(health).includes(path));
    assert.ok((await readFile(path, "utf8")).includes("revoked")); // intact
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// --- Upstash: cas, health profond sans fuite, réponses validées -------------
test("UpstashStore: cas, health PING, erreurs génériques sans fuite", async () => {
  const fake = fakeUpstash();
  const store = new UpstashStore({ url: "https://upstash.example", token: "secret-token-xyz", fetchImpl: fake.fetchImpl });
  assert.equal(store.durability, "shared");
  assert.equal(await store.cas("k", null, { n: 1 }, 60), true);
  assert.equal(await store.cas("k", { n: 9 }, { n: 2 }), false);
  assert.equal(await store.cas("k", { n: 1 }, { n: 2 }), true);
  assert.deepEqual(await store.get("k"), { n: 2 });
  assert.equal(await store.cas("k", { n: 2 }, null), true);
  assert.equal(await store.get("k"), null);

  const health = await storeHealth(store, { cacheMs: 0 });
  assert.equal(health.ok, true);
  assert.equal(health.kind, "upstash");
  assert.equal(health.durability, "shared");
  assert.ok(!JSON.stringify(health).includes("secret-token-xyz"));
  assert.ok(!JSON.stringify(health).includes("upstash.example"));

  const down = new UpstashStore({
    url: "https://upstash.example", token: "secret-token-xyz",
    fetchImpl: fakeUpstash({ fail: true }).fetchImpl,
  });
  const downHealth = await storeHealth(down, { cacheMs: 0 });
  assert.deepEqual(
    (({ ok, error }) => ({ ok, error }))(downHealth),
    { ok: false, error: "store_unavailable" },
  );
  assert.ok(!JSON.stringify(downHealth).includes("secret-token-xyz"));

  assert.throws(() => new UpstashStore({ url: "https://user:pass@upstash.example", token: "x" }), StoreError);
  assert.throws(() => new UpstashStore({ url: "http://upstash.example", token: "x" }), StoreError);
  assert.throws(() => new UpstashStore({ url: "https://upstash.example", token: "  " }), StoreError);
});

test("UpstashStore: réponses illisibles = StoreError, jamais un faux succès", async () => {
  const weirdSet = new UpstashStore({
    url: "https://upstash.example", token: "x",
    fetchImpl: fakeUpstash({ weird: { cmd: "SET", result: "MAYBE" } }).fetchImpl,
  });
  await assert.rejects(() => weirdSet.setIfAbsent("k", { v: 1 }, 60), StoreError);
  const weirdIncr = new UpstashStore({
    url: "https://upstash.example", token: "x",
    fetchImpl: fakeUpstash({ weird: { cmd: "EVAL", result: "abc" } }).fetchImpl,
  });
  await assert.rejects(() => weirdIncr.incr("k", 60), StoreError);
  const corruptCas = new UpstashStore({
    url: "https://upstash.example", token: "x",
    fetchImpl: fakeUpstash({ weird: { cmd: "EVAL", result: -1 } }).fetchImpl,
  });
  await assert.rejects(() => corruptCas.cas("k", { n: 1 }, { n: 2 }), StoreError);
});

test("storeHealth: cache + singleflight, store sans health jamais ok", async () => {
  const fake = fakeUpstash();
  const store = new UpstashStore({ url: "https://upstash.example", token: "x", fetchImpl: fake.fetchImpl });
  const [first, second] = await Promise.all([storeHealth(store), storeHealth(store)]);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  const third = await storeHealth(store);
  assert.equal(third.cached, true);
  assert.equal(fake.seen.commands.filter((c) => c === "PING").length, 1);

  const unknown = await storeHealth({ kind: "custom" }, { cacheMs: 0 });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error, "store_unavailable");
  assert.equal(new FileStore("/tmp/x.json").durability, "ephemeral");
  assert.equal(new FileStore("/var/lib/quantum/store.json").durability, "file");
  assert.equal(new MemoryStore().durability, "ephemeral");
});
