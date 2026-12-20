// Tests du module isolé de liaison Wiki (src/wiki-link.js).
// Faux store "upstash" en mémoire implémentant le contrat CAS + verrou,
// faux Supabase : aucun réseau, aucun secret réel (clés/tokens générés ici).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import {
  WikiLinkError, createWikiLinkService, decryptWikiRefreshToken,
  encryptWikiRefreshToken, inspectWikiLinkConfig, renderWikiLinkPage,
  wikiLinkConfigFromEnv, wikiLinkKillSwitch, wikiLinkPageHeaders,
} from "../src/wiki-link.js";

const ACCOUNT = "11111111-2222-4333-8444-555555555555";
const OTHER = "99999999-8888-4777-8666-555555555555";
const EMAIL = "quantum-mcp-ia@example.test";
const PASSWORD = "mot-de-passe-dedie-de-test-tres-long";
const KEY = randomBytes(32).toString("base64url");

function fakeStore() {
  const map = new Map();
  const locks = new Map();
  return {
    kind: "upstash", map,
    async get(k) { return map.has(k) ? structuredClone(map.get(k)) : null; },
    async set(k, v) { map.set(k, structuredClone(v)); },
    async setIfAbsent(k, v) {
      if (map.has(k)) return false;
      map.set(k, structuredClone(v)); return true;
    },
    async delete(k) { map.delete(k); },
    async consume(k) {
      if (!map.has(k)) return null;
      const v = map.get(k); map.delete(k); return structuredClone(v);
    },
    async casGeneration(k, expected, value) {
      const current = map.get(k);
      if (!current) return { status: "missing" };
      if (current.generation !== expected) {
        return { status: "conflict", generation: current.generation };
      }
      assert.equal(value.generation, expected + 1);
      map.set(k, structuredClone(value));
      return { status: "ok", generation: value.generation };
    },
    async acquireLock(k) {
      if (locks.has(k)) return null;
      const id = randomBytes(8).toString("hex");
      locks.set(k, id); return id;
    },
    async releaseLock(k, id) {
      if (locks.get(k) !== id) return false;
      locks.delete(k); return true;
    },
  };
}

// Faux Supabase Auth : password grant, rotation refresh à usage unique,
// logout local/global. Journalise les appels SANS les corps secrets dans
// les assertions publiques (les tokens de test sont vérifiés en interne).
function fakeSupabase({ accountId = ACCOUNT, role = null } = {}) {
  const calls = [];
  let seq = 0;
  const liveRefresh = new Set();
  const issue = () => {
    seq += 1;
    const refresh = `refresh-token-test-${seq}`;
    liveRefresh.add(refresh);
    return {
      access_token: `access-token-test-${seq}`, refresh_token: refresh,
      expires_in: 3600,
      user: { id: accountId, email: EMAIL, app_metadata: role ? { role } : {} },
    };
  };
  const fetchImpl = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : {};
    calls.push({ url: String(url), body, headers: init.headers });
    const reply = (status, data) => ({ ok: status < 300, status, json: async () => data });
    if (String(url).includes("grant_type=password")) {
      if (body.email !== EMAIL || body.password !== PASSWORD) {
        return reply(400, { error: "invalid_grant" });
      }
      return reply(200, issue());
    }
    if (String(url).includes("grant_type=refresh_token")) {
      if (!liveRefresh.has(body.refresh_token)) {
        return reply(400, { code: "refresh_token_not_found" });
      }
      liveRefresh.delete(body.refresh_token); // rotation à usage unique
      return reply(200, issue());
    }
    if (String(url).includes("/auth/v1/logout")) {
      liveRefresh.clear();
      return reply(204, null);
    }
    return reply(404, {});
  };
  return { fetchImpl, calls, liveRefresh };
}

