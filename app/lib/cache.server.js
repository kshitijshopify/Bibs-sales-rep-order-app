// In-memory cache with a time limit (one Render instance, so no shared store needed).
// Two requests for the same key while it loads share one load.

export function createTtlCache({ ttlMs, maxEntries = 200, now = () => Date.now() }) {
  const entries = new Map(); // key -> { value, expires }
  const loading = new Map(); // key -> Promise

  function prune() {
    const time = now();
    for (const [key, entry] of entries) if (entry.expires <= time) entries.delete(key);
    while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
  }

  return {
    get(key) {
      const entry = entries.get(key);
      if (!entry) return undefined;
      if (entry.expires <= now()) {
        entries.delete(key);
        return undefined;
      }
      return entry.value;
    },
    set(key, value) {
      if (ttlMs <= 0) return;
      entries.delete(key);
      entries.set(key, { value, expires: now() + ttlMs });
      prune();
    },
    delete(key) {
      entries.delete(key);
    },
    clear() {
      entries.clear();
    },
    get size() {
      return entries.size;
    },
    /** Cached value, or `load()` (stored on success). `force` skips the cached value. */
    async wrap(key, load, { force = false } = {}) {
      if (!force) {
        const cached = this.get(key);
        if (cached !== undefined) return cached;
      }
      if (loading.has(key)) return loading.get(key);
      const promise = (async () => {
        try {
          const value = await load();
          this.set(key, value);
          return value;
        } finally {
          loading.delete(key);
        }
      })();
      loading.set(key, promise);
      return promise;
    },
  };
}
