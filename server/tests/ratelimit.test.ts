import { describe, it, expect, beforeEach } from "vitest";
import express from "express";
import { request } from "./helpers/request.js";
import { clientKey, ConcurrencyGate, createRateLimits, FixedWindowLimiter, heavyWork, normalizePath } from "../src/ratelimit.js";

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
  const opts = { global: 2, perClientRunning: 3, perClient: 3, queue: 3, waitMs: 1_000 };
  it("runs `global` jobs at once and queues the rest in order; release is idempotent", async () => {
    const g = new ConcurrencyGate(opts);
    const a = await g.acquire("a");
    const b = await g.acquire("b");
    if (!("release" in a) || !("release" in b)) throw new Error("expected slots");
    const order: string[] = [];
    const c = g.acquire("c").then((r) => (order.push("c"), r));
    const d = g.acquire("d").then((r) => (order.push("d"), r));
    expect(g.active).toBe(2);
    expect(g.waiting).toBe(2);
    a.release();
    a.release(); // idempotent: frees one slot only
    const rc = await c;
    expect(order).toEqual(["c"]);
    expect(g.active).toBe(2);
    b.release();
    const rd = await d;
    expect(order).toEqual(["c", "d"]);
    for (const r of [rc, rd]) if ("release" in r) r.release();
    expect(g.active).toBe(0);
  });

  it("refuses a client over its share (running + waiting) and a full queue", async () => {
    const g = new ConcurrencyGate(opts);
    const held = [await g.acquire("x"), await g.acquire("x")];
    void g.acquire("x"); // queued: x now has 3
    expect(await g.acquire("x")).toEqual({ refused: "client" });
    void g.acquire("y");
    void g.acquire("z");
    expect(g.waiting).toBe(3);
    expect(await g.acquire("w")).toEqual({ refused: "busy" });
    for (const h of held) if ("release" in h) h.release();
  });

  it("a waiter gives up after waitMs, or when its client goes away, and frees its place", async () => {
    const g = new ConcurrencyGate({ ...opts, waitMs: 30 });
    const held = [await g.acquire("a"), await g.acquire("b")];
    expect(await g.acquire("c")).toEqual({ refused: "busy" }); // timed out in the queue
    expect(g.waiting).toBe(0);
    const ac = new AbortController();
    const gone = g.acquire("d", ac.signal);
    ac.abort();
    expect(await gone).toEqual({ refused: "aborted" });
    expect(g.waiting).toBe(0);
    for (const h of held) if ("release" in h) h.release();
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
      concurrency: { global: 1, perClientRunning: 1, perClient: 2, queue: 5, waitMs: 2_000 },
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

  it("heavy jobs wait for a free slot instead of failing (the Mockups tab loads 5 at once)", async () => {
    const first = request(app).get("/api/projects/a/export.zip").then((r) => r.status);
    while (!release) await new Promise((r) => setTimeout(r, 5));
    const second = request(app).get("/api/projects/a/report.pdf").then((r) => r.status);
    await new Promise((r) => setTimeout(r, 50));
    release();
    expect(await first).toBe(200);
    expect(await second).toBe(200);
  });

  it("a client that gives up while still queued leaves the queue (nothing was rendering)", async () => {
    const first = request(app).get("/api/projects/a/export.zip").then((r) => r.status);
    while (!release) await new Promise((r) => setTimeout(r, 5));
    await expect(request(app).get("/api/projects/b/report.pdf").timeout(100)).rejects.toThrow();
    await new Promise((r) => setTimeout(r, 50)); // let the server see the closed connection
    release();
    expect(await first).toBe(200);
    // The abandoned waiter never rendered and its budget was refunded: one more render fits (limit 2).
    expect((await request(app).get("/api/projects/a/report.pdf")).status).toBe(200);
  });
});

