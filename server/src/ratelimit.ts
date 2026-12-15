import type { Request, Response, NextFunction, RequestHandler } from "express";

/**
 * Small, dependency-free, in-memory rate limiting for the public demo (one process, so no shared store is needed).
 * Fixed windows per key (the client IP): cheap and predictable. Expired entries are swept as requests arrive and the
 * table is capped, so memory stays bounded however many addresses show up.
 */
export type RateLimitRule = { limit: number; windowMs: number };
export type HitResult = { ok: true } | { ok: false; retryAfterSec: number };

export class FixedWindowLimiter {
  private readonly entries = new Map<string, { start: number; count: number }>();
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly now: () => number;
  private readonly maxKeys: number;
  private lastSweep: number;

  constructor(opts: RateLimitRule & { now?: () => number; maxKeys?: number }) {
    this.limit = opts.limit;
    this.windowMs = opts.windowMs;
    this.now = opts.now ?? Date.now;
    this.maxKeys = opts.maxKeys ?? 10_000;
    this.lastSweep = this.now();
  }

  /** Number of keys currently tracked. */
  get size(): number {
    return this.entries.size;
  }

  /** Counts one request for `key`; refused requests are not counted. */
  hit(key: string): HitResult {
    const t = this.now();
    if (t - this.lastSweep >= this.windowMs) this.sweep(t);
    let e = this.entries.get(key);
    if (e && t - e.start >= this.windowMs) {
      this.entries.delete(key);
      e = undefined;
    }
    if (!e) {
      if (this.entries.size >= this.maxKeys) this.sweep(t);
      // Still full of live windows (a flood of distinct addresses): start over instead of growing. Fails open, stays bounded.
      if (this.entries.size >= this.maxKeys) this.entries.clear();
      this.entries.set(key, { start: t, count: 1 });
      return { ok: true };
    }
    if (e.count >= this.limit) return { ok: false, retryAfterSec: Math.max(1, Math.ceil((e.start + this.windowMs - t) / 1000)) };
    e.count++;
    return { ok: true };
  }

  private sweep(t: number): void {
    for (const [k, e] of this.entries) if (t - e.start >= this.windowMs) this.entries.delete(k);
    this.lastSweep = t;
  }
}

const HEAVY_GET = /^\/api\/projects\/[^/]+\/(?:mockups\/[^/]+\.png|export\.zip|identity\.zip|report\.pdf)$/i;
const HEAVY_POST = /^\/api\/tools\/(?:favicons|background)\/?$/i;

/** CPU-heavy work: mockup PNGs, zips, the PDF report and the standalone tool renders. */
export function isHeavyRequest(req: Pick<Request, "method" | "path">): boolean {
  if (req.method === "GET" || req.method === "HEAD") return HEAVY_GET.test(req.path);
  return req.method === "POST" && HEAVY_POST.test(req.path);
}

export type RateLimitOptions = { general: RateLimitRule; heavy: RateLimitRule; now?: () => number };

/** Demo defaults: generous for a person clicking around, tight enough to keep one client from hogging the CPU. */
export const DEMO_RATE_LIMITS: RateLimitOptions = {
  general: { limit: 120, windowMs: 60_000 },
  heavy: { limit: 30, windowMs: 60_000 },
};

/**
 * Per-IP limits for /api requests (the health check and static files are not limited). Answers 429 with the app's JSON
 * error shape and a Retry-After header. Behind a reverse proxy, set TRUST_PROXY so req.ip is the client, not the proxy.
 */
export function rateLimit(opts: RateLimitOptions): RequestHandler {
  const general = new FixedWindowLimiter({ ...opts.general, now: opts.now });
  const heavy = new FixedWindowLimiter({ ...opts.heavy, now: opts.now });
  return (req: Request, res: Response, next: NextFunction) => {
    if (!/^\/api(\/|$)/i.test(req.path) || /^\/api\/health\/?$/i.test(req.path)) return next();
    const key = req.ip ?? req.socket.remoteAddress ?? "unknown";
    let r: HitResult = isHeavyRequest(req) ? heavy.hit(key) : { ok: true };
    if (r.ok) r = general.hit(key);
    if (r.ok) return next();
    res.setHeader("Retry-After", String(r.retryAfterSec));
    res.status(429).json({
      error: { code: "TOO_MANY_REQUESTS", message: `Too many requests. Try again in ${r.retryAfterSec} s.`, retryAfterSec: r.retryAfterSec },
    });
  };
}
