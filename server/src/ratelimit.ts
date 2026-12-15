import net from "node:net";
import type { Request, Response, NextFunction, RequestHandler } from "express";

/**
 * Small, dependency-free, in-memory protection for the public demo (one process, so no shared store is needed):
 * - fixed-window request budgets per client (general /api traffic, and a smaller one for CPU-heavy renders);
 * - a concurrency gate for the heavy renders (a few at a time globally, one per client), so slow renders cannot occupy
 *   every libuv worker and stall unrelated requests.
 * Clients are keyed by IP: IPv4 (IPv4-mapped IPv6 is unwrapped) or the IPv6 /64 prefix, since one subscriber usually
 * controls a whole /64. Expired entries are swept as requests arrive and the table is capped by evicting the oldest
 * entries, so memory stays bounded and a flood of new addresses cannot reset everyone else's counters.
 */
export type RateLimitRule = { limit: number; windowMs: number };
export type HitResult = { ok: true } | { ok: false; retryAfterSec: number };

export class FixedWindowLimiter {
  // Map iteration order is insertion order; an entry is re-inserted when its window restarts, so the first is the oldest.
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

  /** Requests counted for `key` in its current window (0 when unknown or expired). */
  count(key: string): number {
    const e = this.entries.get(key);
    return e && this.now() - e.start < this.windowMs ? e.count : 0;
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
      // Still full of live windows: evict the oldest entries (never everyone's), then track the new key.
      for (const k of this.entries.keys()) {
        if (this.entries.size < this.maxKeys) break;
        this.entries.delete(k);
      }
      this.entries.set(key, { start: t, count: 1 });
      return { ok: true };
    }
    if (e.count >= this.limit) return { ok: false, retryAfterSec: Math.max(1, Math.ceil((e.start + this.windowMs - t) / 1000)) };
    e.count++;
    return { ok: true };
  }

  /** Gives back one counted request (used when a later check refuses the same request). */
  refund(key: string): void {
    const e = this.entries.get(key);
    if (e && e.count > 0 && this.now() - e.start < this.windowMs) e.count--;
  }

  private sweep(t: number): void {
    for (const [k, e] of this.entries) if (t - e.start >= this.windowMs) this.entries.delete(k);
    this.lastSweep = t;
  }
}