function makeService(overrides = {}) {
  const store = overrides.store ?? fakeStore();
  const supa = overrides.supa ?? fakeSupabase(overrides.supaOptions);
  const audit = [];
  const service = createWikiLinkService({
    store,
    fetchImpl: supa.fetchImpl,
    audit: (e) => audit.push(e),
    sleep: async () => {},
    lockWaitMs: 200,
    config: {
      supabaseUrl: "https://wiki-test.supabase.co",
      publishableKey: "sb_publishable_test",
      encryptionKey: KEY, keyId: "v1", previousKeys: {},
      dedicatedAccountId: ACCOUNT, dedicatedEmail: EMAIL, disabled: "",
      ...(overrides.config ?? {}),
    },
    forbiddenSecrets: overrides.forbiddenSecrets ?? ["secret-mcp-de-test-32-caracteres-minimum"],
    ...(overrides.serviceOptions ?? {}),
  });
  return { service, store, supa, audit };
}

async function link(service, subject = "operateur-1") {
  const challenge = await service.createChallenge({ subject, purpose: "link" });
  return service.linkWithPassword({
    subject, csrfToken: challenge.csrfToken, signedState: challenge.signedState,
    email: EMAIL, password: PASSWORD,
  });
}
const rejectsCode = (promise, code) =>
  assert.rejects(promise, (e) => e instanceof WikiLinkError && e.code === code);

test("fail-closed: sans Upstash, sans clé dédiée ou sans compte Wiki-AI autorisé, aucun service", () => {
  const base = {
    supabaseUrl: "https://wiki-test.supabase.co", publishableKey: "sb_publishable_test",
    encryptionKey: KEY, keyId: "v1", dedicatedAccountId: ACCOUNT, dedicatedEmail: EMAIL,
  };
  for (const [label, options] of [
    ["pas de store", { config: base }],
    ["store fichier", { store: { kind: "file" }, config: base }],
    ["store mémoire", { store: { kind: "memory" }, config: base }],
    ["store sans CAS", { store: { ...fakeStore(), casGeneration: undefined }, config: base }],
    ["pas de clé", { store: fakeStore(), config: { ...base, encryptionKey: "" } }],
    ["clé courte", { store: fakeStore(), config: { ...base, encryptionKey: randomBytes(16).toString("base64url") } }],
    ["ni compte ni e-mail dédié", { store: fakeStore(), config: { ...base, dedicatedAccountId: "", dedicatedEmail: "" } }],
    ["compte non UUID", { store: fakeStore(), config: { ...base, dedicatedAccountId: "nlox" } }],
    ["clé secret Supabase", { store: fakeStore(), config: { ...base, publishableKey: "sb_secret_test" } }],
    ["URL http", { store: fakeStore(), config: { ...base, supabaseUrl: "http://wiki-test.supabase.co" } }],
  ]) {
    assert.throws(
      () => createWikiLinkService({ fetchImpl: async () => {}, ...options }),
      (e) => e.code === "wiki_link_not_configured", label);
  }
  // Clé dédiée = secret MCP réutilisé : refusé.
  assert.throws(() => createWikiLinkService({
    store: fakeStore(), fetchImpl: async () => {},
    config: base, forbiddenSecrets: [KEY],
  }), (e) => e.code === "wiki_link_not_configured");
  // Inspection : noms seulement, legacy env-token signalé mais jamais utilisé.
  const inspection = inspectWikiLinkConfig({
    store: fakeStore(),
    config: wikiLinkConfigFromEnv({ QUANTUM_WIKI_REFRESH_TOKEN: "legacy-a-ne-pas-lire" }),
  });
  assert.equal(inspection.configured, false);
  assert.equal(inspection.legacyEnvTokenPresent, true);
  assert.ok(!JSON.stringify(inspection.missing).includes("legacy-a-ne-pas-lire"));
});

test("kill-switch env: valeurs reconnues, inconnue = fermé", () => {
  assert.equal(wikiLinkKillSwitch("1").disabled, true);
  assert.equal(wikiLinkKillSwitch("oui").disabled, true);
  assert.equal(wikiLinkKillSwitch("0").disabled, false);
  assert.equal(wikiLinkKillSwitch("").disabled, false);
  assert.equal(wikiLinkKillSwitch("peut-etre").disabled, true);
});

