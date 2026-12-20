import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { ToolRegistry, adaptRegistry } from "./registry.js";

/**
 * Dynamic loading of the sibling `../protocol` package.
 *
 * The gateway must keep working while the protocol package is being built
 * in parallel, so:
 *   - if `../protocol` does not exist, an empty local ToolRegistry is used
 *     (source: "local") and tools can be registered programmatically;
 *   - if it exists, it is imported by relative path and adapted to the
 *     canonical registry interface (see registry.js). A protocol package
 *     that exists but is broken or exposes no recognisable registry is a
 *     hard error: silently falling back would hide real bugs.
 *
 * Recognised exports from `../protocol` (first match wins):
 *   createRegistry() / createToolRegistry() / default()  -> registry
 *   registry / toolRegistry / default                    -> registry object
 *   ToolRegistry (class)                                 -> new ToolRegistry()
 *   tools                                                -> array/Map of tools
 *   registerTools(registry)                              -> fills a local registry
 */

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function defaultProtocolDir() {
  return resolve(PACKAGE_ROOT, "..", "protocol");
}

/** Candidate entry files inside the protocol package, in priority order. */
function entryCandidates(protocolDir) {
  const candidates = [];
  const manifestPath = join(protocolDir, "package.json");
  if (existsSync(manifestPath)) {
    try {
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      const dotExport =
        typeof manifest.exports === "string"
          ? manifest.exports
          : manifest.exports?.["."];
      const entry =
        (typeof dotExport === "string" ? dotExport : dotExport?.import ?? dotExport?.default) ??
        manifest.main;
      if (typeof entry === "string" && entry) {
        candidates.push(resolve(protocolDir, entry));
      }
    } catch {
      // A malformed manifest is reported by the import attempt below via
      // the conventional entry points; do not mask it here.
    }
  }
  candidates.push(
    join(protocolDir, "index.js"),
    join(protocolDir, "src", "index.js"),
    join(protocolDir, "main.js"),
    join(protocolDir, "src", "main.js"),
  );
  return [...new Set(candidates)];
}

async function registryFromModule(mod, source) {
  const factory =
    (typeof mod.createRegistry === "function" && mod.createRegistry) ||
    (typeof mod.createToolRegistry === "function" && mod.createToolRegistry) ||
    (typeof mod.default === "function" && mod.default) ||
    null;
  if (factory) return adaptRegistry(await factory(), source);

  const candidate = mod.registry ?? mod.toolRegistry ?? mod.default;
  if (candidate && typeof candidate === "object") {
    return adaptRegistry(candidate, source);
  }
  if (typeof mod.ToolRegistry === "function") {
    // The real ../protocol package exports its registry as a class.
    return adaptRegistry(new mod.ToolRegistry(), source);
  }
  if (mod.tools != null) {
    return adaptRegistry({ tools: mod.tools }, source);
  }
  if (typeof mod.registerTools === "function") {
    const registry = new ToolRegistry();
    await mod.registerTools(registry);
    return registry;
  }
  throw new TypeError(
    `${source} exposes no registry: expected createRegistry(), registry, ` +
      `toolRegistry, a ToolRegistry class, tools, registerTools() or a default export`,
  );
}

/**
 * @param {{protocolDir?: string}} [options]
 * @returns {Promise<{registry: object, source: string, entry: string|null}>}
 */
export async function loadProtocolRegistry({ protocolDir } = {}) {
  const dir = protocolDir ? resolve(protocolDir) : defaultProtocolDir();

  if (!existsSync(dir)) {
    return {
      registry: new ToolRegistry(),
      source: "local",
      entry: null,
      protocolVersion: null,
    };
  }

  const entry = entryCandidates(dir).find((candidate) => existsSync(candidate));
  if (!entry) {
    throw new Error(
      `protocol package exists at ${dir} but has no entry point ` +
        `(looked for package.json exports/main, index.js, src/index.js, main.js)`,
    );
  }

  const mod = await import(pathToFileURL(entry).href);
  const registry = await registryFromModule(mod, `protocol (${entry})`);
  return {
    registry,
    source: "protocol",
    entry,
    protocolVersion:
      typeof mod.PROTOCOL_VERSION === "string" ? mod.PROTOCOL_VERSION : null,
  };
}
