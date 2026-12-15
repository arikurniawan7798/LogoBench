import { describe, it, expect, beforeEach } from "vitest";
import express from "express";
import { request } from "./helpers/request.js";
import { clientKey, ConcurrencyGate, createRateLimits, FixedWindowLimiter, normalizePath } from "../src/ratelimit.js";

describe("FixedWindowLimiter", () => {
  let t: number;
  const now = () => t;
  beforeEach(() => {
    t = 1_000_000;
  });

  it("allows `limit` hits per key per window, then reports when the window ends", () => {
    const l = new FixedWindowLimiter({ limit: 3, windowMs: 60_000, now });
    expect([l.hit("a"), l.hit("a"), l.hit("a")].every((r) => r.ok)).toBe(true);
    t += 15_000;
    expect(l.hit("a")).toEqual({ ok: false, retryAfterSec: 45 });
    expect(l.hit("b").ok).toBe(true); // other keys are independent
  });

  it("starts a fresh window after windowMs", () => {
    const l = new FixedWindowLimiter({ limit: 1, windowMs: 60_000, now });
    expect(l.hit("a").ok).toBe(true);
    expect(l.hit("a").ok).toBe(false);
    t += 60_000;
    expect(l.hit("a").ok).toBe(true);
  });

  it("rounds Retry-After up and never reports less than 1 second", () => {
    const l = new FixedWindowLimiter({ limit: 1, windowMs: 1_000, now });
    l.hit("a");
    t += 999;
    expect(l.hit("a")).toEqual({ ok: false, retryAfterSec: 1 });
  });

  it("refund gives back one counted request", () => {
    const l = new FixedWindowLimiter({ limit: 1, windowMs: 60_000, now });
    l.hit("a");
    l.refund("a");
    expect(l.hit("a").ok).toBe(true);
    expect(l.hit("a").ok).toBe(false);
  });

  it("drops expired entries as time passes, so memory does not grow without bound", () => {
    const l = new FixedWindowLimiter({ limit: 5, windowMs: 60_000, now });
    for (let i = 0; i < 100; i++) l.hit(`ip-${i}`);
    expect(l.size).toBe(100);
    t += 60_000;
    l.hit("late");
    expect(l.size).toBe(1);
  });

  it("when full, evicts the oldest entries instead of wiping everyone's counters", () => {
    const l = new FixedWindowLimiter({ limit: 2, windowMs: 60_000, now, maxKeys: 10 });
    l.hit("victim");
    l.hit("victim"); // victim is at its limit
    t += 1_000;
    for (let i = 0; i < 9; i++) l.hit(`old-${i}`);
    t += 1_000;
    // A flood of new addresses: only the oldest entries make room, one at a time.
    l.hit("new-0");
    expect(l.size).toBe(10);
    expect(l.count("victim")).toBe(0); // the single oldest entry was evicted
    expect(l.count("old-8")).toBe(1);
    const l2 = new FixedWindowLimiter({ limit: 2, windowMs: 60_000, now, maxKeys: 10 });
    for (let i = 0; i < 9; i++) l2.hit(`a-${i}`);
    l2.hit("limited");
    l2.hit("limited");
    for (let i = 0; i < 5; i++) l2.hit(`flood-${i}`);
    expect(l2.size).toBe(10);
    expect(l2.hit("limited").ok).toBe(false); // newer entries keep their counts
  });
});

