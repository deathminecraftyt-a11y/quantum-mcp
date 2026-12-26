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
// Every backend exposes the same async KV interface with atomic consume,
// atomic refresh-family rotation, and atomic compare-and-swap (`cas`, plus
// the bounded-retry `updateStoreValue` helper built on it) so read-modify-
// write callers never resurrect a revoked record by rewriting a stale copy.
// Every backend also exposes `health()`: a real round-trip (Upstash PING,
// file load under lock) returning only {ok, kind, durability, latencyMs} —
// never a URL, token, or filesystem path. Values are small JSON objects;
// keys are hashes computed by the app, never raw tokens. Values are cloned
// through JSON on every backend, so mutating a returned object never mutates
// the store. A backend failure throws: callers must fail closed, never fall
// back to stateless acceptance.
//
// Resilient fallback (owner-approved 2026-12-26, after the free-tier
// Upstash quota blocked OAuth registration entirely): when the Upstash
// backend fails with a transport/quota error, ResilientStore switches to
// a per-instance in-memory store behind a ~60 s circuit breaker, so DCR,
// authorize, token and refresh keep working in degraded mode. Signed
// client IDs/codes/tokens, PKCE, scopes and consent are unchanged; only
// the state that lived in Redis (rate counters, single-use marks, refresh
// families, revocations) becomes per-instance during the outage, with the
// documented limits that follow (a step landing on another instance may
// need a retry, revocations recorded before the outage are invisible
// until Upstash returns). Corrupt values never fall back. Kill switch:
// QUANTUM_MCP_STORE_FALLBACK=0 restores strict fail-closed behaviour.
import { realpathSync } from "node:fs";
import { mkdir, open, readFile, rename, stat, unlink, utimes } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

export class StoreError extends Error {
  constructor(message, { code } = {}) {
    super(message);
    this.name = "StoreError";
    // "store_unavailable" marks a transport/quota failure of the shared
    // backend (the only failure the resilient fallback may absorb).
    // Corrupt/unreadable values and validation errors carry no code and
    // always fail closed.
    if (code) this.code = code;
  }
}

const ttl = (sec) => Math.max(1, Math.ceil(Number(sec) || 1));
const nowSec = () => Math.floor(Date.now() / 1000);

/** JSON-encode a value or fail closed: undefined/circular/BigInt/non-finite
 *  numbers would otherwise be silently dropped or turned into null by some
 *  backends and stored verbatim by others. */
function encodeValue(value) {
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new StoreError("store: valeur non finie refusée");
  }
  let raw;
  try {
    raw = JSON.stringify(value);
  } catch {
    throw new StoreError("store: valeur non sérialisable en JSON");
  }
  if (raw === undefined) throw new StoreError("store: valeur non sérialisable en JSON");
  return raw;
}
const cloneValue = (value) => (value === null ? null : JSON.parse(encodeValue(value)));