describe("global concurrency", () => {
  it("answers 503 SERVER_BUSY with Retry-After when a render waited too long for a slot", async () => {
    const limits = createRateLimits({
      general: { limit: 100, windowMs: 60_000 },
      heavy: { limit: 100, windowMs: 60_000 },
      concurrency: { global: 1, perClientRunning: 1, perClient: 2, queue: 5, waitMs: 50 },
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
    // The same client is over its share once it has 1 running + 1 waiting.
    const waiting = request(app).get("/api/fast").set("X-Forwarded-For", "198.51.100.1").then((r) => r.status);
    await new Promise((r) => setTimeout(r, 10));
    const over = await request(app).get("/api/fast").set("X-Forwarded-For", "198.51.100.1");
    expect(over.status).toBe(429);
    expect(over.headers["retry-after"]).toBe("2");
    expect(await waiting).toBe(503); // waited 50 ms, then gave up
    const busy = await request(app).get("/api/fast").set("X-Forwarded-For", "198.51.100.2");
    expect(busy.status).toBe(503);
    expect(busy.headers["retry-after"]).toBe("2");
    expect(busy.body.error.code).toBe("SERVER_BUSY");
    (release as unknown as () => void)();
    expect(await first).toBe(200);
    expect((await request(app).get("/api/fast").set("X-Forwarded-For", "198.51.100.2")).status).toBe(200);
  });
});

/** A controllable slow render behind the real heavy middleware and heavyWork wrapper. */
function slowApp(concurrency: { global: number; perClientRunning: number; perClient: number; queue: number; waitMs: number }) {
  const limits = createRateLimits({ general: { limit: 1000, windowMs: 60_000 }, heavy: { limit: 1000, windowMs: 60_000 }, concurrency });
  const app = express();
  app.set("trust proxy", true); // fake clients via X-Forwarded-For
  const pending: { id: string; finish: () => void }[] = [];
  const started: string[] = [];
  app.get(
    "/api/render/:id",
    limits.heavy,
    heavyWork(async (req, res) => {
      const id = req.params.id as string;
      started.push(id);
      await new Promise<void>((resolve) => pending.push({ id, finish: resolve }));
      res.send(id);
    }),
  );
  const finish = (id: string) => {
    const i = pending.findIndex((p) => p.id === id);
    if (i < 0) throw new Error(`render ${id} is not running`);
    pending.splice(i, 1)[0]!.finish();
  };
  return { app, gate: limits.gate, started, finish };
}
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

describe("heavy slots follow the work, not the connection", () => {
  it("an aborted client keeps its slot until the render settles; a queued request is not started early", async () => {
    const { app, gate, started, finish } = slowApp({ global: 1, perClientRunning: 1, perClient: 6, queue: 10, waitMs: 5_000 });
    await expect(request(app).get("/api/render/a").set("X-Forwarded-For", "198.51.100.1").timeout(100)).rejects.toThrow();
    expect(started).toEqual(["a"]); // still rendering after the client left
    expect(gate.active).toBe(1);
    const b = request(app).get("/api/render/b").set("X-Forwarded-For", "198.51.100.2").then((r) => r.status);
    await tick(100);
    expect(started).toEqual(["a"]); // b waits: the abandoned render still holds the only slot
    expect(gate.waiting).toBe(1);
    finish("a");
    await tick();
    expect(started).toEqual(["a", "b"]);
    finish("b");
    expect(await b).toBe(200);
    expect(gate.active).toBe(0);
  });

  it("a failing render releases its slot too", async () => {
    const limits = createRateLimits({ general: { limit: 100, windowMs: 60_000 }, heavy: { limit: 100, windowMs: 60_000 }, concurrency: { global: 1, perClientRunning: 1, perClient: 2, queue: 5, waitMs: 1_000 } });
    const app = express();
    app.get("/api/boom", limits.heavy, heavyWork(async () => {
      throw Object.assign(new Error("render failed"), { status: 400 });
    }));
    app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => void res.status(422).json({ error: err.message }));
    expect((await request(app).get("/api/boom")).status).toBe(422);
    expect(limits.gate.active).toBe(0);
  });

  it("runs one render per client at a time, while another client is served right away", async () => {
    const { app, gate, started, finish } = slowApp({ global: 2, perClientRunning: 1, perClient: 6, queue: 24, waitMs: 5_000 });
    const A = "198.51.100.10";
    const a = [1, 2, 3].map((n) => request(app).get(`/api/render/a${n}`).set("X-Forwarded-For", A).then((r) => r.status));
    await tick(100);
    expect(started).toEqual(["a1"]); // a2, a3 wait although a global slot is free
    const b = request(app).get("/api/render/b1").set("X-Forwarded-For", "198.51.100.20").then((r) => r.status);
    await tick(100);
    expect(started).toEqual(["a1", "b1"]); // the second client is not stuck behind the first
    finish("b1");
    expect(await b).toBe(200);
    finish("a1");
    await tick();
    expect(started).toEqual(["a1", "b1", "a2"]);
    finish("a2");
    await tick();
    finish("a3");
    expect(await Promise.all(a)).toEqual([200, 200, 200]);
    expect(gate.active).toBe(0);
  });
});
