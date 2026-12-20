// Fixed-window rate limiting.
//
// Counters live in process memory by default (per instance). When the OAuth
// store is Upstash, counters go through it instead, so limits hold across
// serverless instances. Keys are pre-hashed by the caller (no raw IP/e-mail
// in the store). The memory map is bounded and pruned so a flood of distinct
// keys cannot grow it without limit.

const MAX_KEYS = 10_000;

export class RateLimiter {
  #store; // Upstash store or null (memory)
  #now;
  #map = new Map(); // key -> {count, resetAtMs}

  constructor({ store = null, now = () => Date.now() } = {}) {
    this.#store = store?.kind === "upstash" ? store : null;
    this.#now = now;
  }

  #windowKey(key, windowSec) {
    const bucket = Math.floor(this.#now() / 1000 / windowSec);
    return { bucketKey: `rl:${windowSec}:${bucket}:${key}`, retryAfter: windowSec - (Math.floor(this.#now() / 1000) % windowSec) };
  }

  #prune() {
    if (this.#map.size < MAX_KEYS) return;
    const at = this.#now();
    for (const [key, entry] of this.#map) {
      if (entry.resetAtMs <= at) this.#map.delete(key);
    }
    // Still full of live keys: evict oldest-inserted first.
    while (this.#map.size >= MAX_KEYS) {
      const oldest = this.#map.keys().next().value;
      if (oldest === undefined) break;
      this.#map.delete(oldest);
    }
  }

  /**
   * Record `cost` hits against `key`. Returns {allowed, retryAfterSec, count}.
   * A hit that exceeds the limit is still counted (no free probing).
   */
  async hit(key, { limit, windowSec, cost = 1 }) {
    const { bucketKey, retryAfter } = this.#windowKey(key, windowSec);
    let count;
    if (this.#store) {
      count = await this.#store.incr(bucketKey, retryAfter, cost);
    } else {
      this.#prune();
      const at = this.#now();
      let entry = this.#map.get(bucketKey);
      if (!entry || entry.resetAtMs <= at) {
        entry = { count: 0, resetAtMs: at + retryAfter * 1000 };
        this.#map.set(bucketKey, entry);
      }
      entry.count += cost;
      count = entry.count;
    }
    return { allowed: count <= limit, retryAfterSec: retryAfter, count };
  }

  /** Current count without recording (e.g. login-failure lockout check). */
  async peek(key, { windowSec }) {
    const { bucketKey, retryAfter } = this.#windowKey(key, windowSec);
    if (this.#store) {
      const value = await this.#store.get(bucketKey);
      return { count: Number(value) || 0, retryAfterSec: retryAfter };
    }
    const entry = this.#map.get(bucketKey);
    if (!entry || entry.resetAtMs <= this.#now()) return { count: 0, retryAfterSec: retryAfter };
    return { count: entry.count, retryAfterSec: retryAfter };
  }
}

/** Default limits. Every dimension is per hashed identifier (IP, account…). */
export const DEFAULT_RATE_LIMITS = {
  register: { limit: 20, windowSec: 3600 }, // per IP
  authorizeGet: { limit: 120, windowSec: 600 }, // per IP
  bridgeCallback: { limit: 60, windowSec: 600 }, // per IP
  token: { limit: 120, windowSec: 600 }, // per IP
  tokenFailure: { limit: 30, windowSec: 600 }, // per IP
  revoke: { limit: 60, windowSec: 600 }, // per IP
  mcp: { limit: 300, windowSec: 60 }, // per IP+account+client, batch counts per message
  mcpToolCall: { limit: 120, windowSec: 60 }, // per IP+account+client
  mcpNotification: { limit: 60, windowSec: 60 }, // per IP+account+client
};

export const MAX_BATCH = 20;
