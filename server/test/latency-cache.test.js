import { test } from "node:test";
import assert from "node:assert/strict";
import { runTool } from "../src/tools.js";

// Bench latence 2026-12-20 : les lectures amont répétées (releases
// GitHub, santé Chat, statut écosystème) sont mises en cache par
// instance ; un échec de santé n'est jamais mis en cache.
function countingFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push(String(url));
    return handler(String(url), calls.length);
  };
  return { fetchImpl, calls };
}
const reply = (status, data) => ({
  ok: status >= 200 && status < 300, status,
  headers: { get: () => null },
  json: async () => data,
  text: async () => (typeof data === "string" ? data : JSON.stringify(data)),
});
const ctx = (fetchImpl) => ({
  fetchImpl, skillsIndex: [], chatBase: "https://chat.example", now: () => Date.now(),
});

test("latence: releases.latest en cache 60 s par instance", async () => {
  const { fetchImpl, calls } = countingFetch(() => reply(200, []));
  await runTool("releases.latest", { limit: 3 }, ctx(fetchImpl));
  await runTool("releases.latest", { limit: 3 }, ctx(fetchImpl));
  assert.equal(calls.length, 1);
});

test("latence: chat.status succès en cache, échec jamais en cache", async () => {
  const ok = countingFetch(() => reply(200, { status: "ok" }));
  const a = await runTool("chat.status", {}, ctx(ok.fetchImpl));
  const b = await runTool("chat.status", {}, ctx(ok.fetchImpl));
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal(ok.calls.length, 1);
  assert.equal("__noCache" in b, false);

  const ko = countingFetch(() => { throw new Error("down"); });
  const c1 = await runTool("chat.status", {}, ctx(ko.fetchImpl));
  const c2 = await runTool("chat.status", {}, ctx(ko.fetchImpl));
  assert.equal(c1.ok, false);
  assert.equal(c2.ok, false);
  assert.equal(ko.calls.length, 2);
  assert.equal("__noCache" in c1, false);
});

test("latence: ecosystem.status en cache 30 s par instance", async () => {
  const { fetchImpl, calls } = countingFetch(() => reply(200, "<html></html>"));
  await runTool("ecosystem.status", {}, ctx(fetchImpl));
  const afterFirst = calls.length;
  assert.ok(afterFirst > 0);
  await runTool("ecosystem.status", {}, ctx(fetchImpl));
  assert.equal(calls.length, afterFirst);
});

test("latence: singleflight + étiquette cached/cache_age_ms (ecosystem.status)", async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const { fetchImpl, calls } = countingFetch(async () => {
    await gate;
    return reply(200, "<html></html>");
  });
  const p1 = runTool("ecosystem.status", {}, ctx(fetchImpl));
  const p2 = runTool("ecosystem.status", {}, ctx(fetchImpl));
  const p3 = runTool("ecosystem.status", {}, ctx(fetchImpl));
  release();
  const [a, b, c] = await Promise.all([p1, p2, p3]);
  const urls = new Set(calls);
  assert.equal(calls.length, urls.size, "un seul remplissage amont partagé");
  assert.equal(a.cached, false);
  assert.equal(b.cached, true);
  assert.equal(c.cached, true);
  assert.ok(b.cache_age_ms >= 0);
  const d = await runTool("ecosystem.status", {}, ctx(fetchImpl));
  assert.equal(d.cached, true);
  assert.equal(calls.length, urls.size);
});
