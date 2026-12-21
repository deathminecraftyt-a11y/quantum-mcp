#!/usr/bin/env node
/**
 * Régénère server/data/skills-index.json depuis un checkout du hub
 * nlox-ai-hub (dépôt privé, lecture disque locale uniquement).
 *
 * Cause du bug corrigé (2026-12-21) : l'index déployé avait été exporté
 * une seule fois avec les seuls champs frontmatter name+description ;
 * hub.skills_search renvoyait donc title/path = null et tags = [] pour
 * les 688 skills, alors que le schéma de sortie les promet. Ce script
 * remplit chaque champ depuis les données réelles du hub :
 *   name        frontmatter `name`, sinon nom du dossier
 *   title       frontmatter `title`, sinon premier titre H1 du SKILL.md,
 *               sinon nom humanisé
 *   description frontmatter `description` (y compris scalaires bloc
 *               YAML > et |), sinon premier paragraphe du corps
 *   path        chemin réel relatif au hub : skills/<domaine>/<nom>/SKILL.md
 *   tags        [domaine, ...frontmatter `tags` si présent]
 *
 * Usage : node server/scripts/build-skills-index.mjs [hubDir] [outPath]
 * Défauts : $QUANTUM_HUB_DIR ou ~/workspace/nlox-ai-hub ;
 *           server/data/skills-index.json (relatif à ce script).
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const collapse = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

function unquote(value) {
  const v = value.trim();
  if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) {
    try { return JSON.parse(v); } catch { return v.slice(1, -1); }
  }
  if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) {
    return v.slice(1, -1).replace(/''/g, "'");
  }
  return v;
}

/** Frontmatter YAML minimal : clés de premier niveau, scalaires bloc, listes. */
export function parseFrontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*\r?\n?/.exec(text);
  if (!match) return { fields: {}, body: text };
  const lines = match[1].split(/\r?\n/);
  const fields = {};
  for (let i = 0; i < lines.length; i++) {
    const m = /^([A-Za-z][\w-]*):[ \t]*(.*)$/.exec(lines[i]);
    if (!m) continue;
    const [, key, raw] = m;
    const value = raw.trim();
    // Scalaire bloc YAML (>, >-, |, |-...) : lignes indentées suivantes.
    if (/^[>|][+-]?\d*$/.test(value)) {
      const block = [];
      while (i + 1 < lines.length && (/^[ \t]+\S/.test(lines[i + 1]) || lines[i + 1].trim() === "")) {
        block.push(lines[++i].trim());
      }
      fields[key] = collapse(block.join(" "));
      continue;
    }
    // Liste bloc YAML :
    //   tags:
    //     - motion
    if (value === "" && i + 1 < lines.length && /^[ \t]+-[ \t]+/.test(lines[i + 1])) {
      const items = [];
      while (i + 1 < lines.length && /^[ \t]+-[ \t]+/.test(lines[i + 1])) {
        items.push(unquote(lines[++i].replace(/^[ \t]+-[ \t]+/, "")));
      }
      fields[key] = items;
      continue;
    }
    // Valeur inline, éventuellement poursuivie sur des lignes indentées.
    let joined = value;
    while (i + 1 < lines.length && /^[ \t]+\S/.test(lines[i + 1]) && !/^[ \t]+-[ \t]+/.test(lines[i + 1])) {
      joined += ` ${lines[++i].trim()}`;
    }
    fields[key] = unquote(joined);
  }
  return { fields, body: text.slice(match[0].length) };
}

function parseTags(raw) {
  if (Array.isArray(raw)) return raw.map(collapse).filter(Boolean);
  if (typeof raw !== "string" || !raw.trim()) return [];
  const inner = raw.trim().replace(/^\[|\]$/g, "");
  return inner.split(",").map((t) => collapse(unquote(t))).filter(Boolean);
}

const humanize = (name) =>
  name.split(/[-_]+/).filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");

function firstHeading(body) {
  const m = /^#[ \t]+(.+?)[ \t]*#*[ \t]*$/m.exec(body);
  if (!m) return "";
  return collapse(m[1].replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/[*_`]/g, ""));
}

function firstParagraph(body) {
  for (const block of body.split(/\r?\n[ \t]*\r?\n/)) {
    const text = collapse(block);
    if (!text || /^[#>\-|]/.test(text) || text.startsWith("```")) continue;
    return text.slice(0, 500);
  }
  // Corps en titres + listes (skills sans frontmatter) : premier item réel.
  for (const line of body.split(/\r?\n/)) {
    const text = collapse(line.replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/, ""));
    if (!text || /^[#>\-|]/.test(text) || text.startsWith("```")) continue;
    if (text.length >= 20) return text.slice(0, 500);
  }
  return "";
}

/** Une entrée d'index depuis le contenu réel d'un SKILL.md du hub. */
export function skillEntry(text, { domain, dir }) {
  const { fields, body } = parseFrontmatter(text);
  const name = collapse(fields.name) || dir;
  const title = collapse(fields.title) || firstHeading(body) || humanize(name);
  const description = collapse(fields.description) || firstParagraph(body);
  const tags = [...new Set([domain, ...parseTags(fields.tags)])];
  return { name, title, description, path: `skills/${domain}/${dir}/SKILL.md`, tags };
}

/** Index complet depuis <hubDir>/skills/<domaine>/<nom>/SKILL.md, trié par nom. */
export function buildSkillsIndex(hubDir) {
  const skillsRoot = join(hubDir, "skills");
  const entries = [];
  for (const domain of readdirSync(skillsRoot).sort()) {
    if (domain.startsWith("_") || domain.startsWith(".")) continue;
    const domainDir = join(skillsRoot, domain);
    if (!statSync(domainDir).isDirectory()) continue;
    for (const dir of readdirSync(domainDir).sort()) {
      const file = join(domainDir, dir, "SKILL.md");
      let text;
      try {
        if (!statSync(join(domainDir, dir)).isDirectory()) continue;
        text = readFileSync(file, "utf8");
      } catch { continue; }
      entries.push(skillEntry(text, { domain, dir }));
    }
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const seen = new Set();
  for (const e of entries) {
    if (!e.name || !e.title || !e.path || e.tags.length === 0) {
      throw new Error(`entrée incomplète: ${JSON.stringify(e)}`);
    }
    if (seen.has(e.name)) throw new Error(`skill en double dans le hub: ${e.name}`);
    seen.add(e.name);
  }
  return entries;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  const hubDir = resolve(process.argv[2] ?? process.env.QUANTUM_HUB_DIR
    ?? join(homedir(), "workspace", "nlox-ai-hub"));
  const outPath = resolve(process.argv[3]
    ?? join(dirname(fileURLToPath(import.meta.url)), "..", "data", "skills-index.json"));
  const entries = buildSkillsIndex(hubDir);
  writeFileSync(outPath, `${JSON.stringify(entries)}\n`);
  const emptyDesc = entries.filter((e) => !e.description).length;
  console.log(`skills-index: ${entries.length} skills depuis ${hubDir} -> ${outPath}`
    + ` (title/path/tags remplis: ${entries.length}/${entries.length}, descriptions vides: ${emptyDesc})`);
}
