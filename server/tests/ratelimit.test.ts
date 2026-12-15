import { describe, it, expect, beforeEach } from "vitest";
import express from "express";
import { request } from "./helpers/request.js";
import { FixedWindowLimiter, isHeavyRequest, rateLimit } from "../src/ratelimit.js";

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
    const blocked = l.hit("a");
    expect(blocked).toEqual({ ok: false, retryAfterSec: 45 });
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

  it("drops expired entries as time passes, so memory does not grow without bound", () => {
    const l = new FixedWindowLimiter({ limit: 5, windowMs: 60_000, now });
    for (let i = 0; i < 100; i++) l.hit(`ip-${i}`);
    expect(l.size).toBe(100);
    t += 60_000;
    l.hit("late");
    expect(l.size).toBe(1);
  });

  it("caps the number of tracked keys (resets rather than growing past maxKeys)", () => {
    const l = new FixedWindowLimiter({ limit: 5, windowMs: 60_000, now, maxKeys: 10 });
    for (let i = 0; i < 25; i++) l.hit(`ip-${i}`);
    expect(l.size).toBeLessThanOrEqual(10);
  });
});

describe("isHeavyRequest", () => {
  const heavy = (method: string, path: string) => isHeavyRequest({ method, path } as express.Request);
  it("flags the CPU-heavy renders and the tool POSTs", () => {
    for (const p of ["/api/projects/abc/mockups/website.png", "/api/projects/abc/export.zip", "/api/projects/abc/identity.zip", "/api/projects/abc/report.pdf"]) {
      expect(heavy("GET", p), p).toBe(true);
    }
    expect(heavy("POST", "/api/tools/favicons")).toBe(true);
    expect(heavy("POST", "/api/tools/background")).toBe(true);
  });
  it("leaves cheap reads alone", () => {
    for (const p of ["/api/projects", "/api/projects/abc", "/api/projects/abc/logo", "/api/projects/abc/colors", "/api/mockups", "/", "/assets/x.js"]) {
      expect(heavy("GET", p), p).toBe(false);
    }
  });
});

describe("rateLimit middleware", () => {
  let t: number;
  let app: express.Express;
  beforeEach(() => {
    t = 5_000_000;
    app = express();
    app.use(rateLimit({ general: { limit: 4, windowMs: 60_000 }, heavy: { limit: 2, windowMs: 60_000 }, now: () => t }));
    app.get("/api/health", (_req, res) => void res.json({ ok: true }));
    app.get("/api/projects", (_req, res) => void res.json([]));
    app.get("/api/projects/:id/report.pdf", (_req, res) => void res.send("pdf"));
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

  it("heavy renders have their own, smaller budget that also counts toward the general one", async () => {
    expect((await request(app).get("/api/projects/a/report.pdf")).status).toBe(200);
    expect((await request(app).get("/api/projects/a/report.pdf")).status).toBe(200);
    expect((await request(app).get("/api/projects/a/report.pdf")).status).toBe(429);
    expect((await request(app).get("/api/projects")).status).toBe(200); // 3rd general hit (the refused one was not counted)
  });

  it("never limits the health check or non-API files", async () => {
    for (let i = 0; i < 10; i++) {
      expect((await request(app).get("/api/health")).status).toBe(200);
      expect((await request(app).get("/index.html")).status).toBe(200);
    }
  });
});
