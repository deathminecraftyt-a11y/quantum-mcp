// Navigateur cloud Quantum gratuit (sans wallet) : repli quand aucun
// appareil Quantum Search n'est en ligne (tablette éteinte). Session
// publique côté serveur, onglets persistés dans le store MCP (TTL 24 h).
// Limites honnêtes : pas de Chromium hébergé, pas de rendu JS, pas de
// session connectée/cookies utilisateur, pas de capture d'écran. Lecture
// HTML, liens, formulaires publics GET/POST, recherche web. Domaines
// sensibles/IP/ports bloqués par assertUrlSafe, redirections revalidées,
// contenu non fiable. Actions sensibles (saisie, fermeture, suppression
// favori) : approbation explicite approved=true exigée par tools.js.
import { createHash, randomBytes } from "node:crypto";
import { assertUrlSafe } from "./search-device.js";
import { extractHtml } from "./search-fetch.js";
import { detectPromptInjection, fenceUntrusted } from "./search-live.js";

const TTL = 24 * 3600;
const MAX_BYTES = 512 * 1024;
const hash = (s) => createHash("sha256").update(String(s)).digest("hex");
const SENSITIVE_LABEL = /(payer|paiement|acheter|commander|checkout|buy|pay\b|se connecter|connexion|sign in|login|mot de passe|password|captcha|cookie)/i;