test("page /wiki/link: sans JS, CSP à empreinte, mot de passe jamais réaffiché, échappement", () => {
  const html = renderWikiLinkPage({
    status: { linked: false, disabled: false },
    challenge: { csrfToken: '"><script>alert(1)</script>', signedState: "etat-signe" },
  });
  assert.ok(!html.includes("<script"));
  assert.ok(html.includes('type="password"'));
  assert.ok(html.includes('method="post" action="/wiki/link"'));
  assert.ok(html.includes("configuré côté serveur"));
  assert.ok(!html.includes('"><script>'));
  const headers = wikiLinkPageHeaders();
  assert.equal(headers["cache-control"], "no-store");
  const style = html.match(/<style>([\s\S]*?)<\/style>/)[1];
  const hash = createHash("sha256").update(style).digest("base64");
  assert.ok(headers["content-security-policy"].includes(`style-src 'sha256-${hash}'`));
  assert.ok(headers["content-security-policy"].includes("default-src 'none'"));
});

test("chiffrement: aller-retour, altération, mauvaise clé, rollback AAD refusés", () => {
  const record = {
    accountId: ACCOUNT, generation: 3,
    ...encryptWikiRefreshToken({
      key: KEY, keyId: "v1", accountId: ACCOUNT, generation: 3,
      plaintext: "refresh-token-test-secret",
    }),
  };
  assert.equal(decryptWikiRefreshToken({ keys: { v1: KEY }, record }), "refresh-token-test-secret");
  assert.ok(!JSON.stringify(record).includes("refresh-token-test-secret"));
  assert.throws(() => decryptWikiRefreshToken({ keys: { v1: KEY }, record: { ...record, generation: 4 } }),
    (e) => e.code === "wiki_link_decrypt_failed"); // rollback/rejeu génération
  assert.throws(() => decryptWikiRefreshToken({ keys: { v1: KEY }, record: { ...record, accountId: OTHER } }),
    (e) => e.code === "wiki_link_decrypt_failed");
  assert.throws(() => decryptWikiRefreshToken({
    keys: { v1: randomBytes(32).toString("base64url") }, record,
  }), (e) => e.code === "wiki_link_decrypt_failed");
  const tampered = { ...record, ciphertext: Buffer.from("autre-chiffre").toString("base64url") };
  assert.throws(() => decryptWikiRefreshToken({ keys: { v1: KEY }, record: tampered }),
    (e) => e.code === "wiki_link_decrypt_failed");
});

test("liaison: mot de passe échangé une fois, jamais stocké/loggé; rotation persistée CAS", async () => {
  const { service, store, supa, audit } = makeService();
  const result = await link(service);
  assert.deepEqual(result, { status: "linked", generation: 1, account_id: ACCOUNT });
  const stored = JSON.stringify([...store.map.values()]);
  assert.ok(!stored.includes(PASSWORD));
  assert.ok(!stored.includes("refresh-token-test-1"));
  assert.ok(!JSON.stringify(audit).includes(PASSWORD));
  assert.ok(!JSON.stringify(await service.status()).includes("token-test"));
  // Cache mémoire : aucun nouvel échange tant que l'access est frais.
  const auth1 = await service.resolveAccessToken();
  assert.equal(auth1.authorId, ACCOUNT);
  assert.equal(supa.calls.filter((c) => c.url.includes("refresh_token")).length, 0);
  // Nouvelle instance (redémarrage) : déchiffre, échange, persiste gen 2.
  const second = makeService({ store, supa });
  const auth2 = await second.service.resolveAccessToken();
  assert.equal(auth2.generation, 2);
  const record = [...store.map.values()].find((v) => v?.status === "linked");
  assert.equal(record.generation, 2);
  assert.ok(!JSON.stringify(record).includes("refresh-token-test-2"));
  // Troisième instance : présente le refresh rotaté (jamais l'ancien).
  const third = makeService({ store, supa });
  await third.service.resolveAccessToken();
  const presented = supa.calls
    .filter((c) => c.url.includes("grant_type=refresh_token"))
    .map((c) => c.body.refresh_token);
  assert.deepEqual(presented, ["refresh-token-test-1", "refresh-token-test-2"]);
});