/** Expands a valid IPv6 address (net.isIPv6) to 8 normalized hextets; an embedded IPv4 tail becomes two hextets. */
function ipv6Hextets(ip: string): string[] {
  let s = ip;
  const v4 = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (v4) {
    const o = v4[1]!.split(".").map(Number) as [number, number, number, number];
    s = `${s.slice(0, -v4[1]!.length)}${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
  }
  const [head, tail] = s.split("::") as [string, string | undefined];
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const fill = tail !== undefined ? Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0") : [];
  return [...left, ...fill, ...right].map((h) => parseInt(h, 16).toString(16));
}

/** Rate-limit key for a client address: IPv4 as is (IPv4-mapped IPv6 unwrapped), IPv6 by its /64 prefix. */
export function clientKey(ip: string | undefined): string {
  if (!ip) return "unknown";
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  if (mapped && net.isIPv4(mapped[1]!)) return mapped[1]!;
  if (net.isIPv4(ip)) return ip;
  const bare = ip.replace(/%.*$/, ""); // zone id
  if (!net.isIPv6(bare)) return ip;
  return `${ipv6Hextets(bare.toLowerCase()).slice(0, 4).join(":")}::/64`;
}

/** At most `global` jobs at once, and at most `perClient` per client key. */
export class ConcurrencyGate {
  private running = 0;
  private readonly perKey = new Map<string, number>();
  constructor(private readonly global: number, private readonly perClient: number) {}

  get active(): number {
    return this.running;
  }

  /** A release function (idempotent), or why the job cannot start now. */
  tryAcquire(key: string): { release: () => void } | { refused: "client" | "global" } {
    const mine = this.perKey.get(key) ?? 0;
    if (mine >= this.perClient) return { refused: "client" };
    if (this.running >= this.global) return { refused: "global" };
    this.running++;
    this.perKey.set(key, mine + 1);
    let done = false;
    return {
      release: () => {
        if (done) return;
        done = true;
        this.running--;
        const n = (this.perKey.get(key) ?? 1) - 1;
        if (n > 0) this.perKey.set(key, n);
        else this.perKey.delete(key);
      },
    };
  }
}

export type RateLimitOptions = {
  general: RateLimitRule;
  heavy: RateLimitRule;
  /** Concurrent heavy renders allowed: in total and per client. */
  concurrency: { global: number; perClient: number };
  now?: () => number;
};

/** Demo defaults: generous for a person clicking around, tight enough to keep one client from hogging the CPU. */
export const DEMO_RATE_LIMITS: RateLimitOptions = {
  general: { limit: 120, windowMs: 60_000 },
  heavy: { limit: 30, windowMs: 60_000 },
  concurrency: { global: 2, perClient: 1 },
};

/** Never limited: the platform's health probe and the web app's mode check (which must not fail into a wrong UI). */
const EXEMPT = new Set(["/api/health", "/api/config"]);
/** Lower-cased, `//` collapsed, trailing slashes removed: how Express (case-insensitive, non-strict) sees the path. */
export const normalizePath = (p: string): string => p.toLowerCase().replace(/\/{2,}/g, "/").replace(/(.)\/+$/, "$1");

function refuse(res: Response, status: number, code: string, retryAfterSec: number, message: string): void {
  res.setHeader("Retry-After", String(retryAfterSec));
  res.status(status).json({ error: { code, message, retryAfterSec } });
}

/** Name every heavy route middleware carries (also the pass-through), so tests can find heavy routes in the router. */
export const HEAVY_MIDDLEWARE_NAME = "heavyRoute";

/** A pass-through with the heavy-route marker name, for when limits are off (local mode). */
export function heavyPassThrough(): RequestHandler {
  const heavyRoute: RequestHandler = (_req, _res, next) => next();
  return heavyRoute;
}

/** The heavy-route middleware of a context (a pass-through when none is configured). */
export const heavyOf = (ctx: { heavy?: RequestHandler }): RequestHandler => ctx.heavy ?? heavyPassThrough();

/**
 * `general`: app-level middleware for /api (exempt: health, config). `heavy`: route-level middleware placed on every
 * CPU-heavy route where it is defined (so path spelling cannot bypass it). A request refused by any check spends
 * nothing: the budgets it had already passed are refunded. Behind a reverse proxy set TRUST_PROXY so req.ip is the client.
 */
export function createRateLimits(opts: RateLimitOptions): { general: RequestHandler; heavy: RequestHandler } {
  const general = new FixedWindowLimiter({ ...opts.general, now: opts.now });
  const heavyBudget = new FixedWindowLimiter({ ...opts.heavy, now: opts.now });
  const gate = new ConcurrencyGate(opts.concurrency.global, opts.concurrency.perClient);
  const keyOf = (req: Request) => clientKey(req.ip ?? req.socket.remoteAddress);

  const generalMw: RequestHandler = (req, res, next) => {
    const p = normalizePath(req.path);
    if (!/^\/api(\/|$)/.test(p) || EXEMPT.has(p)) return next();
    const key = keyOf(req);
    const r = general.hit(key);
    if (r.ok) {
      res.locals.generalCounted = true;
      return next();
    }
    refuse(res, 429, "TOO_MANY_REQUESTS", r.retryAfterSec, `Too many requests. Try again in ${r.retryAfterSec} s.`);
  };

  const heavyRoute: RequestHandler = (req, res, next) => {
    const key = keyOf(req);
    const refundGeneral = () => {
      if (res.locals.generalCounted) general.refund(key);
    };
    const r = heavyBudget.hit(key);
    if (!r.ok) {
      refundGeneral();
      refuse(res, 429, "TOO_MANY_REQUESTS", r.retryAfterSec, `Too many render requests. Try again in ${r.retryAfterSec} s.`);
      return;
    }
    const slot = gate.tryAcquire(key);
    if ("refused" in slot) {
      heavyBudget.refund(key);
      refundGeneral();
      if (slot.refused === "client") refuse(res, 429, "TOO_MANY_REQUESTS", 2, "Your previous render is still running. Try again in a moment.");
      else refuse(res, 503, "SERVER_BUSY", 2, "The demo is busy rendering for other visitors. Try again in a few seconds.");
      return;
    }
    // Released when the response finishes or the connection closes (including a client that gave up).
    res.once("finish", slot.release);
    res.once("close", slot.release);
    next();
  };

  return { general: generalMw, heavy: heavyRoute };
}
