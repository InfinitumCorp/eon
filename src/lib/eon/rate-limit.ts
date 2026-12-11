/**
 * Fixed-window request limiter for the Worker's API routes.
 *
 * Each key (a client address before sign-in, a verified person after it) gets
 * `limit` requests per `windowMs`. The map is bounded: when it is full, windows
 * that have already closed are dropped first, then the oldest key. A limiter
 * lives in one isolate, so it is a guard against floods and runaway clients,
 * not a global quota. Production also needs a Cloudflare Rate Limiting rule
 * on /api/* (see docs/PROGRESS.md, Ship checklist).
 */
export type RateDecision = { ok: true; remaining: number } | { ok: false; retryAfterSec: number };

export class FixedWindowLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly now: () => number;
  private readonly maxKeys: number;

  constructor(limit: number, windowMs: number, now: () => number = Date.now, maxKeys = 10_000) {
    if (!Number.isInteger(limit) || limit < 1) throw new RangeError("limit must be a positive integer");
    if (!Number.isInteger(windowMs) || windowMs < 1) throw new RangeError("windowMs must be a positive integer");
    if (!Number.isInteger(maxKeys) || maxKeys < 1) throw new RangeError("maxKeys must be a positive integer");
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
    this.maxKeys = maxKeys;
  }

  /** Count one request for `key` and say whether it may proceed. */
  take(key: string): RateDecision {
    const t = this.now();
    let w = this.windows.get(key);
    if (!w || t - w.start >= this.windowMs) {
      if (!w && this.windows.size >= this.maxKeys) this.evict(t);
      // Re-insert so the map's order is recency: the first key is always the least recently used one.
      this.windows.delete(key);
      w = { start: t, count: 0 };
      this.windows.set(key, w);
    }
    w.count += 1;
    if (w.count > this.limit) {
      return { ok: false, retryAfterSec: Math.max(1, Math.ceil((w.start + this.windowMs - t) / 1000)) };
    }
    return { ok: true, remaining: this.limit - w.count };
  }

  /** Number of keys currently held. Exposed for tests. */
  get size(): number {
    return this.windows.size;
  }

  private evict(t: number): void {
    for (const [key, w] of this.windows) {
      if (t - w.start >= this.windowMs) this.windows.delete(key);
    }
    if (this.windows.size >= this.maxKeys) {
      const oldest = this.windows.keys().next().value;
      if (oldest !== undefined) this.windows.delete(oldest);
    }
  }
}
