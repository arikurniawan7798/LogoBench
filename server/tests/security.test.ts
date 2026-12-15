import { describe, it, expect, beforeAll, afterAll } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { request } from "./helpers/request.js";
import { createApp } from "../src/app.js";
import { inlineScriptHashes, spaContentSecurityPolicy } from "../src/security.js";

const THEME = `
      try { var t = localStorage.getItem("logobench.theme"); } catch (e) {}
    `;
const INDEX = `<!doctype html><html><head><title>SPA</title><script>${THEME}</script>
<script type="module" crossorigin src="/assets/index-abc.js"></script></head><body><div id="root"></div></body></html>`;
const sha = (s: string) => `'sha256-${crypto.createHash("sha256").update(s, "utf8").digest("base64")}'`;

let root: string;
let app: ReturnType<typeof createApp>;
beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "logobench-sec-"));
  const web = path.join(root, "web");
  await fs.mkdir(path.join(web, "assets"), { recursive: true });
  await fs.writeFile(path.join(web, "index.html"), INDEX);
  await fs.writeFile(path.join(web, "assets", "index-abc.js"), "console.log(1)");
  app = createApp({ hostCheck: false, dataDir: path.join(root, "data"), webDir: web });
});
afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe("inline script hashes", () => {
  it("hashes the exact text of each inline <script>, skipping scripts with a src", () => {
    expect(inlineScriptHashes(INDEX)).toEqual([sha(THEME)]);
    expect(inlineScriptHashes("<script src=/a.js></script>")).toEqual([]);
  });

  it("builds the SPA policy with the hashes in script-src", () => {
    const csp = spaContentSecurityPolicy([sha(THEME)]);
    expect(csp).toBe(
      `default-src 'self'; script-src 'self' ${sha(THEME)}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; ` +
        "connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    );
  });
});

describe("security headers", () => {
  const common = (h: Record<string, string>) => {
    expect(h["x-content-type-options"]).toBe("nosniff");
    expect(h["referrer-policy"]).toBe("no-referrer");
    expect(h["x-frame-options"]).toBe("DENY");
    expect(h["permissions-policy"]).toBe("camera=(), microphone=(), geolocation=()");
    expect(h["cross-origin-opener-policy"]).toBe("same-origin");
    expect(h["x-powered-by"]).toBeUndefined();
  };

  it("are sent with API responses (JSON and errors)", async () => {
    const ok = await request(app).get("/api/health");
    common(ok.headers);
    const missing = await request(app).get("/api/nope");
    expect(missing.status).toBe(404);
    common(missing.headers);
  });

  it("the SPA (/, deep links and index.html) carries the CSP computed from the built index.html", async () => {
    for (const p of ["/", "/index.html", "/project/abc"]) {
      const res = await request(app).get(p);
      expect(res.status, p).toBe(200);
      common(res.headers);
      expect(res.headers["content-security-policy"], p).toBe(spaContentSecurityPolicy([sha(THEME)]));
    }
  });

  it("static assets get the common headers", async () => {
    const res = await request(app).get("/assets/index-abc.js");
    expect(res.status).toBe(200);
    common(res.headers);
  });

  it("the uploaded-logo route keeps its own strict CSP", async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>');
    const created = await request(app).post("/api/projects").attach("logo", svg, { filename: "a.svg", contentType: "image/svg+xml" });
    expect(created.status).toBe(201);
    const logo = await request(app).get(`/api/projects/${created.body.id}/logo`);
    expect(logo.headers["content-security-policy"]).toBe("default-src 'none'; style-src 'unsafe-inline'");
    common(logo.headers);
  });
});