test("défis: rejeu, CSRF faux, autre sujet, mauvais purpose, expiration refusés", async () => {
  const { service } = makeService();
  const challenge = await service.createChallenge({ subject: "op-1", purpose: "link" });
  await rejectsCode(service.linkWithPassword({
    subject: "op-1", csrfToken: "faux", signedState: challenge.signedState,
    email: EMAIL, password: PASSWORD,
  }), "wiki_link_challenge_invalid");
  await rejectsCode(service.linkWithPassword({
    subject: "op-2", csrfToken: challenge.csrfToken, signedState: challenge.signedState,
    email: EMAIL, password: PASSWORD,
  }), "wiki_link_challenge_invalid");
  await rejectsCode(service.unlink({
    subject: "op-1", csrfToken: challenge.csrfToken, signedState: challenge.signedState,
    confirm: true,
  }), "wiki_link_challenge_invalid");
  // Le défi légitime survit aux tentatives ci-dessus, puis est à usage unique.
  await service.linkWithPassword({
    subject: "op-1", csrfToken: challenge.csrfToken, signedState: challenge.signedState,
    email: EMAIL, password: PASSWORD,
  });
  await rejectsCode(service.linkWithPassword({
    subject: "op-1", csrfToken: challenge.csrfToken, signedState: challenge.signedState,
    email: EMAIL, password: PASSWORD,
  }), "wiki_link_challenge_invalid");
  // Expiration.
  let clock = Date.now();
  const timed = makeService({ serviceOptions: { now: () => clock } });
  const old = await timed.service.createChallenge({ subject: "op-1", purpose: "link" });
  clock += 601_000;
  await rejectsCode(timed.service.linkWithPassword({
    subject: "op-1", csrfToken: old.csrfToken, signedState: old.signedState,
    email: EMAIL, password: PASSWORD,
  }), "wiki_link_challenge_invalid");
});

test("compte non dédié ou privilégié: refus, rien stocké, session tuée", async () => {
  for (const supaOptions of [{ accountId: OTHER }, { role: "admin" }]) {
    const { service, store, supa } = makeService({ supaOptions });
    await assert.rejects(link(service), (e) => e instanceof WikiLinkError);
    assert.equal((await service.status()).linked, false);
    assert.ok(!JSON.stringify([...store.map.values()]).includes("ciphertext"));
    assert.ok(supa.calls.some((c) => c.url.includes("/auth/v1/logout")));
  }
  // Mauvais e-mail : refus avant tout appel réseau.
  const { service, supa } = makeService();
  const challenge = await service.createChallenge({ subject: "op", purpose: "link" });
  await rejectsCode(service.linkWithPassword({
    subject: "op", csrfToken: challenge.csrfToken, signedState: challenge.signedState,
    email: "personnel@example.test", password: PASSWORD,
  }), "wiki_link_account_mismatch");
  assert.equal(supa.calls.length, 0);
  // Mauvais mot de passe : erreur générique, rien stocké.
  const bad = makeService();
  const ch2 = await bad.service.createChallenge({ subject: "op", purpose: "link" });
  await rejectsCode(bad.service.linkWithPassword({
    subject: "op", csrfToken: ch2.csrfToken, signedState: ch2.signedState,
    email: EMAIL, password: "mauvais-mot-de-passe",
  }), "wiki_link_credentials_refused");
  assert.equal((await bad.service.status()).linked, false);
});

test("déjà lié: refus sans écraser, nouvelle session tuée", async () => {
  const { service, supa } = makeService();
  await link(service);
  await rejectsCode(link(service), "wiki_link_already_linked");
  assert.equal((await service.status()).generation, 1);
  assert.ok(supa.calls.some((c) => c.url.includes("/auth/v1/logout")));
});

test("concurrence: deux instances ne présentent jamais le même refresh", async () => {
  const { service, store, supa } = makeService();
  await link(service);
  const a = makeService({ store, supa }).service;
  const b = makeService({ store, supa }).service;
  const [authA, authB] = await Promise.all([a.resolveAccessToken(), b.resolveAccessToken()]);
  assert.ok(authA.accessToken && authB.accessToken);
  const presented = supa.calls
    .filter((c) => c.url.includes("grant_type=refresh_token"))
    .map((c) => c.body.refresh_token);
  assert.equal(new Set(presented).size, presented.length); // aucun rejeu
  assert.equal((await service.status()).linked, true);
});

