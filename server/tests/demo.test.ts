import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import type { Express } from "express";
import { request } from "./helpers/request.js";
import { createApp } from "../src/app.js";
import { seedDemo } from "../src/demo/seed.js";
import { DEMO_ALLOWED_WRITES, DEMO_MESSAGE, DemoModeError } from "../src/demo/guard.js";
import { FakeProvider } from "../src/ai/fake.js";
import { HEAVY_MIDDLEWARE_NAME, HEAVY_WORK_NAME } from "../src/ratelimit.js";

/* ---------------- route enumeration (walks Express 4's router stack) ---------------- */

type Layer = {
  route?: { path: unknown; methods: Record<string, boolean>; stack: { name: string }[] };
  name?: string;
  handle?: { stack?: Layer[] };
  regexp?: RegExp & { fast_slash?: boolean };
  keys?: { name: string }[];
};

/** Turns a router mount regexp (path-to-regexp 0.1) back into its path, e.g. "/api/projects/:id". */
function mountPath(layer: Layer): string {
  if (!layer.regexp || layer.regexp.fast_slash) return "";
  let i = 0;
  const src = layer.regexp.source
    .replace(/^\^/, "")
    .replace(/\\\/\?\(\?=\\\/\|\$\)$/, "")
    .replace(/\(\?:\(\[\^\\\/\]\+\?\)\)/g, () => `:${layer.keys![i++]!.name}`) // (?:([^\/]+?))
    .replace(/\(\?:\\\/\(\[\^\/\]\+\?\)\)/g, () => `/:${layer.keys![i++]!.name}`) // (?:\/([^/]+?))
    .replace(/\\\//g, "/");
  if (/[\\()[\]^$?*+]/.test(src)) throw new Error(`cannot read mount path from ${layer.regexp.source}`);
  return src;
}

/** Every route registered on the app, as "METHOD /path" with :params (trailing slashes trimmed). */
function listRoutes(app: Express, only?: (route: NonNullable<Layer["route"]>) => boolean): string[] {
  const out: string[] = [];
  const walk = (stack: Layer[], prefix: string) => {
    for (const layer of stack) {
      if (layer.route) {
        const p = typeof layer.route.path === "string" ? layer.route.path : String(layer.route.path);
        if (only && !only(layer.route)) continue;
        for (const m of Object.keys(layer.route.methods)) {
          if (m === "_all") throw new Error(`app.all() route ${p}: decide explicitly how the demo treats it`);
          out.push(`${m.toUpperCase()} ${(prefix + p).replace(/(.)\/$/, "$1")}`);
        }
      } else if (layer.handle?.stack) {
        walk(layer.handle.stack, prefix + mountPath(layer));
      }
    }
  };
  walk((app as unknown as { _router: { stack: Layer[] } })._router.stack, "");
  return [...new Set(out)].sort();
}

/**
 * Every GET route, reviewed: each one only reads stored data or renders deterministically (no AI, no writes; the
 * identity zip may download Google Fonts into its cache). A new GET route fails the matrix test until it is reviewed
 * and added here.
 */
const REVIEWED_READS = [
  "GET /api/compares",
  "GET /api/compares/:id",
  "GET /api/config",
  "GET /api/forms",
  "GET /api/forms/:id",
  "GET /api/health",
  "GET /api/mockups",
  "GET /api/projects",
  "GET /api/projects/:id",
  "GET /api/projects/:id/advanced",
  "GET /api/projects/:id/brief",
  "GET /api/projects/:id/colors",
  "GET /api/projects/:id/export.zip",
  "GET /api/projects/:id/forms",
  "GET /api/projects/:id/identity.zip",
  "GET /api/projects/:id/logo",
  "GET /api/projects/:id/mockups/:file",
  "GET /api/projects/:id/report.pdf",
  "GET /api/projects/:id/review",
  "GET /api/projects/:id/type",
  "GET /api/settings",
];

/** Every state-changing route the demo refuses. A new one fails the matrix test until it is placed here or allowed. */
const BLOCKED_WRITES = [
  "DELETE /api/compares/:id",
  "DELETE /api/forms/:id",
  "PATCH /api/projects/:id",
  "POST /api/compares",
  "POST /api/forms",
  "POST /api/projects",
  "POST /api/projects/:id/advanced-review",
  "POST /api/projects/:id/colors/suggest",
  "POST /api/projects/:id/create-identity",
  "POST /api/projects/:id/forms",
  "POST /api/projects/:id/review",
  "POST /api/projects/:id/type/suggest",
  "POST /api/projects/:id/versions",
  "PUT /api/forms/:id",
  "PUT /api/projects/:id/brief",
  "PUT /api/projects/:id/colors",
  "PUT /api/projects/:id/type",
  "PUT /api/settings",
  // The stateless Tools take an uploaded image; the public demo accepts no untrusted bytes at all.
  "POST /api/tools/background",
  "POST /api/tools/favicons",
];

/**
 * CPU-heavy routes: each must carry the heavy-route middleware (rate budget + concurrency gate) where it is defined.
 * A new render route that is not listed here, or a listed one without the middleware, fails the test.
 */
const HEAVY_ROUTES = [
  "GET /api/projects/:id/export.zip",
  "GET /api/projects/:id/identity.zip",
  "GET /api/projects/:id/mockups/:file",
  "GET /api/projects/:id/report.pdf",
  "POST /api/tools/background",
  "POST /api/tools/favicons",
];

/* ---------------- fixtures ---------------- */

let dir: string;
let ids: { project: string; compare: string; form: string };
let app: Express;
let png: Buffer;

/** path -> sha256 of every file under `root`. */
async function snapshot(root: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const e of await fs.readdir(root, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const full = path.join(e.parentPath, e.name);
    out.set(path.relative(root, full), crypto.createHash("sha256").update(await fs.readFile(full)).digest("hex"));
  }
  return out;
}

const concrete = (route: string) => {
  const [method, p] = route.split(" ") as [string, string];
  const id = p.startsWith("/api/compares") ? ids.compare : p.startsWith("/api/forms") ? ids.form : ids.project;
  return { method, url: p.replace(":id", id).replace(":file", "website.png") };
};

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "logobench-demo-test-"));
  const seeded = await seedDemo({ dataDir: dir });
  const halden = seeded.projects.find((p) => p.versions > 1)!;
  ids = {
    project: halden.id,
    compare: (await fs.readdir(path.join(dir, "compares")))[0]!.replace(/\.json$/, ""),
    form: (await fs.readdir(path.join(dir, "forms")))[0]!.replace(/\.json$/, ""),
  };
  app = createApp({ demo: true, dataDir: dir, hostCheck: false, rateLimit: false });
  png = await sharp({ create: { width: 64, height: 64, channels: 4, background: "#2B4C7E" } }).png().toBuffer();
}, 60_000);
afterAll(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/* ---------------- tests ---------------- */

describe("demo route matrix", () => {
  it("every registered route has been reviewed: reads, blocked writes or allow-listed writes", () => {
    const routes = listRoutes(app);
    const reads = routes.filter((r) => r.startsWith("GET "));
    const writes = routes.filter((r) => !r.startsWith("GET "));
    expect(reads).toEqual(REVIEWED_READS);
    expect(writes).toEqual([...BLOCKED_WRITES].sort());
    expect(DEMO_ALLOWED_WRITES).toEqual([]);
  });

  it("every heavy route carries the heavy-route middleware, in demo and in local mode", () => {
    const heavy = (r: NonNullable<Layer["route"]>) => r.stack.some((l) => l.name === HEAVY_MIDDLEWARE_NAME);
    expect(listRoutes(app, heavy)).toEqual(HEAVY_ROUTES);
    expect(listRoutes(createApp({ dataDir: dir, hostCheck: false }), heavy)).toEqual(HEAVY_ROUTES);
    // ...and ends with the heavyWork wrapper, which releases the render slot when the work settles.
    const work = (r: NonNullable<Layer["route"]>) => r.stack.at(-1)?.name === HEAVY_WORK_NAME;
    expect(listRoutes(app, work)).toEqual(HEAVY_ROUTES);
  });

  it("every non-allow-listed write answers 403 DEMO_MODE and nothing on disk changes, no network, no AI", async () => {
    const fetchSpy = vi.fn(async () => {
      throw new Error("network access in demo mode");
    });
    vi.stubGlobal("fetch", fetchSpy);
    const before = await snapshot(dir);
    for (const route of BLOCKED_WRITES) {
      const { method, url } = concrete(route);
      const req = request(app)[method.toLowerCase() as "post"](url);
      const upload = route.endsWith("/versions") || route === "POST /api/projects" || route.startsWith("POST /api/tools/");
      const res = upload ? await req.attach("logo", png, "x.png") : await req.send({ name: "x", text: "x" });
      expect(res.status, route).toBe(403);
      expect(res.body, route).toEqual({ error: { code: "DEMO_MODE", message: DEMO_MESSAGE } });
    }
    expect(await snapshot(dir)).toEqual(before);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("writes are refused however the path is spelled (case, trailing slash, method override)", async () => {
    for (const url of ["/api/PROJECTS", "/api/projects/", "/API/settings", "/api/tools/favicons/", "/api/Tools/favicons", "/api/tools%2Ffavicons"]) {
      const res = await request(app).post(url).attach("logo", png, "x.png");
      expect(res.status, url).toBe(403);
    }
    const override = await request(app).post("/api/settings").set("X-HTTP-Method-Override", "GET").send({});
    expect(override.status).toBe(403);
  });

  it("every reviewed read works on the seeded data and writes nothing (fonts are the only network request)", async () => {
    const fetchSpy = vi.fn(async () => {
      throw new Error("offline");
    });
    vi.stubGlobal("fetch", fetchSpy);
    const before = await snapshot(dir);
    for (const route of REVIEWED_READS) {
      const { url } = concrete(route);
      const res = await request(app).get(url);
      expect(res.status, route).toBe(200);
    }
    expect(await snapshot(dir)).toEqual(before);
    for (const [url] of fetchSpy.mock.calls as unknown as [string][]) expect(String(url)).toMatch(/^https:\/\/fonts\.googleapis\.com\//);
  }, 60_000);

  it("the Tools refuse even a hostile upload instantly, before reading it", async () => {
    const hostile = fs.readFile(path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "hostile-use-fanout.svg"));
    const started = Date.now();
    for (const url of ["/api/tools/favicons", "/api/tools/background"]) {
      const res = await request(app).post(url).attach("logo", await hostile, { filename: "x.svg", contentType: "image/svg+xml" });
      expect(res.status, url).toBe(403);
      expect(res.body.error.code).toBe("DEMO_MODE");
    }
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe("demo mode: AI and settings", () => {
  it("getProvider never returns a real provider, even when one is injected or a key is configured", async () => {
    vi.stubEnv("GEMINI_API_KEY", "should-never-be-used");
    const withFake = createApp({ demo: true, dataDir: dir, hostCheck: false, rateLimit: false, provider: new FakeProvider() });
    for (const a of [app, withFake]) {
      const provider = await a.locals.ctx.getProvider();
      expect(provider.name).toBe("demo");
      await expect(provider.generateJson({ system: "", prompt: "", images: [], schema: {} as never })).rejects.toBeInstanceOf(DemoModeError);
    }
  });

  it("GET /api/settings reports no key and the demo flag, whatever settings.json and the env say", async () => {
    vi.stubEnv("GEMINI_API_KEY", "env-key");
    const own = await fs.mkdtemp(path.join(os.tmpdir(), "logobench-demo-settings-"));
    try {
      await fs.writeFile(path.join(own, "settings.json"), JSON.stringify({ provider: "gemini", geminiKey: "file-key" }));
      const a = createApp({ demo: true, dataDir: own, hostCheck: false, rateLimit: false });
      const res = await request(a).get("/api/settings");
      expect(res.status).toBe(200);
      expect(res.body.hasGeminiKey).toBe(false);
      expect(res.body.demo).toBe(true);
      expect(JSON.stringify(res.body)).not.toMatch(/key"\s*:\s*"/);
    } finally {
      await fs.rm(own, { recursive: true, force: true });
    }
  });

  it("never reads the new provider credentials and reports the fixed demo settings for every new field", async () => {
    vi.stubEnv("OPENAI_COMPAT_API_KEY", "DEMO-LEAK-OAI");
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "DEMO-LEAK-ACCOUNT");
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "DEMO-LEAK-TOKEN");
    vi.stubEnv("DEMO_MODE", "1");
    const { loadConfig } = await import("../src/config.js");
    const c = loadConfig();
    expect([c.geminiKey, c.openaiKey, c.cloudflareAccountId, c.cloudflareToken]).toEqual([undefined, undefined, undefined, undefined]);
    const own = await fs.mkdtemp(path.join(os.tmpdir(), "logobench-demo-settings-"));
    try {
      await fs.writeFile(
        path.join(own, "settings.json"),
        JSON.stringify({ provider: "cloudflare", backupProvider: "gemini", cloudflareModel: "@cf/a/b", openaiBaseUrl: "https://api.mistral.ai/v1" }),
      );
      const a = createApp({ demo: true, dataDir: own, hostCheck: false, rateLimit: false });
      const res = await request(a).get("/api/settings");
      expect(res.body).toMatchObject({
        provider: "gemini",
        backupProvider: null,
        openaiBaseUrl: "",
        openaiModel: "",
        cloudflareModel: "",
        cloudflareTransport: "openai",
        hasGeminiKey: false,
        hasOpenaiKey: false,
        hasCloudflareToken: false,
        hasCloudflareAccount: false,
        demo: true,
      });
      expect(JSON.stringify(res.body)).not.toMatch(/DEMO-LEAK/);
      const put = await request(a).put("/api/settings").send({ provider: "cloudflare" });
      expect(put.status).toBe(403);
      const provider = await a.locals.ctx.getProvider();
      expect(provider.name).toBe("demo");
    } finally {
      await fs.rm(own, { recursive: true, force: true });
    }
  });

  it("GET /api/config tells the web app it is a demo and where the source lives", async () => {
    const res = await request(app).get("/api/config");
    expect(res.body).toEqual({ demo: true, repoUrl: "https://github.com/arikurniawan7798/LogoBench" });
    const custom = createApp({ demo: true, dataDir: dir, hostCheck: false, rateLimit: false, repoUrl: "https://example.com/fork" });
    expect((await request(custom).get("/api/config")).body).toEqual({ demo: true, repoUrl: "https://example.com/fork" });
  });
});

describe("demo mode: health, host guard and rate limits", () => {
  it("health is 503 {ok:false, seeding:true} until the data is ready, then 200", async () => {
    let ready = false;
    const a = createApp({ demo: true, dataDir: dir, hostCheck: false, rateLimit: false, ready: () => ready });
    const early = await request(a).get("/api/health");
    expect(early.status).toBe(503);
    expect(early.body).toEqual({ ok: false, seeding: true });
    for (const p of ["/api/projects", "/api/config", `/api/projects/${ids.project}/report.pdf`]) {
      const res = await request(a).get(p);
      expect(res.status, p).toBe(503);
      expect(res.body, p).toEqual({ ok: false, seeding: true });
    }
    ready = true;
    expect((await request(a).get("/api/projects")).status).toBe(200);
    const later = await request(a).get("/api/health");
    expect(later.status).toBe(200);
    expect(later.body).toEqual({ ok: true });
  });

  it("the health check answers any Host (platform probes), everything else still needs an allowed Host", async () => {
    const a = createApp({ demo: true, dataDir: dir, hostCheck: { port: 8080, publicHosts: ["demo.example.com"] }, rateLimit: false });
    expect((await request(a).get("/api/health").set("Host", "10.0.0.7:8080")).status).toBe(200);
    expect((await request(a).get("/api/projects").set("Host", "10.0.0.7:8080")).status).toBe(403);
    expect((await request(a).get("/api/projects").set("Host", "demo.example.com")).status).toBe(200);
    const write = await request(a).post("/api/projects").set("Host", "demo.example.com").set("Origin", "https://demo.example.com").attach("logo", png, "x.png");
    expect(write.status).toBe(403);
    expect(write.body.error.code).toBe("DEMO_MODE");
  });

  it("rate limiting is on by default in demo mode", async () => {
    const a = createApp({ demo: true, dataDir: dir, hostCheck: false });
    let last = 0;
    for (let i = 0; i < 125 && last !== 429; i++) last = (await request(a).get("/api/mockups")).status;
    expect(last).toBe(429);
    // The web app's mode check and the health probe are never limited.
    expect((await request(a).get("/api/config")).status).toBe(200);
    expect((await request(a).get("/api/health")).status).toBe(200);
  }, 60_000);

  it("trustProxy sets Express's trust proxy hop count", () => {
    const a = createApp({ demo: true, dataDir: dir, hostCheck: false, trustProxy: 1 });
    expect(a.get("trust proxy")).toBe(1);
  });
});

describe("outside demo mode nothing changes", () => {
  it("config says demo:false, writes work, settings has no demo flag, no rate limit", async () => {
    const own = await fs.mkdtemp(path.join(os.tmpdir(), "logobench-nodemo-"));
    try {
      const a = createApp({ dataDir: own, hostCheck: false, provider: new FakeProvider() });
      expect((await request(a).get("/api/config")).body).toEqual({ demo: false });
      const created = await request(a).post("/api/projects").attach("logo", png, "x.png");
      expect(created.status).toBe(201);
      const settings = await request(a).get("/api/settings");
      expect(settings.body.demo).toBeUndefined();
      expect((await a.locals.ctx.getProvider()).name).toBe("fake");
      expect(a.get("trust proxy")).toBe(false);
      for (let i = 0; i < 130; i++) expect((await request(a).get("/api/mockups")).status).toBe(200);
      const health = await request(a).get("/api/health");
      expect(health.status).toBe(200);
    } finally {
      await fs.rm(own, { recursive: true, force: true });
    }
  }, 60_000);
});