/** Canonical JSON (sorted keys) for deep-equality of stored values. */
function canonical(value) {
  if (value === null || typeof value !== "object") return encodeValue(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
}
const deepEqual = (a, b) => canonical(a) === canonical(b);

/** Shared `cas` argument validation. expected=null means "must be absent",
 *  value=null means "delete"; creating a key requires an explicit TTL so no
 *  immortal revocation/device record can be written by accident. */
function checkCasArgs(expected, value, ttlSec) {
  if (expected === null && value === null) throw new StoreError("store cas: expected et value tous deux null");
  if (expected === null && !(Number(ttlSec) > 0)) throw new StoreError("store cas: ttlSec requis pour créer une clé");
  if (value !== null) encodeValue(value);
  if (expected !== null) encodeValue(expected);
}

/** True for paths that live on an ephemeral tmp filesystem, including
 *  /var/tmp, relative tmp/, $TMPDIR, and symlinks resolving into tmp.
 *  Resolution is best-effort: a non-existent path resolves via its parent. */
function isTmpPath(file, env = {}) {
  const candidates = new Set(["/tmp", "/var/tmp"]);
  const tmpdir = typeof env.TMPDIR === "string" && env.TMPDIR.trim() ? env.TMPDIR.trim() : null;
  if (tmpdir) candidates.add(resolve(tmpdir));
  const normalized = String(file).replace(/\\/g, "/");
  if (normalized === "tmp" || normalized.startsWith("tmp/") || normalized.startsWith("./tmp/")) return true;
  let absolute = resolve(normalized);
  try {
    absolute = realpathSync(absolute);
  } catch {
    try {
      absolute = join(realpathSync(dirname(absolute)), basename(absolute));
    } catch { /* keep the lexical path */ }
  }
  for (const base of candidates) {
    if (absolute === base || absolute.startsWith(`${base}/`)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// In-memory backend (explicit opt-in only).
// ---------------------------------------------------------------------------
export class MemoryStore {
  kind = "memory";
  durability = "ephemeral";
  #map = new Map(); // key -> {value, exp} (exp Infinity = persistent)
  #locks = new Map(); // key -> {lockId, expMs}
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
  #sweepExpired() {
    if (this.#map.size < 4096) return;
    const at = Math.floor(this.#now() / 1000);
    for (const [key, entry] of this.#map) if (entry.exp <= at) this.#map.delete(key);
  }
  async get(key) {
    const entry = this.#live(key);
    return entry ? cloneValue(entry.value) : null;
  }
  async getMany(keys) {
    return keys.map((key) => {
      const entry = this.#live(key);
      return entry ? cloneValue(entry.value) : null;
    });
  }
  async set(key, value, ttlSec) {
    this.#sweepExpired();
    const exp = ttlSec === null ? Infinity : Math.floor(this.#now() / 1000) + ttl(ttlSec);
    this.#map.set(key, { value: cloneValue(value), exp });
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
    return cloneValue(entry.value);
  }
  /** Atomic compare-and-swap. Synchronous body: no await between the
   *  comparison and the write, so concurrent callers cannot interleave.
   *  ttlSec omitted on replace keeps the existing expiry. */
  async cas(key, expected, value, ttlSec) {
    checkCasArgs(expected, value, ttlSec);
    const entry = this.#live(key);
    if (expected === null ? entry !== null : !entry || !deepEqual(entry.value, expected)) return false;
    if (value === null) {
      this.#map.delete(key);
      return true;
    }
    const exp = Number(ttlSec) > 0
      ? Math.floor(this.#now() / 1000) + ttl(ttlSec)
      : entry.exp;
    this.#map.set(key, { value: cloneValue(value), exp });
    return true;
  }
  async casGeneration(key, expectedGeneration, value, ttlSec) {
    const entry = this.#live(key);
    if (!entry) return { status: "missing" };
    if (entry.value?.generation !== expectedGeneration) {
      return { status: "conflict", generation: entry.value?.generation };
    }
    const exp = ttlSec === null ? Infinity
      : Number(ttlSec) > 0 ? Math.floor(this.#now() / 1000) + ttl(ttlSec) : entry.exp;
    this.#map.set(key, { value: cloneValue(value), exp });
    return { status: "ok", generation: value.generation };
  }
  async acquireLock(key, ttlMs) {
    const current = this.#locks.get(key);
    if (current && current.expMs > this.#now()) return null;
    const lockId = randomUUID();
    this.#locks.set(key, { lockId, expMs: this.#now() + Math.max(1000, Math.floor(ttlMs) || 1000) });
    return lockId;
  }
  async releaseLock(key, lockId) {
    if (this.#locks.get(key)?.lockId !== lockId) return false;
    this.#locks.delete(key);
    return true;
  }
  async rotateFamily(key, presentedHash, newHash, atSec, newScope) {
    const entry = this.#live(key);
    if (!entry) return { status: "missing" };
    const family = entry.value;
    if (family.revoked) return { status: "revoked", family: cloneValue(family) };
    if (family.absoluteExp <= atSec) return { status: "expired", family: cloneValue(family) };
    if (family.current !== presentedHash) {
      family.revoked = true;
      return { status: "reuse", family: cloneValue(family) };
    }
    family.current = newHash;
    family.generation = (family.generation ?? 0) + 1;
    if (newScope) family.scope = newScope;
    return { status: "ok", family: cloneValue(family) };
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
  async health() {
    return { ok: true, kind: this.kind, durability: this.durability, latencyMs: 0 };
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
  /** "ephemeral" under tmp; otherwise "file" — a plain file whose mount
   *  persistence (e.g. a Render disk) the code cannot prove. Never "shared". */
  get durability() {
    return isTmpPath(this.#path, process.env) ? "ephemeral" : "file";
  }
  async #acquireLock() {
    const lockPath = `${this.#path}.lock`;
    await mkdir(dirname(this.#path), { recursive: true, mode: 0o700 });
    const deadline = Date.now() + 5_000;
    for (;;) {
      try {
        const handle = await open(lockPath, "wx", 0o600);
        // Owner token: release only ever unlinks our own lock, and a
        // heartbeat keeps a slow-but-legit operation from looking stale.
        const owner = `${process.pid}:${randomUUID()}`;
        await handle.writeFile(owner);
        await handle.close();
        const heartbeat = setInterval(() => {
          const at = new Date();
          utimes(lockPath, at, at).catch(() => {});
        }, 3_000);
        heartbeat.unref?.();
        return async () => {
          clearInterval(heartbeat);
          const current = await readFile(lockPath, "utf8").catch(() => null);
          if (current === owner) await unlink(lockPath).catch(() => {});
        };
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
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)
      || typeof parsed.entries !== "object" || parsed.entries === null || Array.isArray(parsed.entries)) {
      throw new StoreError("store file corrupt (refusing to reset revocations)");
    }
    const at = Math.floor(this.#now() / 1000);
    for (const [key, entry] of Object.entries(parsed.entries)) {
      // A malformed entry is corruption, not expiry: silently dropping it
      // could un-revoke a family. Only a well-formed past exp expires.
      if (!entry || typeof entry !== "object" || !("value" in entry)
        || !(entry.exp === null || (typeof entry.exp === "number" && Number.isFinite(entry.exp)))) {
        throw new StoreError("store file corrupt (refusing to reset revocations)");
      }
      if (typeof entry.exp === "number" && entry.exp <= at) delete parsed.entries[key];
    }
    return parsed.entries;
  }
  async #save(entries) {
    const tmp = `${this.#path}.${process.pid}.${randomUUID()}.tmp`;
    try {
      const handle = await open(tmp, "wx", 0o600);
      try {
        await handle.writeFile(JSON.stringify({ version: 1, entries }));
        await handle.sync(); // durable before the rename publishes it
      } finally {
        await handle.close();
      }
      await rename(tmp, this.#path);
    } catch (err) {
      await unlink(tmp).catch(() => {});
      if (err instanceof StoreError) throw err;
      throw new StoreError(`store file write failed: ${err?.code ?? "io"}`);
    }
    // Best-effort directory fsync so the rename itself survives a crash;
    // some filesystems refuse it, the file content is already synced.
    try {
      const dir = await open(dirname(this.#path), "r");
      try { await dir.sync(); } finally { await dir.close(); }
    } catch { /* documented best effort */ }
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
  async getMany(keys) {
    return this.#transact((entries) => ({
      result: keys.map((key) => entries[key]?.value ?? null), dirty: false,
    }));
  }
  async set(key, value, ttlSec) {
    const exp = ttlSec === null ? null : Math.floor(this.#now() / 1000) + ttl(ttlSec);
    const stored = cloneValue(value);
    return this.#transact((entries) => {
      entries[key] = { value: stored, exp };
      return { result: undefined, dirty: true };
    });
  }
  async setIfAbsent(key, value, ttlSec) {
    const exp = ttlSec === null ? null : Math.floor(this.#now() / 1000) + ttl(ttlSec);
    const stored = cloneValue(value);
    return this.#transact((entries) => {
      if (entries[key]) return { result: false, dirty: false };
      entries[key] = { value: stored, exp };
      return { result: true, dirty: true };
    });
  }
  /** Atomic compare-and-swap under the same lock as every other operation.
   *  ttlSec omitted on replace keeps the existing expiry. */
  async cas(key, expected, value, ttlSec) {
    checkCasArgs(expected, value, ttlSec);
    const stored = value === null ? null : cloneValue(value);
    return this.#transact((entries) => {
      const entry = entries[key];
      if (expected === null ? Boolean(entry) : !entry || !deepEqual(entry.value, expected)) {
        return { result: false, dirty: false };
      }
      if (value === null) {
        delete entries[key];
        return { result: true, dirty: true };
      }
      const exp = Number(ttlSec) > 0
        ? Math.floor(this.#now() / 1000) + ttl(ttlSec)
        : entry.exp;
      entries[key] = { value: stored, exp };
      return { result: true, dirty: true };
    });
  }
  async casGeneration(key, expectedGeneration, value, ttlSec) {
    const stored = cloneValue(value);
    return this.#transact((entries) => {
      const entry = entries[key];
      if (!entry) return { result: { status: "missing" }, dirty: false };
      if (entry.value?.generation !== expectedGeneration) {
        return { result: { status: "conflict", generation: entry.value?.generation }, dirty: false };
      }
      const exp = ttlSec === null ? null
        : Number(ttlSec) > 0 ? Math.floor(this.#now() / 1000) + ttl(ttlSec) : entry.exp;
      entries[key] = { value: stored, exp };
      return { result: { status: "ok", generation: stored.generation }, dirty: true };
    });
  }
  async acquireLock(key, ttlMs) {
    const lockId = randomUUID();
    const expMs = this.#now() + Math.max(1000, Math.floor(ttlMs) || 1000);
    return this.#transact((entries) => {
      const lockKey = `lock:${key}`;
      const current = entries[lockKey]?.value;
      if (current && current.expMs > this.#now()) return { result: null, dirty: false };
      entries[lockKey] = { value: { lockId, expMs }, exp: Math.ceil(expMs / 1000) };
      return { result: lockId, dirty: true };
    });
  }
  async releaseLock(key, lockId) {
    return this.#transact((entries) => {
      const lockKey = `lock:${key}`;
      if (entries[lockKey]?.value?.lockId !== lockId) return { result: false, dirty: false };
      delete entries[lockKey];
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
  /** Deep health: load + validate the file under lock (a corrupt file is
   *  not healthy). No path or entry count is exposed. */
  async health() {
    const started = Date.now();
    await this.#transact(() => ({ result: undefined, dirty: false }));
    return { ok: true, kind: this.kind, durability: this.durability, latencyMs: Date.now() - started };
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

// Atomic compare-and-swap. ARGV: expected JSON ('' = must be absent),
// new JSON ('' = delete), TTL seconds (0 = keep existing TTL on replace).
// Comparison is deep equality on the decoded JSON, so key order in values
// written before this primitive existed does not matter. Returns 1 on
// success, 0 on mismatch, -1 when the stored value is unreadable (the
// client then fails closed instead of overwriting a possible revocation).
// Note: cjson cannot distinguish [] from {}, so those compare equal here.
const CAS_LUA = `
local function deepEqual(a, b)
  if type(a) ~= type(b) then return false end
  if type(a) ~= 'table' then return a == b end
  for k, v in pairs(a) do if not deepEqual(v, b[k]) then return false end end
  for k, v in pairs(b) do if not deepEqual(v, a[k]) then return false end end
  return true
end
local raw = redis.call('GET', KEYS[1])
if ARGV[1] == '' then
  if raw then return 0 end
else
  if not raw then return 0 end
  local ok, current = pcall(cjson.decode, raw)
  if not ok then return -1 end
  if not deepEqual(current, cjson.decode(ARGV[1])) then return 0 end
end
if ARGV[2] == '' then
  redis.call('DEL', KEYS[1])
  return 1
end
if tonumber(ARGV[3]) > 0 then
  redis.call('SET', KEYS[1], ARGV[2], 'EX', tonumber(ARGV[3]))
elseif raw then
  redis.call('SET', KEYS[1], ARGV[2], 'KEEPTTL')
else
  return -1
end
return 1`;

const CAS_GENERATION_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 'missing' end
local ok, cur = pcall(cjson.decode, raw)
if not ok then return 'corrupt' end
if tonumber(cur.generation) ~= tonumber(ARGV[1]) then
  return 'conflict:' .. tostring(cur.generation)
end
if ARGV[3] == '' then redis.call('SET', KEYS[1], ARGV[2])
elseif tonumber(ARGV[3]) > 0 then redis.call('SET', KEYS[1], ARGV[2], 'EX', tonumber(ARGV[3]))
else redis.call('SET', KEYS[1], ARGV[2], 'KEEPTTL') end
return 'ok'`;

const UNLOCK_LUA = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0`;

export class UpstashStore {
  kind = "upstash";
  durability = "shared";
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
    if (parsed.username || parsed.password) {
      throw new StoreError("Upstash REST URL ne doit pas contenir d'identifiants");
    }
    if (!token || typeof token !== "string" || !token.trim()) throw new StoreError("Upstash REST token manquant");
    this.#url = String(url).trim().replace(/\/+$/, "");
    this.#token = token.trim();
    this.#fetch = fetchImpl ?? globalThis.fetch;
    this.#prefix = prefix;
  }
  async #command(...args) {
    return this.#commandWithTimeout(5_000, ...args);
  }
  async #commandWithTimeout(timeoutMs, ...args) {
    let res;
    try {
      res = await this.#fetch(this.#url, {
        method: "POST",
        headers: { authorization: `Bearer ${this.#token}`, "content-type": "application/json" },
        body: JSON.stringify(args),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new StoreError("Upstash REST injoignable", { code: "store_unavailable" });
    }
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || "error" in data) {
      throw new StoreError(`Upstash REST erreur (HTTP ${res.status})`, { code: "store_unavailable" });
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
  /** One MGET round-trip instead of N parallel GETs (auth hot path). */
  async getMany(keys) {
    if (!keys.length) return [];
    const raw = await this.#command("MGET", ...keys.map((key) => this.#key(key)));
    if (!Array.isArray(raw) || raw.length !== keys.length)
      throw new StoreError("Upstash: MGET illisible");
    return raw.map((value) => {
      if (value === null || value === undefined) return null;
      try {
        return JSON.parse(value);
      } catch {
        throw new StoreError("Upstash: valeur illisible");
      }
    });
  }
  async set(key, value, ttlSec) {
    const args = ttlSec === null
      ? ["SET", this.#key(key), encodeValue(value)]
      : ["SET", this.#key(key), encodeValue(value), "EX", ttl(ttlSec)];
    const result = await this.#command(...args);
    if (result !== "OK") throw new StoreError("Upstash: écriture illisible");
  }
  async setIfAbsent(key, value, ttlSec) {
    const args = ttlSec === null
      ? ["SET", this.#key(key), encodeValue(value), "NX"]
      : ["SET", this.#key(key), encodeValue(value), "EX", ttl(ttlSec), "NX"];
    const result = await this.#command(...args);
    if (result === "OK") return true;
    if (result === null) return false;
    throw new StoreError("Upstash: écriture illisible");
  }
  /** Atomic compare-and-swap (Lua, see CAS_LUA). ttlSec omitted on replace
   *  keeps the existing TTL; creating a key requires ttlSec. */
  async cas(key, expected, value, ttlSec) {
    checkCasArgs(expected, value, ttlSec);
    const result = await this.#command(
      "EVAL", CAS_LUA, 1, this.#key(key),
      expected === null ? "" : encodeValue(expected),
      value === null ? "" : encodeValue(value),
      Number(ttlSec) > 0 ? ttl(ttlSec) : 0,
    );
    if (result === 1) return true;
    if (result === 0) return false;
    throw new StoreError("Upstash: cas illisible ou valeur stockée corrompue");
  }
  async casGeneration(key, expectedGeneration, value, ttlSec) {
    const status = await this.#command(
      "EVAL", CAS_GENERATION_LUA, 1, this.#key(key),
      expectedGeneration, encodeValue(value),
      ttlSec === null ? "" : Number(ttlSec) > 0 ? ttl(ttlSec) : 0,
    );
    if (status === "ok") return { status, generation: value.generation };
    if (status === "missing") return { status };
    const m = /^conflict:(\d+)$/.exec(String(status));
    if (m) return { status: "conflict", generation: Number(m[1]) };
    throw new StoreError("Upstash: CAS génération illisible ou valeur corrompue");
  }
  async acquireLock(key, ttlMs) {
    const lockId = randomUUID();
    const result = await this.#command(
      "SET", this.#key(key), lockId, "NX", "PX",
      Math.max(1000, Math.floor(ttlMs) || 1000),
    );
    if (result === "OK") return lockId;
    if (result === null) return null;
    throw new StoreError("Upstash: verrou illisible");
  }
  async releaseLock(key, lockId) {
    const result = Number(await this.#command("EVAL", UNLOCK_LUA, 1, this.#key(key), lockId));
    if (![0, 1].includes(result)) throw new StoreError("Upstash: libération verrou illisible");
    return result === 1;
  }
  async delete(key) {
    const result = await this.#command("DEL", this.#key(key));
    if (typeof result !== "number") throw new StoreError("Upstash: suppression illisible");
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
    const n = Number(await this.#command("EVAL", INCR_LUA, 1, this.#key(key), ttl(ttlSec), amount));
    if (!Number.isFinite(n)) throw new StoreError("Upstash: compteur illisible");
    return n;
  }
  /** Deep health: a real PING round-trip with a short timeout. The result
   *  carries no URL, token, or prefix. Throws StoreError when unreachable;
   *  use storeHealth() for a non-throwing, cached variant. */
  async health({ timeoutMs = 2_000 } = {}) {
    const started = Date.now();
    const bounded = Math.min(5_000, Math.max(100, Number(timeoutMs) || 2_000));
    const result = await this.#commandWithTimeout(bounded, "PING");
    if (result !== "PONG") throw new StoreError("Upstash: ping illisible");
    return { ok: true, kind: this.kind, durability: this.durability, latencyMs: Date.now() - started };
  }
}


// ---------------------------------------------------------------------------
// Resilient wrapper: shared primary (Upstash) + per-instance memory
// fallback behind a circuit breaker. Only transport/quota failures
// (StoreError code "store_unavailable") open the breaker; corrupt values
// and validation errors fail closed exactly as before. While the breaker
// is open, operations go straight to memory (no quota burn retrying a
// dead backend); after breakerMs the next operation probes the primary
// again and success closes the breaker. Fallback state is NOT merged back
// into the primary when it returns: single-use marks, families and
// revocations written during the outage stay per-instance, so a session
// created mid-outage may need to reconnect once Upstash is back. That is
// the documented degraded-mode trade-off; authentication itself (signed
// client IDs/codes/tokens, PKCE, scopes, consent) never depends on it.
// ---------------------------------------------------------------------------
export class ResilientStore {
  #primary;
  #fallback;
  #breakerMs;
  #now;
  #openUntil = 0;
  #probing = null;
  constructor(primary, { fallback, breakerMs = 60_000, now = () => Date.now() } = {}) {
    this.#primary = primary;
    this.#now = now;
    this.#fallback = fallback ?? new MemoryStore(now);
    this.#breakerMs = Math.min(600_000, Math.max(1_000, Math.floor(Number(breakerMs) || 60_000)));
  }
  get kind() {
    return this.#openUntil > this.#now() ? "upstash+memory-fallback" : this.#primary.kind;
  }
  get durability() {
    return this.#openUntil > this.#now() ? "degraded" : this.#primary.durability;
  }
  get fallbackActive() {
    return this.#openUntil > this.#now();
  }
  async #run(op) {
    if (this.#openUntil > this.#now()) return op(this.#fallback);
    try {
      const result = await op(this.#primary);
      this.#openUntil = 0;
      return result;
    } catch (err) {
      if (!(err instanceof StoreError) || err.code !== "store_unavailable") throw err;
      this.#openUntil = this.#now() + this.#breakerMs;
      return op(this.#fallback);
    }
  }
  async get(key) { return this.#run((s) => s.get(key)); }
  async getMany(keys) { return this.#run((s) => s.getMany(keys)); }
  async set(key, value, ttlSec) { encodeValue(value); return this.#run((s) => s.set(key, value, ttlSec)); }
  async setIfAbsent(key, value, ttlSec) { encodeValue(value); return this.#run((s) => s.setIfAbsent(key, value, ttlSec)); }
  async delete(key) { return this.#run((s) => s.delete(key)); }
  async consume(key) { return this.#run((s) => s.consume(key)); }
  async cas(key, expected, value, ttlSec) {
    checkCasArgs(expected, value, ttlSec);
    return this.#run((s) => s.cas(key, expected, value, ttlSec));
  }
  async casGeneration(key, expectedGeneration, value, ttlSec) {
    encodeValue(value);
    return this.#run((s) => s.casGeneration(key, expectedGeneration, value, ttlSec));
  }
  async acquireLock(key, ttlMs) { return this.#run((s) => s.acquireLock(key, ttlMs)); }
  async releaseLock(key, lockId) {
    // A lock taken on the fallback must be released there even if the
    // breaker has since closed, and vice versa: try the active backend,
    // then the other one (release is owner-checked on both).
    const active = this.#openUntil > this.#now() ? this.#fallback : this.#primary;
    const other = active === this.#fallback ? this.#primary : this.#fallback;
    try {
      if (await active.releaseLock(key, lockId)) return true;
    } catch (err) {
      if (!(err instanceof StoreError) || err.code !== "store_unavailable") throw err;
      this.#openUntil = this.#now() + this.#breakerMs;
    }
    if (other === this.#primary && this.#openUntil > this.#now()) return false;
    return other.releaseLock(key, lockId).catch(() => false);
  }
  async rotateFamily(key, presentedHash, newHash, atSec, newScope) {
    return this.#run((s) => s.rotateFamily(key, presentedHash, newHash, atSec, newScope));
  }
  async incr(key, ttlSec, amount = 1) { return this.#run((s) => s.incr(key, ttlSec, amount)); }
  /** Health of the degraded mode: ok when either backend answers, with
   *  kind/durability saying honestly whether we are on the fallback. */
  async health(opts) {
    if (this.#openUntil > this.#now()) {
      const deep = await this.#fallback.health(opts);
      return { ok: deep.ok === true, kind: this.kind, durability: this.durability, latencyMs: deep.latencyMs ?? 0 };
    }
    try {
      const deep = await this.#primary.health(opts);
      return { ok: deep.ok === true, kind: this.kind, durability: this.durability, latencyMs: deep.latencyMs ?? null };
    } catch (err) {
      if (!(err instanceof StoreError) || err.code !== "store_unavailable") throw err;
      this.#openUntil = this.#now() + this.#breakerMs;
      const deep = await this.#fallback.health(opts);
      return { ok: deep.ok === true, kind: this.kind, durability: this.durability, latencyMs: deep.latencyMs ?? 0 };
    }
  }
}

/**
 * Atomic read-modify-write on any backend exposing `cas`, with bounded
 * retries. This is the primitive callers must use instead of get+set when a
 * concurrent writer (revocation, heartbeat, queue dispatch) could otherwise
 * be overwritten by a stale copy.
 *
 * `fn(current)` receives a clone of the current value (null when absent)
 * and returns `{ value, ttlSec? }` to write (value=null deletes), or
 * `undefined` to abort without writing. fn may run several times under
 * contention: it must be pure, with no side effects. ttlSec falls back to
 * options.ttlSec; when neither is given on a replace, the existing expiry
 * is kept. Creating a key requires a TTL (see cas).
 *
 * Fails closed: a store without `cas` throws instead of degrading to a
 * non-atomic get+set, and exhausting retries throws StoreError.
 * Returns { updated, value, attempts }.
 */
export async function updateStoreValue(store, key, fn, { ttlSec, retries = 5 } = {}) {
  if (!store || typeof store.get !== "function" || typeof store.cas !== "function") {
    throw new StoreError("store sans cas: update atomique impossible (refus de dégrader en get+set)");
  }
  const maxAttempts = Math.min(20, Math.max(1, Math.floor(Number(retries) || 5)));
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const current = await store.get(key);
    const decision = await fn(cloneValue(current));
    if (decision === undefined) return { updated: false, value: current, attempts: attempt };
    if (!decision || typeof decision !== "object" || !("value" in decision)) {
      throw new StoreError("updateStoreValue: fn doit retourner {value, ttlSec?} ou undefined");
    }
    const written = await store.cas(key, current, decision.value, decision.ttlSec ?? ttlSec);
    if (written) return { updated: true, value: cloneValue(decision.value), attempts: attempt };
  }
  throw new StoreError("store update: conflit persistant, abandon (fail-closed)");
}

const healthCache = new WeakMap(); // store -> {at, result}
/**
 * Non-throwing deep health for /healthz-style endpoints. Performs the
 * backend's real round-trip (Upstash PING, file load) and returns only
 * { ok, kind, durability, latencyMs, cached } plus a generic
 * error:"store_unavailable" on failure — never a URL, token, path, or
 * server error text. Results are cached per store for cacheMs (default
 * 5s, 0 disables) so a public endpoint cannot be used to hammer Upstash;
 * the trade-off is up to cacheMs of staleness. A store without health()
 * reports ok:false rather than claiming a health it cannot prove.
 */
export async function storeHealth(store, { cacheMs = 5_000, timeoutMs } = {}) {
  if (!store || typeof store.health !== "function") {
    return { ok: false, kind: store?.kind ?? null, durability: store?.durability ?? null, latencyMs: null, cached: false, error: "store_unavailable" };
  }
  const ttlMs = Math.max(0, Number(cacheMs) || 0);
  const hit = healthCache.get(store);
  if (ttlMs > 0 && hit && Date.now() - hit.at < ttlMs) {
    // Singleflight: concurrent callers share one in-flight round-trip.
    const shared = hit.promise ? await hit.promise : hit.result;
    return { ...shared, cached: true };
  }
  const probe = (async () => {
    try {
      const deep = await store.health({ timeoutMs });
      const result = { ok: deep.ok === true, kind: store.kind ?? deep.kind ?? null, durability: store.durability ?? deep.durability ?? null, latencyMs: deep.latencyMs ?? null, cached: false };
      if (!result.ok) result.error = "store_unavailable";
      return result;
    } catch {
      return { ok: false, kind: store.kind ?? null, durability: store.durability ?? null, latencyMs: null, cached: false, error: "store_unavailable" };
    }
  })();
  if (ttlMs > 0) healthCache.set(store, { at: Date.now(), promise: probe });
  const result = await probe;
  if (ttlMs > 0) healthCache.set(store, { at: Date.now(), result });
  return result;
}

const DEFAULT_FILE = join(dirname(fileURLToPath(import.meta.url)), "..", "data", "oauth-store.json");

/**
 * Pick the store backend from options/env. Throws StoreError on an explicit
 * but invalid configuration (fail closed); the app surfaces it as 500.
 */
export function createStore(options = {}, envArg = process.env) {
  const env = options.env ?? envArg;
  const allowEphemeral = options.allowEphemeralStore ?? env.QUANTUM_MCP_ALLOW_EPHEMERAL_STORE === "1";
  // Vercel sets NODE_ENV=production on preview deployments too; an explicit
  // VERCEL_ENV=preview/development is the reliable non-production signal, so
  // the documented preview behaviour (ephemeral /tmp, isolated issuer) is
  // not refused by NODE_ENV alone. Half-configured Upstash still refuses
  // everywhere, preview included.
  const vercelNonProd = env.VERCEL_ENV === "preview" || env.VERCEL_ENV === "development";
  const prodLike = !vercelNonProd && (env.VERCEL_ENV === "production" || env.NODE_ENV === "production");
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
  if (options.store) {
    // An injected in-memory store is a test/embedding choice; on Vercel
    // production it would silently make revocation per-instance.
    if (options.store.kind === "memory" && env.VERCEL_ENV === "production") {
      ephemeralRefused("store mémoire injecté sur Vercel production");
    }
    return options.store;
  }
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
    const upstash = new UpstashStore({
      url: upstashUrl,
      token: upstashToken,
      fetchImpl: options.storeFetchImpl ?? options.upstash?.fetchImpl,
      // Preview gets its own key namespace by default: if preview ever
      // shares the production Upstash database, its families/devices/
      // revocations must not mix with production. Production keeps the
      // historical "qmcp:" prefix — changing it would orphan live
      // revocations. An explicit prefix always wins.
      prefix: options.storePrefix ?? clean(env.QUANTUM_MCP_STORE_PREFIX)
        ?? (env.VERCEL_ENV === "preview" ? "qmcp-preview:" : "qmcp:"),
    });
    // Degraded-mode fallback (see ResilientStore). On by default so an
    // Upstash quota/outage no longer blocks OAuth registration outright;
    // QUANTUM_MCP_STORE_FALLBACK=0 (or options.storeFallback=false)
    // restores strict fail-closed behaviour.
    const fallbackEnabled = options.storeFallback ?? env.QUANTUM_MCP_STORE_FALLBACK !== "0";
    if (!fallbackEnabled) return upstash;
    return new ResilientStore(upstash, {
      breakerMs: options.storeFallbackBreakerMs ?? (Number(env.QUANTUM_MCP_STORE_FALLBACK_BREAKER_MS) || 60_000),
      now,
    });
  }
  // Serverless production has no persistent disk: /tmp is per instance, so
  // a revoke landing on one instance would not hold on another.
  if (env.VERCEL_ENV === "production") ephemeralRefused("Vercel production sans Upstash");
  if (mode === "memory") {
    if (prodLike) ephemeralRefused("QUANTUM_MCP_STORE=memory");
    return new MemoryStore(now);
  }
  if (!options.storeFile && options.storeMemory) {
    if (prodLike) ephemeralRefused("storeMemory");
    return new MemoryStore(now);
  }
  const explicitFile = options.storeFile ?? clean(env.QUANTUM_MCP_STORE_FILE);
  // Render's default disk is wiped on redeploy; an explicit store file is
  // trusted as a mounted persistent disk, the default path is not.
  if (env.RENDER && !explicitFile) ephemeralRefused("Render sans Upstash ni QUANTUM_MCP_STORE_FILE persistant");
  const file = explicitFile ?? (env.VERCEL ? "/tmp/quantum-mcp-store.json" : DEFAULT_FILE);
  if (prodLike && isTmpPath(file, env)) {
    ephemeralRefused("fichier store éphémère (tmp)");
  }
  return new FileStore(file, now);
}

export { nowSec as storeNowSec };
