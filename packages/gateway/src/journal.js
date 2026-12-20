/**
 * In-memory audit journal (ring buffer).
 *
 * Entries intentionally never contain tool arguments, tokens or headers:
 * only who did what, when, and how it ended.
 */
export class Journal {
  #entries = [];
  #maxEntries;
  #onEntry;

  constructor({ maxEntries = 1000, onEntry = null } = {}) {
    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      throw new TypeError("journal maxEntries must be a positive integer");
    }
    if (onEntry != null && typeof onEntry !== "function") {
      throw new TypeError("journal onEntry must be a function");
    }
    this.#maxEntries = maxEntries;
    this.#onEntry = onEntry;
  }

  record(entry) {
    const stored = Object.freeze({
      at: new Date().toISOString(),
      ...entry,
    });
    this.#entries.push(stored);
    if (this.#entries.length > this.#maxEntries) {
      this.#entries.splice(0, this.#entries.length - this.#maxEntries);
    }
    if (this.#onEntry) {
      try {
        this.#onEntry(stored);
      } catch {
        // A broken journal sink must never break request handling.
      }
    }
    return stored;
  }

  /** Copy of the current entries, oldest first. */
  entries() {
    return [...this.#entries];
  }

  get size() {
    return this.#entries.length;
  }

  clear() {
    this.#entries.length = 0;
  }
}