test("conflit CAS pendant la rotation: access token non rendu, fail-closed", async () => {
  const store = fakeStore();
  const { service, supa } = makeService({ store });
  await link(service);
  const realCas = store.casGeneration.bind(store);
  let armed = true;
  store.casGeneration = async (...args) => {
    if (armed) { armed = false; return { status: "conflict", generation: 99 }; }
    return realCas(...args);
  };
  const fresh = makeService({ store, supa }).service;
  await rejectsCode(fresh.resolveAccessToken(), "wiki_link_conflict");
});

test("révocation: logout, tombstone sans chiffré, resolve fermé, reliaison génération suivante", async () => {
  const { service, store, supa } = makeService();
  await link(service);
  const challenge = await service.createChallenge({ subject: "op", purpose: "unlink" });
  const result = await service.unlink({
    subject: "op", csrfToken: challenge.csrfToken, signedState: challenge.signedState,
    confirm: true, verify: true,
  });
  assert.equal(result.status, "unlinked");
  assert.equal(result.server_revoked, true);
  assert.equal(result.secret_deleted, true);
  assert.equal(result.verified_refresh_dead, true);
  const record = [...store.map.values()].find((v) => v?.status === "revoked");
  assert.equal(record.ciphertext, null);
  assert.equal(record.generation, 2);
  await rejectsCode(service.resolveAccessToken(), "wiki_not_linked");
  // Idempotent : délier à nouveau ne casse rien.
  const again = await service.createChallenge({ subject: "op", purpose: "unlink" });
  assert.equal((await service.unlink({
    subject: "op", csrfToken: again.csrfToken, signedState: again.signedState, confirm: true,
  })).status, "not_linked");
  // Reliaison : génération monotone (tombstone CAS), jamais retour à 1.
  assert.equal((await link(service)).generation, 3);
  assert.ok(supa.calls.some((c) => c.url.includes("logout?scope=local")));
});

test("révocation avec logout en échec: secret supprimé, pas de faux succès, escalade", async () => {
  const store = fakeStore();
  const supa = fakeSupabase();
  const { service } = makeService({ store, supa });
  await link(service);
  const failing = createWikiLinkService({
    store, sleep: async () => {},
    fetchImpl: async (url, init) => {
      if (String(url).includes("/auth/v1/logout")) {
        return { ok: false, status: 500, json: async () => ({}) };
      }
      return supa.fetchImpl(url, init);
    },
    config: {
      supabaseUrl: "https://wiki-test.supabase.co", publishableKey: "sb_publishable_test",
      encryptionKey: KEY, keyId: "v1", dedicatedAccountId: ACCOUNT,
      dedicatedEmail: EMAIL, disabled: "",
    },
  });
  const challenge = await failing.createChallenge({ subject: "op", purpose: "unlink" });
  const result = await failing.unlink({
    subject: "op", csrfToken: challenge.csrfToken, signedState: challenge.signedState,
    confirm: true, scope: "global",
  });
  assert.equal(result.status, "unlinked_local_only");
  assert.equal(result.server_revoked, false);
  assert.equal(result.secret_deleted, true);
  assert.match(result.escalate, /kill-switch/);
  await rejectsCode(failing.resolveAccessToken(), "wiki_not_linked");
});

test("kill-switch store et env: bloque avant tout appel réseau", async () => {
  const { service, supa } = makeService();
  await link(service);
  await service.setDisabled(true, { subject: "op" });
  const callsBefore = supa.calls.length;
  await rejectsCode(service.resolveAccessToken(), "wiki_link_disabled");
  await rejectsCode(service.createChallenge({ subject: "op", purpose: "link" }),
    "wiki_link_disabled");
  // …mais délier reste possible sous kill-switch (urgence N1 -> N2).
  const unlinkChallenge = await service.createChallenge({ subject: "op", purpose: "unlink" });
  assert.ok(unlinkChallenge.csrfToken);
  assert.equal(supa.calls.length, callsBefore);
  await service.setDisabled(false, { subject: "op" });
  assert.ok((await service.resolveAccessToken()).accessToken);
  const envOff = makeService({ config: { disabled: "1" } });
  await rejectsCode(envOff.service.resolveAccessToken(), "wiki_link_disabled");
  assert.equal(envOff.supa.calls.length, 0);
});

