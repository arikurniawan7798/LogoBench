import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { request } from "./helpers/request.js";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createApp } from "../src/app.js";

let root: string;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "logobench-static-"));
  const web = path.join(root, "web");
  await fs.mkdir(path.join(web, "assets"), { recursive: true });
  await fs.writeFile(path.join(web, "index.html"), "<!doctype html><title>SPA</title>");
  await fs.writeFile(path.join(web, "assets", "app.js"), "console.log(1)");
  await fs.writeFile(path.join(web, "robots.txt"), "User-agent: *");
  await fs.writeFile(path.join(web, "assets", "app.css"), "body { color: red }");
  await fs.writeFile(path.join(root, "secret.txt"), "top secret");
  app = createApp({ hostCheck: false, dataDir: path.join(root, "data"), webDir: web });
});
afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe("static web serving", () => {
  it("serves index.html at /", async () => {
    const r = await request(app).get("/");
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toMatch(/text\/html/);
    expect(r.text).toContain("SPA");
  });
  it("serves assets with their content type", async () => {
    const r = await request(app).get("/assets/app.js");
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toMatch(/javascript/);
  });
  it("falls back to index.html for deep links", async () => {
    const r = await request(app).get("/project/abc123");
    expect(r.status).toBe(200);
    expect(r.text).toContain("SPA");
  });
  it("leaves API routes alone, including unknown /api paths (no HTML fallback)", async () => {
    expect((await request(app).get("/api/health")).body).toEqual({ ok: true });
    const r = await request(app).get("/api/nope");
    expect(r.status).toBe(404);
    expect(r.text).not.toContain("SPA");
  });
  it("does not serve files outside the web dir", async () => {
    for (const p of ["/../secret.txt", "/%2e%2e/secret.txt", "/..%2fsecret.txt", "/assets/..%2f..%2fsecret.txt"]) {
      const r = await request(app).get(p);
      expect(r.text, p).not.toContain("top secret");
    }
  });
  it("only falls back for GET", async () => {
    expect((await request(app).post("/project/abc")).status).toBe(404);
  });
  it("hashed build assets are cached for a year as immutable; the HTML is always revalidated", async () => {
    const asset = await request(app).get("/assets/app.js");
    expect(asset.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    for (const p of ["/", "/index.html", "/project/abc123"]) {
      const r = await request(app).get(p);
      expect(r.headers["cache-control"], p).toBe("no-cache");
      expect(r.headers["content-security-policy"], p).toContain("script-src 'self'");
    }
    // anything outside /assets keeps the default short caching (it is not content-hashed)
    const other = await request(app).get("/robots.txt");
    expect(other.status).toBe(200);
    expect(other.headers["cache-control"]).not.toContain("immutable");
  });
  it("compresses the JS and CSS assets for clients that accept it (brotli, else gzip), with the right headers", async () => {
    const br = await request(app).get("/assets/app.js").set("Accept-Encoding", "gzip, deflate, br");
    expect(br.status).toBe(200);
    expect(br.headers["content-encoding"]).toBe("br");
    expect(br.headers["content-type"]).toMatch(/javascript/);
    expect(br.headers["vary"]).toMatch(/accept-encoding/i);
    expect(br.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    const gz = await request(app).get("/assets/app.css").set("Accept-Encoding", "gzip");
    expect(gz.headers["content-encoding"]).toBe("gzip");
    expect(gz.headers["content-type"]).toMatch(/text\/css/);
    expect(gz.text).toContain("color: red"); // supertest decodes gzip
    const plain = await request(app).get("/assets/app.js").set("Accept-Encoding", "identity");
    expect(plain.headers["content-encoding"]).toBeUndefined();
    expect(plain.text).toBe("console.log(1)");
    // other files and odd names fall through to the plain static handler
    const missing = await request(app).get("/assets/nope.js").set("Accept-Encoding", "gzip");
    expect(missing.headers["content-encoding"]).toBeUndefined();
    const sneaky = await request(app).get("/assets/..%2f..%2fsecret.txt").set("Accept-Encoding", "gzip");
    expect(sneaky.text).not.toContain("top secret");
  });
  it("without webDir nothing is served at /", async () => {
    const plain = createApp({ hostCheck: false, dataDir: path.join(root, "data2") });
    expect((await request(plain).get("/")).status).toBe(404);
  });
});
