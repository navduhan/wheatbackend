'use strict';

/**
 * Lightweight in-memory LRU + TTL cache with singleflight promise coalescing.
 */
class LruCache {
  /**
   * @param {object} [options]
   * @param {number} [options.maxSize=500]
   * @param {number} [options.ttlMs=300000]
   */
  constructor({ maxSize = 500, ttlMs = 5 * 60 * 1000 } = {}) {
    this.maxSize = Math.max(1, Number(maxSize) || 500);
    this.ttlMs = Math.max(100, Number(ttlMs) || 5 * 60 * 1000);
    this.store = new Map();
    this.inflight = new Map();
  }

  get(key) {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    // Refresh recency order
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  has(key) {
    return this.get(key) !== undefined;
  }

  set(key, value, customTtlMs) {
    const ttl = customTtlMs != null ? Number(customTtlMs) : this.ttlMs;
    if (this.store.has(key)) {
      this.store.delete(key);
    }
    this.store.set(key, {
      value,
      expiresAt: Date.now() + ttl,
    });
    while (this.store.size > this.maxSize) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey === undefined) break;
      this.store.delete(oldestKey);
    }
    return value;
  }

  delete(key) {
    return this.store.delete(key);
  }

  clear() {
    this.store.clear();
    this.inflight.clear();
  }

  get size() {
    return this.store.size;
  }

  /**
   * Return cached value if fresh; otherwise run `computeFn` once per concurrent key.
   */
  async getOrCompute(key, computeFn, customTtlMs) {
    const cached = this.get(key);
    if (cached !== undefined) {
      return cached;
    }
    if (this.inflight.has(key)) {
      return this.inflight.get(key);
    }
    const promise = (async () => {
      try {
        const value = await computeFn();
        this.set(key, value, customTtlMs);
        return value;
      } finally {
        this.inflight.delete(key);
      }
    })();
    this.inflight.set(key, promise);
    return promise;
  }
}

module.exports = {
  LruCache,
};
