#!/usr/bin/env node
/**
 * Sonde réelle, gratuite, sans secret : appelle les outils sur les vraies
 * sources publiques et n'imprime que des résumés (aucun contenu privé).
 * Usage : node scripts/live-probe.mjs
 */
import { createServiceTools, SCOPES } from "../src/index.js";

const journal = [];
const tools = await createServiceTools({ journal: { record: (e) => journal.push(e) } });
const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
const ctx = { subject: "live-probe", scopes: Object.values(SCOPES) };

console.log("Outils exposés :", tools.map((t) => t.name).join(", "));
for (const [name, args, summarize] of [
  ["hub.skills_search", { limit: 3 }, (r) => `${r.total} skills (source ${r.source}), ex. ${r.skills.map((s) => s.name).join(", ")}`],
  ["hub.agents_list", { limit: 3 }, (r) => `${r.total} agents`],
  ["hub.commands_list", { limit: 3 }, (r) => `${r.total} commandes`],
  ["releases.list", { limit: 3 }, (r) => r.releases.map((x) => `${x.tag} (${x.assets.length} assets)`).join(" ; ")],
  ["releases.latest", {}, (r) => `${r.release.tag} publié ${r.release.publishedAt}, assets: ${r.release.assets.map((a) => a.name).join(", ")}`],
  ["chat.status", {}, (r) => `reachable=${r.reachable} app=${r.config.appTitle} registration=${r.config.registrationEnabled}`],
  ["chat.models_list", {}, (r) => `${r.total} modèles`],
  ["wiki.status", {}, (r) => `reachable=${r.reachable} title=${JSON.stringify(r.title)} sitemap=${r.sitemapUrls}`],
  ["wiki.search", { query: "wiki", limit: 5 }, (r) => `${r.total} pages, ex. ${r.pages.map((p) => p.path).join(", ")}`],
  ["wiki.page_read", { path: "/wiki/fr" }, (r) => `title=${JSON.stringify(r.title)} texte=${r.text.length} car. tronqué=${r.truncated}`],
]) {
  if (!byName[name]) {
    console.log(`- ${name}: NON EXPOSÉ (source non liée)`);
    continue;
  }
  try {
    const result = await byName[name].handler(args, ctx);
    console.log(`- ${name}: OK ${summarize(result)}`);
  } catch (error) {
    console.log(`- ${name}: ${error.code ?? "ERROR"} ${error.message}`);
  }
}
console.log("Journal (sans arguments) :", journal.map((j) => `${j.tool}:${j.outcome}`).join(" "));
