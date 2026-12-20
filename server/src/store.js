// Persistent OAuth state store: authorization-code single use, refresh-token
// families (rotation + reuse detection), and revocation.
//
// Backends, in priority order:
//   1. an injected store object (tests / embedding),
//   2. Upstash Redis over its REST API (UPSTASH_REDIS_REST_URL +
//      UPSTASH_REDIS_REST_TOKEN, or the Vercel KV aliases KV_REST_API_URL +
//      KV_REST_API_TOKEN) — the right choice on serverless/multi-instance,
//   3. a JSON file (QUANTUM_MCP_STORE_FILE, default server/data/oauth-store.json;
//      /tmp on Vercel preview, where the filesystem is ephemeral),
//   4. in-memory only when explicitly requested (QUANTUM_MCP_STORE=memory),
//      for tests/dev: revocation then dies with the process.
//
// Fail-closed guards (revocation must survive redeploys and be consistent
// across instances): a half-configured Upstash (URL without token or the
// reverse) is an error, never a silent /tmp fallback; on Vercel production
// and on Render without an explicit store file, Upstash is mandatory;
// memory and /tmp files are refused when NODE_ENV=production. The explicit
// escape hatch QUANTUM_MCP_ALLOW_EPHEMERAL_STORE=1 lifts those guards for
// throwaway deployments that accept per-instance revocation.
//
// Every backend exposes the same async KV interface with atomic consume and
// atomic refresh-family rotation. Values are small JSON objects; keys are
// hashes computed by the app, never raw tokens. A backend failure throws:
// callers must fail closed, never fall back to stateless acceptance.
import { mkdir, open, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

export class StoreError extends Error {
  constructor(message) {
    super(message);
    this.name = "StoreError";
  }
}

const ttl = (sec) => Math.max(1, Math.ceil(Number(sec) || 1));
const nowSec = () => Math.floor(Date.now() / 1000);

// ---------------------------------------------------------------------------
// In-memory backend (explicit opt-in only).
// ---------------------------------------------------------------------------
export class MemoryStore {
  kind = "memory";
  #map = new Map(); // key -> {value, exp}
  #now;
  constructor(now = () => Date.now()) {
    this.#now = now;
  }
  #live(key) {
    const entry = this.#map.get(key);
    if (!entry) return null;
    if (entry.exp <= Math.floor(this.#now() / 1000)) {
      this.#map.delete(key);
      return null;
    }
    return entry;
  }
  async get(key) {
    return this.#live(key)?.value ?? null;
  }
  async set(key, value, ttlSec) {
    this.#map.set(key, { value, exp: Math.floor(this.#now() / 1000) + ttl(ttlSec) });
  }
  async setIfAbsent(key, value, ttlSec) {
    if (this.#live(key)) return false;
    await this.set(key, value, ttlSec);
    return true;
  }
  async delete(key) {
    this.#map.delete(key);
  }
  async consume(key) {
    const entry = this.#live(key);
    if (!entry) return null;
    this.#map.delete(key);
    return entry.value;
  }
  async rotateFamily(key, presentedHash, newHash, atSec, newScope) {
    const entry = this.#live(key);
    if (!entry) return { status: "missing" };
    const family = entry.value;
    if (family.revoked) return { status: "revoked", family };
    if (family.absoluteExp <= atSec) return { status: "expired", family };
    if (family.current !== presentedHash) {
      family.revoked = true;
      return { status: "reuse", family };
    }
    family.current = newHash;
    family.generation = (family.generation ?? 0) + 1;
    if (newScope) family.scope = newScope;
    return { status: "ok", family };
  }
  async incr(key, ttlSec, amount = 1) {
    const entry = this.#live(key);
    if (!entry) {
      await this.set(key, amount, ttlSec);
      return amount;
    }
    entry.value = Number(entry.value) + amount;
    return entry.value;
  }
}

// ---------------------------------------------------------------------------
// JSON file backend. Single-host persistence: every operation reloads the
// file under an in-process mutex (keyed by path, so several app instances in
// one process stay consistent) plus a lockfile for other processes on the
// same host. Writes are atomic (tmp file + rename, mode 0600). A corrupt
// file is a hard error — silently resetting it would un-revoke everything.
// ---------------------------------------------------------------------------
const fileMutexes = new Map();
function withFileMutex(path, fn) {
  const previous = fileMutexes.get(path) ?? Promise.resolve();
  const run = previous.then(fn, fn);
  fileMutexes.set(path, run.catch(() => {}));
  return run;
}

export class FileStore {
  kind = "file";
  #path;
  #now;
  constructor(path, now = () => Date.now()) {
    this.#path = path;
    this.#now = now;
  }
  get path() {
    return this.#path;
  }
  async #acquireLock() {
    const lockPath = `${this.#path}.lock`;
    await mkdir(dirname(this.#path), { recursive: true, mode: 0o700 });
    const deadline = Date.now() + 5_000;
    for (;;) {
      try {
        const handle = await open(lockPath, "wx", 0o600);
        await handle.writeFile(String(process.pid));
        await handle.close();
        return async () => unlink(lockPath).catch(() => {});
      } catch (err) {
        if (err?.code !== "EEXIST") throw new StoreError(`store file lock failed: ${err?.code ?? "io"}`);
        // Break a stale lock left by a crashed process.
        const info = await stat(lockPath).catch(() => null);
        if (info && Date.now() - info.mtimeMs > 10_000) {
          await unlink(lockPath).catch(() => {});
          continue;
        }
        if (Date.now() > deadline) throw new StoreError("store file lock timeout");
        await new Promise((r) => setTimeout(r, 25));
      }
    }
  }
  async #load() {
    let raw;
    try {
      raw = await readFile(this.#path, "utf8");
    } catch (err) {
      if (err?.code === "ENOENT") return {};
      throw new StoreError(`store file unreadable: ${err?.code ?? "io"}`);
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new StoreError("store file corrupt (refusing to reset revocations)");
    }
    if (!parsed || typeof parsed !== "object" || typeof parsed.entries !== "object" || parsed.entries === null) {
      throw new StoreError("store file corrupt (refusing to reset revocations)");
    }
    const at = Math.floor(this.#now() / 1000);
    for (const [key, entry] of Object.entries(parsed.entries)) {
      if (!entry || typeof entry.exp !== "number" || entry.exp <= at) delete parsed.entries[key];
    }
    return parsed.entries;
  }
  async #save(entries) {
    const tmp = `${this.#path}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(tmp, JSON.stringify({ version: 1, entries }), { mode: 0o600 });
    await rename(tmp, this.#path);
  }
  /** Run fn(entries) under lock; persist when fn returns {dirty:true}. */
  async #transact(fn) {
    return withFileMutex(this.#path, async () => {
      const release = await this.#acquireLock();
      try {
        const entries = await this.#load();
        const { result, dirty } = fn(entries);
        if (dirty) await this.#save(entries);
        return result;
      } finally {
        await release();
      }
    });
  }
  async get(key) {
    return this.#transact((entries) => ({ result: entries[key]?.value ?? null, dirty: false }));
  }
  async set(key, value, ttlSec) {
    const exp = Math.floor(this.#now() / 1000) + ttl(ttlSec);
    return this.#transact((entries) => {
      entries[key] = { value, exp };
      return { result: undefined, dirty: true };
    });
  }
  async setIfAbsent(key, value, ttlSec) {
    const exp = Math.floor(this.#now() / 1000) + ttl(ttlSec);
    return this.#transact((entries) => {
      if (entries[key]) return { result: false, dirty: false };
      entries[key] = { value, exp };
      return { result: true, dirty: true };
    });
  }
  async delete(key) {
    return this.#transact((entries) => {
      const existed = key in entries;
      delete entries[key];
      return { result: undefined, dirty: existed };
    });
  }
  async consume(key) {
    return this.#transact((entries) => {
      const entry = entries[key];
      if (!entry) return { result: null, dirty: false };
      delete entries[key];
      return { result: entry.value, dirty: true };
    });
  }
  async rotateFamily(key, presentedHash, newHash, atSec, newScope) {
    return this.#transact((entries) => {
      const entry = entries[key];
      if (!entry) return { result: { status: "missing" }, dirty: false };
      const family = entry.value;
      if (family.revoked) return { result: { status: "revoked", family }, dirty: false };
      if (family.absoluteExp <= atSec) return { result: { status: "expired", family }, dirty: false };
      if (family.current !== presentedHash) {
        family.revoked = true;
        return { result: { status: "reuse", family }, dirty: true };
      }
      family.current = newHash;
      family.generation = (family.generation ?? 0) + 1;
    if (newScope) family.scope = newScope;
      return { result: { status: "ok", family }, dirty: true };
    });
  }
  async incr(key, ttlSec, amount = 1) {
    const exp = Math.floor(this.#now() / 1000) + ttl(ttlSec);
    return this.#transact((entries) => {
      const entry = entries[key];
      if (!entry) {
        entries[key] = { value: amount, exp };
        return { result: amount, dirty: true };
      }
      entry.value = Number(entry.value) + amount;
      return { result: entry.value, dirty: true };
    });
  }
}

// ---------------------------------------------------------------------------
// Upstash Redis REST backend. One HTTP POST per command:
//   POST <url>  Authorization: Bearer <token>  body: ["SET","k","v","EX",60]
// Rotation/reuse detection and window counters run as Lua scripts so they
// stay atomic across serverless instances.
// ---------------------------------------------------------------------------
const ROTATE_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 'missing' end
local fam = cjson.decode(raw)
if fam.revoked then return 'revoked' end
if fam.absoluteExp <= tonumber(ARGV[3]) then return 'expired' end
if fam.current ~= ARGV[1] then
  fam.revoked = true
  redis.call('SET', KEYS[1], cjson.encode(fam), 'KEEPTTL')
  return 'reuse'
end
fam.current = ARGV[2]
fam.generation = (fam.generation or 0) + 1
if ARGV[4] and ARGV[4] ~= '' then fam.scope = ARGV[4] end
redis.call('SET', KEYS[1], cjson.encode(fam), 'KEEPTTL')
return 'ok'`;

const INCR_LUA = `
local n = redis.call('INCRBY', KEYS[1], tonumber(ARGV[2]))
if n == tonumber(ARGV[2]) then redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1])) end
return n`;

export class UpstashStore {
  kind = "upstash";
  #url;
  #token;
  #fetch;
  #prefix;
  constructor({ url, token, fetchImpl, prefix = "qmcp:" }) {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      throw new StoreError("Upstash REST URL invalide");
    }
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
    if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && loopback)) {
      throw new StoreError("Upstash REST URL doit être https (http loopback accepté)");
    }
    if (!token || typeof token !== "string") throw new StoreError("Upstash REST token manquant");
    this.#url = url.replace(/\/$/, "");
    this.#token = token;
    this.#fetch = fetchImpl ?? globalThis.fetch;
    this.#prefix = prefix;
  }
  async #command(...args) {
    let res;
    try {
      res = await this.#fetch(this.#url, {
        method: "POST",
        headers: { authorization: `Bearer ${this.#token}`, "content-type": "application/json" },
        body: JSON.stringify(args),
        signal: AbortSignal.timeout(5_000),
      });
    } catch {
      throw new StoreError("Upstash REST injoignable");
    }
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || "error" in data) {
      throw new StoreError(`Upstash REST erreur (HTTP ${res.status})`);
    }
    return data.result;
  }
  #key(key) {
    return this.#prefix + key;
  }
  async get(key) {
    const raw = await this.#command("GET", this.#key(key));
    if (raw === null || raw === undefined) return null;
    try {
      return JSON.parse(raw);
    } catch {
      throw new StoreError("Upstash: valeur illisible");
    }
  }
  async set(key, value, ttlSec) {
    await this.#command("SET", this.#key(key), JSON.stringify(value), "EX", ttl(ttlSec));
  }
  async setIfAbsent(key, value, ttlSec) {
    const result = await this.#command("SET", this.#key(key), JSON.stringify(value), "EX", ttl(ttlSec), "NX");
    return result === "OK";
  }
  async delete(key) {
    await this.#command("DEL", this.#key(key));
  }
  async consume(key) {
    const raw = await this.#command("GETDEL", this.#key(key));
    if (raw === null || raw === undefined) return null;
    try {
      return JSON.parse(raw);
    } catch {
      throw new StoreError("Upstash: valeur illisible");
    }
  }
  async rotateFamily(key, presentedHash, newHash, atSec, newScope) {
    const status = await this.#command("EVAL", ROTATE_LUA, 1, this.#key(key), presentedHash, newHash, atSec, newScope ?? "");
    if (!["ok", "missing", "revoked", "expired", "reuse"].includes(status)) {
      throw new StoreError("Upstash: rotation illisible");
    }
    return { status };
  }
  async incr(key, ttlSec, amount = 1) {
    const n = await this.#command("EVAL", INCR_LUA, 1, this.#key(key), ttl(ttlSec), amount);
    return Number(n);
  }
}