test("session morte côté Supabase (mot de passe changé): wiki_link_revoked non retryable", async () => {
  const { service, store, supa } = makeService();
  await link(service);
  supa.liveRefresh.clear(); // N3 : autres sessions supprimées
  const fresh = makeService({ store, supa }).service;
  await assert.rejects(fresh.resolveAccessToken(),
    (e) => e.code === "wiki_link_revoked" && e.retryable === false);
});

test("store en panne: fail-closed, aucune écriture", async () => {
  const store = fakeStore();
  const { service } = makeService({ store });
  await link(service);
  store.get = async () => { throw new Error("upstash down"); };
  await rejectsCode(service.status(), "wiki_link_store_unavailable");
  await rejectsCode(service.resolveAccessToken(), "wiki_link_store_unavailable");
});

test("rotation de clé: ancien chiffré lisible via previousKeys, nouveau sous la clé active", async () => {
  const store = fakeStore();
  const supa = fakeSupabase();
  const { service } = makeService({ store, supa });
  await link(service);
  const newKey = randomBytes(32).toString("base64url");
  const rotated = makeService({
    store, supa,
    config: { encryptionKey: newKey, keyId: "v2", previousKeys: { v1: KEY } },
  }).service;
  assert.equal((await rotated.resolveAccessToken()).generation, 2);
  const record = [...store.map.values()].find((v) => v?.status === "linked");
  assert.equal(record.keyId, "v2");
});

test("handleHttp: GET page, POST même origine lié, origine étrangère et rejeu refusés", async () => {
  const { service, store } = makeService();
  const get = await service.handleHttp({
    method: "GET", path: "/wiki/link", subject: "op",
    baseUrl: "https://mcp.example.test",
  });
  assert.equal(get.status, 200);
  assert.equal(get.headers["cache-control"], "no-store");
  const csrf = get.body.match(/name="csrf_token" value="([^"]+)"/)[1];
  const state = get.body.match(/name="signed_state" value="([^"]+)"/)[1];
  const form = { csrf_token: csrf, signed_state: state, email: EMAIL, password: PASSWORD };
  const foreign = await service.handleHttp({
    method: "POST", path: "/wiki/link", subject: "op", form,
    origin: "https://evil.example.test", baseUrl: "https://mcp.example.test",
  });
  assert.equal(foreign.status, 403);
  assert.equal((await service.status()).linked, false);
  const post = await service.handleHttp({
    method: "POST", path: "/wiki/link", subject: "op", form,
    origin: "https://mcp.example.test", baseUrl: "https://mcp.example.test",
  });
  assert.equal(post.status, 200);
  assert.ok(post.body.includes("Compte Wiki-AI lié"));
  assert.ok(!post.body.includes(PASSWORD));
  const replay = await service.handleHttp({
    method: "POST", path: "/wiki/link", subject: "op", form,
    origin: "https://mcp.example.test", baseUrl: "https://mcp.example.test",
  });
  assert.equal(replay.status, 400);
  assert.ok(!JSON.stringify([...store.map.values()]).includes(PASSWORD));
  const anon = await service.handleHttp({
    method: "GET", path: "/wiki/link", subject: null,
    baseUrl: "https://mcp.example.test",
  });
  assert.equal(anon.status, 401);
});

test("premier lien e-mail seul: UUID épinglé puis imposé", async () => {
  const { service, store } = makeService({ config: { dedicatedAccountId: "" } });
  const linked = await link(service);
  assert.equal(linked.account_id, ACCOUNT);
  assert.equal((await service.status()).account_id, ACCOUNT);
  const auth = await service.resolveAccessToken();
  assert.equal(auth.authorId, ACCOUNT);
  assert.equal(store.map.get("wiki-link:v1:record").accountId, ACCOUNT);
});