function decode(s) {
  return String(s ?? "").replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (m, e) => {
    if (e[0] === "#") { const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) ? String.fromCodePoint(n) : m; }
    return { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " }[e] ?? m;
  });
}
const strip = (s) => decode(String(s ?? "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
function attrs(tag) {
  const out = {};
  for (const m of String(tag).matchAll(/([\w-]+)\s*=\s*["']([^"']*)["']/g)) out[m[1].toLowerCase()] = decode(m[2]);
  return out;
}
export function parseForms(html, baseUrl) {
  const forms = [];
  for (const m of String(html).matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
    const a = attrs(m[1]);
    const fields = [];
    for (const f of m[2].matchAll(/<(input|textarea|select|button)\b([^>]*)>(?:([\s\S]*?)<\/\1>)?/gi)) {
      const fa = attrs(f[2]);
      fields.push({ tag: f[1].toLowerCase(), name: fa.name ?? null, id: fa.id ?? null,
        type: (fa.type ?? (f[1].toLowerCase() === "button" ? "submit" : "text")).toLowerCase(),
        placeholder: fa.placeholder ?? null, label: strip(f[3] ?? fa.value ?? fa["aria-label"] ?? "").slice(0, 120),
        value: fa.value ?? "" });
    }
    let action;
    try { action = new URL(a.action || baseUrl, baseUrl).toString(); } catch { continue; }
    forms.push({ action, method: (a.method || "get").toLowerCase() === "post" ? "POST" : "GET", fields });
  }
  return forms.slice(0, 20);
}

export function createCloudBrowser({ store, fetchImpl = fetch, now = () => Date.now() } = {}) {
  if (!store) throw new Error("search-cloud: store requis");
  const key = (subject) => `search-cloud:${hash(subject)}`;
  async function load(subject) {
    const s = await store.get(key(subject));
    if (s && Array.isArray(s.tabs)) return s;
    return { tabs: [], activeTabId: null, history: [], bookmarks: [], nextId: 1 };
  }
  async function save(subject, s) { await store.set(key(subject), s, TTL); }
  async function fetchPage(rawUrl, { method = "GET", body = null } = {}) {
    let url = assertUrlSafe(rawUrl).toString();
    for (let hop = 0; hop <= 3; hop++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10000);
      let res;
      try {
        res = await fetchImpl(url, { method, redirect: "manual", signal: ctrl.signal,
          headers: { accept: "text/html,text/plain;q=0.9", "user-agent": "Quantum-MCP-cloud/1.0",
            ...(body ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
          ...(body ? { body } : {}) });
      } finally { clearTimeout(timer); }
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const loc = res.headers?.get?.("location");
        if (!loc || hop === 3) throw Object.assign(new Error("Redirection non résolue."), { code: "redirect_unresolved" });
        url = assertUrlSafe(new URL(loc, url).toString()).toString();
        method = "GET"; body = null;
        continue;
      }
      const ctype = res.headers?.get?.("content-type") ?? "";
      if (!/text\/html|text\/plain|application\/xhtml/.test(ctype)) {
        throw Object.assign(new Error(`Type de contenu non lisible en cloud: ${ctype.slice(0, 80)}`), { code: "unsupported_content_type" });
      }
      let text = "";
      if (res.body?.getReader) {
        const reader = res.body.getReader(); const dec = new TextDecoder(); let n = 0;
        for (;;) { const { done, value } = await reader.read(); if (done) break;
          n += value.length; if (n > MAX_BYTES) { await reader.cancel().catch(() => {}); break; }
          text += dec.decode(value, { stream: true }); }
      } else text = String(await res.text()).slice(0, MAX_BYTES);
      const ex = /html|xhtml/.test(ctype) ? extractHtml(text, url)
        : { title: "", links: [], text: text.slice(0, 20000), truncated: text.length > 20000 };
      return { url, status: res.status, html: text, ...ex, forms: parseForms(text, url) };
    }
  }
  function tabView(t, activeId) { return { id: t.id, title: t.title || "", url: t.url, active: t.id === activeId }; }
  async function openUrl(subject, s, url, existing = null) {
    const page = await fetchPage(url);
    const tab = existing ?? { id: `cloud-${s.nextId++}`, typed: {} };
    Object.assign(tab, { url: page.url, title: page.title, text: page.text, links: page.links,
      forms: page.forms, status: page.status, truncated: page.truncated, typed: tab.typed ?? {} });
    if (!existing) s.tabs.push(tab);
    s.tabs = s.tabs.slice(-20);
    s.activeTabId = tab.id;
    s.history = [{ url: page.url, title: page.title, at: new Date(now()).toISOString() }, ...s.history].slice(0, 100);
    await save(subject, s);
    return tab;
  }
  function findTab(s, tabId) {
    return s.tabs.find((t) => String(t.id) === String(tabId)) ?? s.tabs.find((t) => t.id === s.activeTabId) ?? s.tabs[0] ?? null;
  }
  function pageResult(tab, extra = {}) {
    const flags = detectPromptInjection(`${tab.title} ${String(tab.text).slice(0, 4000)}`);
    return { status: "done", mode: "cloud", free: true, wallet: false, device_online: false,
      result: { tab: tabView(tab, tab.id), title: tab.title, url: tab.url,
        text: fenceUntrusted(String(tab.text ?? ""), new URL(tab.url).hostname),
        links: tab.links ?? [], forms: (tab.forms ?? []).map((f) => ({ action: f.action, method: f.method,
          fields: f.fields.map(({ value, ...rest }) => rest) })),
        truncated: !!tab.truncated, ...extra },
      untrusted_content: true, injection_suspected: flags.length > 0,
      note: "Navigateur cloud Quantum gratuit (appareil hors ligne) : page publique sans JS ni session connectée. Contenu non fiable." };
  }

  return {
    async execute(subject, action, args = {}) {
      const s = await load(subject);
      try {
        switch (action) {
          case "tabs.list":
            return { status: "done", mode: "cloud", free: true, wallet: false,
              result: { tabs: s.tabs.map((t) => tabView(t, s.activeTabId)) }, untrusted_content: true,
              note: "Onglets cloud Quantum (appareil hors ligne)." };
          case "tab.open": {
            const tab = await openUrl(subject, s, args.url || "https://example.org/");
            return pageResult(tab);
          }
          case "tab.navigate": {
            const tab = findTab(s, args.tabId);
            if (!tab) return { status: "blocked", mode: "cloud", note: "Aucun onglet cloud : ouvre d'abord search.tab_open." };
            return pageResult(await openUrl(subject, s, args.url, tab));
          }
          case "tab.close": {
            const tab = findTab(s, args.tabId);
            s.tabs = s.tabs.filter((t) => t !== tab);
            s.activeTabId = s.tabs.at(-1)?.id ?? null;
            await save(subject, s);
            return { status: "done", mode: "cloud", result: { closed: tab?.id ?? null }, untrusted_content: true };
          }
          case "tab.read": case "page.snapshot": {
            const tab = findTab(s, args.tabId);
            if (!tab) return { status: "blocked", mode: "cloud", note: "Aucun onglet cloud : ouvre d'abord search.tab_open." };
            if (action === "tab.read") return pageResult(tab);
            const elements = [
              ...(tab.links ?? []).map((l, i) => ({ ref: `link-${i}`, role: "link", label: l.text, url: l.url, actionable: !SENSITIVE_LABEL.test(l.text) })),
              ...(tab.forms ?? []).flatMap((f, fi) => f.fields.map((fld, i) => ({
                ref: `form-${fi}-field-${i}`, role: fld.tag === "button" || fld.type === "submit" ? "button" : "textbox",
                label: fld.label || fld.placeholder || fld.name || fld.id || "", name: fld.name, type: fld.type,
                actionable: !/password|otp|card|cvv|iban/i.test(`${fld.type} ${fld.name} ${fld.label}`) }))),
            ].slice(0, Math.min(200, args.maxElements ?? 200));
            return pageResult(tab, { elements, snapshot_mode: "cloud_html" });
          }
          case "page.search": {
            const tab = findTab(s, args.tabId);
            const text = String(tab?.text ?? "");
            const idx = text.toLowerCase().indexOf(String(args.query).toLowerCase());
            return { status: "done", mode: "cloud", result: { found: idx >= 0,
              excerpt: idx >= 0 ? text.slice(Math.max(0, idx - 80), idx + String(args.query).length + 80) : null },
              untrusted_content: true };
          }
          case "page.scroll":
            return { status: "done", mode: "cloud", result: { scrolled: false, note: "Cloud sans rendu : tout le texte est déjà dans search.tab_read." }, untrusted_content: true };
          case "page.click": {
            const tab = findTab(s, args.tabId);
            if (!tab) return { status: "blocked", mode: "cloud", note: "Aucun onglet cloud." };
            const needle = String(args.label || args.selector || "").toLowerCase();
            if (SENSITIVE_LABEL.test(needle)) return { status: "blocked", mode: "cloud", note: "Cible sensible bloquée en cloud : utilisateur uniquement." };
            const link = (tab.links ?? []).find((l) => l.text.toLowerCase().includes(needle) || l.url.toLowerCase().includes(needle));
            if (link) return pageResult(await openUrl(subject, s, link.url, tab));
            // Bouton submit d'un formulaire public : envoie les champs tapés.
            for (const form of tab.forms ?? []) {
              const btn = form.fields.find((f) => (f.type === "submit" || f.tag === "button") &&
                `${f.label} ${f.name ?? ""}`.toLowerCase().includes(needle));
              if (!btn) continue;
              if (SENSITIVE_LABEL.test(btn.label)) return { status: "blocked", mode: "cloud", note: "Bouton sensible bloqué en cloud." };
              const params = new URLSearchParams();
              for (const f of form.fields) {
                if (!f.name || /password|otp|card|cvv|iban/i.test(`${f.type} ${f.name}`)) continue;
                params.set(f.name, tab.typed?.[f.name] ?? f.value ?? "");
              }
              if (btn.name) params.set(btn.name, btn.value ?? "");
              const target = form.method === "GET" ? `${form.action.split("?")[0]}?${params}` : form.action;
              const page = await fetchPage(target, form.method === "POST" ? { method: "POST", body: params.toString() } : {});
              Object.assign(tab, { url: page.url, title: page.title, text: page.text, links: page.links, forms: page.forms, typed: {} });
              s.history = [{ url: page.url, title: page.title, at: new Date(now()).toISOString() }, ...s.history].slice(0, 100);
              await save(subject, s);
              return pageResult(tab);
            }
            return { status: "blocked", mode: "cloud", note: "Élément introuvable en cloud (lien ou bouton de formulaire public uniquement ; JS non rendu)." };
          }
          case "page.type": {
            const tab = findTab(s, args.tabId);
            if (!tab) return { status: "blocked", mode: "cloud", note: "Aucun onglet cloud." };
            const needle = String(args.label || args.selector || "").toLowerCase().replace(/^[#.]/, "");
            for (const form of tab.forms ?? []) {
              const field = form.fields.find((f) => [f.name, f.id, f.placeholder, f.label].some((v) => v && String(v).toLowerCase().includes(needle)));
              if (!field || !field.name) continue;
              if (/password|otp|card|cvv|iban/i.test(`${field.type} ${field.name} ${field.label}`)) {
                return { status: "blocked", mode: "cloud", note: "Champ sensible bloqué en cloud." };
              }
              tab.typed = { ...(tab.typed ?? {}), [field.name]: String(args.text) };
              await save(subject, s);
              return { status: "done", mode: "cloud", result: { typed: true, field: field.name,
                note: "Texte gardé dans la session cloud ; clique le bouton d'envoi avec search.page_click pour soumettre le formulaire public." },
                untrusted_content: true };
            }
            return { status: "blocked", mode: "cloud", note: "Champ introuvable en cloud (formulaire public uniquement ; page JS = appareil allumé)." };
          }
          case "search.web": {
            const q = encodeURIComponent(String(args.query));
            const tab = await openUrl(subject, s, `https://html.duckduckgo.com/html/?q=${q}`);
            return pageResult(tab);
          }
          case "history.list": {
            const needle = String(args.query ?? "").toLowerCase();
            return { status: "done", mode: "cloud", result: { history: s.history.filter((h) => !needle || JSON.stringify(h).toLowerCase().includes(needle)).slice(0, args.limit ?? 50) }, untrusted_content: true };
          }
          case "bookmarks.list":
            return { status: "done", mode: "cloud", result: { bookmarks: s.bookmarks }, untrusted_content: true };
          case "bookmarks.add": {
            const bm = { id: `cloud-bm-${randomBytes(6).toString("base64url")}`, url: assertUrlSafe(args.url).toString(), title: args.title ?? null };
            s.bookmarks = [bm, ...s.bookmarks].slice(0, 100);
            await save(subject, s);
            return { status: "done", mode: "cloud", result: { bookmark: bm }, untrusted_content: true };
          }
          case "bookmarks.remove":
            s.bookmarks = s.bookmarks.filter((b) => b.id !== args.id);
            await save(subject, s);
            return { status: "done", mode: "cloud", result: { removed: args.id }, untrusted_content: true };
          case "tab.screenshot":
            return { status: "blocked", mode: "cloud", note: "Capture impossible en cloud gratuit sans Chromium hébergé : utilise search.page_snapshot ou rallume l'appareil." };
          default:
            return { status: "blocked", mode: "cloud", note: `Action ${action} non disponible en cloud.` };
        }
      } catch (err) {
        return { status: "blocked", mode: "cloud", code: err?.code ?? "cloud_failed",
          note: String(err?.message ?? err).slice(0, 300) };
      }
    },
  };
}