const DEFAULT_FILE = join(dirname(fileURLToPath(import.meta.url)), "..", "data", "oauth-store.json");

/**
 * Pick the store backend from options/env. Throws StoreError on an explicit
 * but invalid configuration (fail closed); the app surfaces it as 500.
 */
export function createStore(options = {}, envArg = process.env) {
  if (options.store) return options.store;
  const env = options.env ?? envArg;
  const now = options.now ?? (() => Date.now());
  const mode = options.storeMode ?? env.QUANTUM_MCP_STORE ?? null;
  if (mode && !["file", "upstash", "memory"].includes(mode)) {
    throw new StoreError(`QUANTUM_MCP_STORE inconnu: ${mode} (file|upstash|memory)`);
  }
  const clean = (v) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const upstashUrl = options.upstash?.url ?? clean(env.UPSTASH_REDIS_REST_URL) ?? clean(env.KV_REST_API_URL);
  const upstashToken = options.upstash?.token ?? clean(env.UPSTASH_REDIS_REST_TOKEN) ?? clean(env.KV_REST_API_TOKEN);
  // Half-configured Upstash (e.g. URL set on Vercel preview, token only on
  // production) must never silently degrade to an ephemeral /tmp file:
  // revocation would then hold per instance only. An explicit file/memory
  // mode is the operator opting out, stray Upstash vars are then ignored.
  if (mode === null && Boolean(upstashUrl) !== Boolean(upstashToken)) {
    throw new StoreError(
      "Upstash à moitié configuré: UPSTASH_REDIS_REST_URL et UPSTASH_REDIS_REST_TOKEN " +
      "(ou KV_REST_API_URL/KV_REST_API_TOKEN) doivent être posés ensemble, sinon le store " +
      "retomberait sur un fichier éphémère par instance",
    );
  }
  if (mode === "upstash" || options.upstash || (mode === null && upstashUrl && upstashToken)) {
    if (!upstashUrl || !upstashToken) {
      throw new StoreError("Upstash demandé mais UPSTASH_REDIS_REST_URL/TOKEN manquants");
    }
    return new UpstashStore({
      url: upstashUrl,
      token: upstashToken,
      fetchImpl: options.storeFetchImpl ?? options.upstash?.fetchImpl,
      prefix: options.storePrefix ?? env.QUANTUM_MCP_STORE_PREFIX ?? "qmcp:",
    });
  }
  const allowEphemeral = options.allowEphemeralStore ?? env.QUANTUM_MCP_ALLOW_EPHEMERAL_STORE === "1";
  const ephemeralRefused = (why) => {
    if (!allowEphemeral) {
      throw new StoreError(
        `Store éphémère refusé en production (${why}): configure Upstash ` +
        "(UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN) pour que révocation et " +
        "usage unique survivent aux redéploiements, ou pose " +
        "QUANTUM_MCP_ALLOW_EPHEMERAL_STORE=1 en connaissance de cause",
      );
    }
  };
  // Serverless production has no persistent disk: /tmp is per instance, so
  // a revoke landing on one instance would not hold on another.
  if (env.VERCEL_ENV === "production") ephemeralRefused("Vercel production sans Upstash");
  if (mode === "memory") {
    if (env.NODE_ENV === "production") ephemeralRefused("QUANTUM_MCP_STORE=memory");
    return new MemoryStore(now);
  }
  if (!options.storeFile && options.storeMemory) return new MemoryStore(now);
  const explicitFile = options.storeFile ?? clean(env.QUANTUM_MCP_STORE_FILE);
  // Render's default disk is wiped on redeploy; an explicit store file is
  // trusted as a mounted persistent disk, the default path is not.
  if (env.RENDER && !explicitFile) ephemeralRefused("Render sans Upstash ni QUANTUM_MCP_STORE_FILE persistant");
  const file = explicitFile ?? (env.VERCEL ? "/tmp/quantum-mcp-store.json" : DEFAULT_FILE);
  if (env.NODE_ENV === "production" && (file === "/tmp" || file.startsWith("/tmp/"))) {
    ephemeralRefused(`fichier store dans /tmp: ${file}`);
  }
  return new FileStore(file, now);
}

export { nowSec as storeNowSec };
