/**
 * Fixed-window rate limiter, keyed by caller (subject or IP).
 * No timers are kept running: expired windows are pruned lazily.
 */
export class RateLimiter {
  #windowMs;
  #max;
  #now;
  #buckets = new Map();

  constructor({ windowMs = 60_000, max = 120, now = () => Date.now() } = {}) {
    if (!Number.isFinite(windowMs) || windowMs <= 0) {
      throw new TypeError("rateLimit.windowMs must be a positive number");
    }
    if (!Number.isInteger(max) || max < 1) {
      throw new TypeError("rateLimit.max must be a positive integer");
    }
    this.#windowMs = windowMs;
    this.#max = max;
    this.#now = now;
  }

  /**
   * Consume one slot for `key`.
   * @returns {{allowed:boolean, limit:number, remaining:number,
   *            resetAt:number, retryAfterMs:number}}
   */
  check(key) {
    const now = this.#now();
    let bucket = this.#buckets.get(key);
    if (!bucket || now >= bucket.resetAt) {
      bucket = { count: 0, resetAt: now + this.#windowMs };
      this.#buckets.set(key, bucket);
      this.#prune(now);
    }
    bucket.count += 1;
    const allowed = bucket.count <= this.#max;
    return {
      allowed,
      limit: this.#max,
      remaining: Math.max(0, this.#max - bucket.count),
      resetAt: bucket.resetAt,
      retryAfterMs: allowed ? 0 : Math.max(0, bucket.resetAt - now),
    };
  }

  #prune(now) {
    // Opportunistic cleanup so a long-lived process does not accumulate
    // one bucket per IP forever.
    if (this.#buckets.size < 1024) return;
    for (const [key, bucket] of this.#buckets) {
      if (now >= bucket.resetAt) this.#buckets.delete(key);
    }
  }

  reset() {
    this.#buckets.clear();
  }
}