describe("clientKey", () => {
  it("keeps IPv4, unwraps IPv4-mapped IPv6", () => {
    expect(clientKey("203.0.113.7")).toBe("203.0.113.7");
    expect(clientKey("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(clientKey("::FFFF:203.0.113.7")).toBe("203.0.113.7");
  });
  it("groups IPv6 by /64 prefix, whatever the spelling", () => {
    const a = clientKey("2001:db8:1:2:aaaa:bbbb:cccc:dddd");
    expect(a).toBe("2001:db8:1:2::/64");
    expect(clientKey("2001:db8:1:2::1")).toBe(a);
    expect(clientKey("2001:0DB8:0001:0002:0:0:0:9")).toBe(a);
    expect(clientKey("2001:db8:1:3::1")).not.toBe(a);
    expect(clientKey("::1")).toBe("0:0:0:0::/64");
    expect(clientKey("fe80::1%eth0")).toBe("fe80:0:0:0::/64");
  });
  it("falls back to a fixed key for missing addresses", () => {
    expect(clientKey(undefined)).toBe("unknown");
  });
});

describe("normalizePath", () => {
  it("matches Express's lenient routing: case, trailing slashes and doubled slashes", () => {
    expect(normalizePath("/API//Config/")).toBe("/api/config");
    expect(normalizePath("/api/health//")).toBe("/api/health");
    expect(normalizePath("/")).toBe("/");
  });
});

describe("ConcurrencyGate", () => {
  it("limits jobs globally and per client; release is idempotent", () => {
    const g = new ConcurrencyGate(2, 1);
    const a = g.tryAcquire("a");
    expect("release" in a).toBe(true);
    expect(g.tryAcquire("a")).toEqual({ refused: "client" });
    const b = g.tryAcquire("b");
    expect(g.tryAcquire("c")).toEqual({ refused: "global" });
    if ("release" in a) {
      a.release();
      a.release();
    }
    expect(g.active).toBe(1);
    expect("release" in g.tryAcquire("c")).toBe(true);
    if ("release" in b) b.release();
  });
});

describe("rate limit middleware", () => {
  let t: number;
  let app: express.Express;
  let release: (() => void) | null;
  beforeEach(() => {
    t = 5_000_000;
    release = null;
    const limits = createRateLimits({
      general: { limit: 4, windowMs: 60_000 },
      heavy: { limit: 2, windowMs: 60_000 },
      concurrency: { global: 1, perClient: 1 },
      now: () => t,
    });
    app = express();
    app.use(limits.general);
    app.get("/api/health", (_req, res) => void res.json({ ok: true }));
    app.get("/api/config", (_req, res) => void res.json({ demo: true }));
    app.get("/api/projects", (_req, res) => void res.json([]));
    app.get("/api/projects/:id/report.pdf", limits.heavy, (_req, res) => void res.send("pdf"));
    // Never answers until the test releases it (or the client goes away).
    app.get("/api/projects/:id/export.zip", limits.heavy, (_req, res) => {
      release = () => res.send("zip");
    });
    app.get("/index.html", (_req, res) => void res.send("spa"));
  });

  it("answers 429 with the JSON error shape and Retry-After once the general budget is spent", async () => {
    for (let i = 0; i < 4; i++) expect((await request(app).get("/api/projects")).status).toBe(200);
    const res = await request(app).get("/api/projects");
    expect(res.status).toBe(429);
    expect(res.headers["retry-after"]).toBe("60");
    expect(res.body).toEqual({ error: { code: "TOO_MANY_REQUESTS", message: expect.stringMatching(/too many requests/i), retryAfterSec: 60 } });
    t += 60_000;
    expect((await request(app).get("/api/projects")).status).toBe(200);
  });

  it("the heavy budget applies to every spelling of a heavy route (slash, case, //)", async () => {
    expect((await request(app).get("/api/projects/a/report.pdf")).status).toBe(200);
    expect((await request(app).get("/api/projects/a/REPORT.pdf/")).status).toBe(200);
    for (const p of ["/api/projects/a/report.pdf/", "/API/projects/a/report.pdf", "/api/projects/b/Report.PDF"]) {
      const res = await request(app).get(p);
      expect(res.status, p).toBe(429);
    }
    // Spellings Express does not route never reach the render at all.
    expect((await request(app).get("/api/projects/b/report.pdf//")).status).toBe(404);
    expect((await request(app).get("/api/projects//b/report.pdf")).status).toBe(404);
  });

  it("a refused heavy request spends no general budget either", async () => {
    for (let i = 0; i < 2; i++) await request(app).get("/api/projects/a/report.pdf");
    for (let i = 0; i < 5; i++) expect((await request(app).get("/api/projects/a/report.pdf")).status).toBe(429);
    // 2 general hits so far (the refused ones were refunded): 2 more fit.
    expect((await request(app).get("/api/projects")).status).toBe(200);
    expect((await request(app).get("/api/projects")).status).toBe(200);
    expect((await request(app).get("/api/projects")).status).toBe(429);
  });

  it("never limits the health check, the config check or non-API files, in any spelling", async () => {
    for (let i = 0; i < 10; i++) {
      for (const p of ["/api/health", "/api/config", "/API/Config/", "/index.html"]) expect((await request(app).get(p)).status, p).toBe(200);
    }
  });

  it("a second heavy job from the same client waits its turn (429), and a slot frees when the job finishes", async () => {
    const first = request(app).get("/api/projects/a/export.zip").then((r) => r.status);
    while (!release) await new Promise((r) => setTimeout(r, 5));
    const second = await request(app).get("/api/projects/a/report.pdf");
    expect(second.status).toBe(429);
    expect(second.headers["retry-after"]).toBe("2");
    release();
    expect(await first).toBe(200);
    expect((await request(app).get("/api/projects/a/report.pdf")).status).toBe(200);
  });

  it("a client that gives up on a hung render frees its slot", async () => {
    await expect(request(app).get("/api/projects/a/export.zip").timeout(200)).rejects.toThrow();
    // The handler never answered; the closed connection released the slot.
    await new Promise((r) => setTimeout(r, 50));
    expect((await request(app).get("/api/projects/a/report.pdf")).status).toBe(200);
  });
});

describe("global concurrency", () => {
  it("answers 503 SERVER_BUSY with Retry-After when all render slots are taken", async () => {
    const limits = createRateLimits({
      general: { limit: 100, windowMs: 60_000 },
      heavy: { limit: 100, windowMs: 60_000 },
      concurrency: { global: 1, perClient: 1 },
    });
    let release: (() => void) | null = null;
    const app = express();
    app.set("trust proxy", true); // lets the test pose as two clients via X-Forwarded-For
    app.use(limits.general);
    app.get("/api/slow", limits.heavy, (_req, res) => {
      release = () => res.send("done");
    });
    app.get("/api/fast", limits.heavy, (_req, res) => void res.send("ok"));
    const first = request(app).get("/api/slow").set("X-Forwarded-For", "198.51.100.1").then((r) => r.status);
    while (!release) await new Promise((r) => setTimeout(r, 5));
    const busy = await request(app).get("/api/fast").set("X-Forwarded-For", "198.51.100.2");
    expect(busy.status).toBe(503);
    expect(busy.headers["retry-after"]).toBe("2");
    expect(busy.body.error.code).toBe("SERVER_BUSY");
    (release as unknown as () => void)();
    expect(await first).toBe(200);
    expect((await request(app).get("/api/fast").set("X-Forwarded-For", "198.51.100.2")).status).toBe(200);
  });
});
