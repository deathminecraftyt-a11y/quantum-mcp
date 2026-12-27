#!/usr/bin/env node
/** Génère server/data/skills-content.json.gz depuis le hub local.
 * Clé = path de l'index (skills/<domaine>/<nom>/SKILL.md).
 * Scan secrets : échoue (rien écrit) si un motif évident de clé/token
 * réel est trouvé ; les placeholders (your_..., example, xxxx) passent.
 * Usage : node server/scripts/build-skills-content.mjs [hubDir] [indexPath] [outPath]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const hubDir = resolve(process.argv[2] ?? process.env.QUANTUM_HUB_DIR ?? join(homedir(), "workspace/nlox-ai-hub"));
const indexPath = resolve(process.argv[3] ?? join(here, "../data/skills-index.json"));
const outPath = resolve(process.argv[4] ?? join(here, "../data/skills-content.json.gz"));

export const SECRET_PATTERNS = [
  ["github_pat", /\bgh[pousr]_[A-Za-z0-9_]{20,}/],
  ["openai_sk", /(?<![A-Za-z])sk-[A-Za-z0-9_-]{20,}/],
  ["aws_key", /\bAKIA[0-9A-Z]{16}\b/],
  ["private_key", /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
  ["bearer", /Bearer\s+[A-Za-z0-9._-]{30,}/],
  ["google_api", /\bAIza[0-9A-Za-z_-]{30,}/],
  ["slack", /\bxox[baprs]-[A-Za-z0-9-]{10,}/],
  ["jwt", /\beyJ[A-Za-z0-9_-]{20,}\.eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/],
  ["generic_assign", /(?:api[_-]?key|secret|token|password)\s*[:=]\s*['"][A-Za-z0-9._/-]{24,}['"]/i],
];
const PLACEHOLDER = /example|placeholder|your[_-]|xxxx|<[^>]+>|\$\{|process\.env/i;

export function scanSecrets(name, text) {
  const hits = [];
  for (const [kind, re] of SECRET_PATTERNS) {
    for (const m of text.matchAll(new RegExp(re, "g"))) {
      if (!PLACEHOLDER.test(m[0])) hits.push({ name, kind });
    }
  }
  return hits;
}

const index = JSON.parse(readFileSync(indexPath, "utf8"));
const skills = Array.isArray(index) ? index : index.skills;
const contents = {};
const hits = [];
let bytes = 0;
for (const s of skills) {
  const text = readFileSync(join(hubDir, s.path), "utf8");
  hits.push(...scanSecrets(s.name, text));
  contents[s.path] = text;
  bytes += Buffer.byteLength(text);
}
if (hits.length) {
  console.error("SECRETS POTENTIELS, rien écrit :", JSON.stringify(hits));
  process.exit(1);
}
const payload = JSON.stringify({ version: 1, count: skills.length, contents });
const gz = gzipSync(Buffer.from(payload), { level: 9 });
writeFileSync(outPath, gz);
// Copie texte base64 : seul format poussable via le MCP GitHub (UTF-8).
writeFileSync(`${outPath}.b64`, gz.toString("base64") + "\n");
console.log(JSON.stringify({
  skills: skills.length, raw_bytes: bytes, json_bytes: Buffer.byteLength(payload),
  gz_bytes: gz.length, sha256_gz: createHash("sha256").update(gz).digest("hex"), out: outPath,
}));
