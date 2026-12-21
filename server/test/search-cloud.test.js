import test from "node:test";
import assert from "node:assert/strict";
import { createCloudBrowser, parseForms } from "../src/search-cloud.js";
import { runTool } from "../src/tools.js";

function memStore() {
  const m = new Map();
  return { async get(k) { return m.get(k) ?? null; }, async set(k, v) { m.set(k, structuredClone(v)); } };
}
const html = `<title>Exemple</title><a href="/suite">Suite</a>
<form action="/chercher" method="get"><input name="q" placeholder="Recherche"><button type="submit">Envoyer</button></form>
<form action="/login"><input name="password" type="password"></form>`;
function fakeFetch(url) {
  const u = String(url);
  const body = u.includes("chercher") ? "<title>Résultat</title><p>Trouvé</p>" : html;
  return Promise.resolve({ status: 200, headers: { get: () => "text/html" }, text: async () => body });
}

test("cloud: ouvrir, snapshot, taper approuvé, soumettre formulaire public", async () => {
  const cloud = createCloudBrowser({ store: memStore(), fetchImpl: fakeFetch });
  const opened = await cloud.execute("u1", "tab.open", { url: "https://example.org/" });
  assert.equal(opened.status, "done"); assert.equal(opened.mode, "cloud"); assert.equal(opened.wallet, false);
  const tabId = opened.result.tab.id;
  const snap = await cloud.execute("u1", "page.snapshot", { tabId });
  assert.ok(snap.result.elements.some((e) => e.role === "link"));
  assert.ok(!JSON.stringify(snap).includes('"value"'));
  const typed = await cloud.execute("u1", "page.type", { tabId, selector: "#q", label: "Recherche", text: "quantum" });
  assert.equal(typed.status, "done");
  const sent = await cloud.execute("u1", "page.click", { tabId, selector: "button", label: "Envoyer" });
  assert.equal(sent.result.title, "Résultat");
});

test("cloud: dispatch appareil éteint, sensible exige approved, pause respectée", async () => {
  const cloud = createCloudBrowser({ store: memStore(), fetchImpl: fakeFetch });
  const base = { subject: "u1", searchCloud: cloud, fetchImpl: fakeFetch,
    searchDevice: { deviceStatus: async () => ({ device_linked: true, devices: [{ online: false }], session: { state: "running" } }),
      dispatch: async () => { throw new Error("ne doit pas dispatcher hors ligne"); } } };
  const opened = await runTool("search.tab_open", { url: "https://example.org/" }, base);
  assert.equal(opened.mode, "cloud");
  const denied = await runTool("search.page_type", { tab_id: opened.result.tab.id, selector: "#q", field_type: "search", text: "x" }, base);
  assert.equal(denied.status, "approval_required");
  const paused = { ...base, searchDevice: { deviceStatus: async () => ({ device_linked: true, devices: [{ online: false }], session: { state: "paused" } }) } };
  const blocked = await runTool("search.tab_open", { url: "https://example.org/" }, paused);
  assert.equal(blocked.mode, "cloud_blocked");
});

test("cloud: formulaires parsés, champ mot de passe non actionnable", () => {
  const forms = parseForms(html, "https://example.org/");
  assert.equal(forms.length, 2);
  assert.equal(forms[1].fields[0].type, "password");
});
