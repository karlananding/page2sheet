/**
 * Tiny in-memory TTL cache (per server process). Used for per-domain lookups
 * that are slow and stable for a while: RDAP domain age, Google grounding
 * redirect targets, whole legitimacy-check results, the sheet's header row.
 */
export class TtlCache<V> {
  private readonly store = new Map<string, { value: V; expires: number }>();

  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries = 500
  ) {}

  get(key: string): V | undefined {
    const hit = this.store.get(key);
    if (!hit) return undefined;
    if (hit.expires <= Date.now()) {
      this.store.delete(key);
      return undefined;
    }
    return hit.value;
  }

  set(key: string, value: V, ttlMs = this.ttlMs): void {
    if (this.store.size >= this.maxEntries && !this.store.has(key)) {
      // Drop the oldest entry (Map keeps insertion order).
      const oldest = this.store.keys().next().value;
      if (oldest !== undefined) this.store.delete(oldest);
    }
    this.store.set(key, { value, expires: Date.now() + ttlMs });
  }

  delete(key: string): void {
    this.store.delete(key);
  }

  /**
   * Cached value, or compute it once: concurrent callers for the same key
   * share one in-flight promise. Failures are not cached.
   */
  async getOrCompute(key: string, compute: () => Promise<V>, ttlMs = this.ttlMs): Promise<V> {
    const hit = this.get(key);
    if (hit !== undefined) return hit;
    const pending = this.inflight.get(key);
    if (pending) return pending;
    const p = compute()
      .then((value) => {
        this.set(key, value, ttlMs);
        return value;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  private readonly inflight = new Map<string, Promise<V>>();
}

export const HOUR_MS = 60 * 60 * 1000;
