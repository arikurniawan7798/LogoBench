import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { request } from "./helpers/request.js";
import { createApp } from "../src/app.js";
import { loadSettings } from "../src/settings.js";
import { loadConfig } from "../src/config.js";
import { FallbackProvider } from "../src/ai/fallback.js";
import { CloudflareProvider } from "../src/ai/cloudflare.js";
import { OpenAiCompatProvider } from "../src/ai/openai-compat.js";

const ENV = ["GEMINI_API_KEY", "OPENAI_COMPAT_API_KEY", "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN", "DEMO_MODE"] as const;
let saved: Record<string, string | undefined>;
let dir: string;

beforeEach(() => {
  saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  for (const k of ENV) delete process.env[k];
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "lb-providers-"));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

const base = { provider: "gemini", geminiModel: "g-model", ollamaModel: "o-model", ollamaUrl: "http://127.0.0.1:11434" };
const full = {
  ...base,
  provider: "cloudflare",
  backupProvider: "openai-compatible",
  openaiBaseUrl: "https://api.mistral.ai/v1/",
  openaiModel: "mistral-small-latest",
  cloudflareModel: "@cf/mistralai/mistral-small-3.1-24b-instruct",
  cloudflareTransport: "native",
};
const app = () => createApp({ hostCheck: false, dataDir: dir });

describe("settings: new provider fields", () => {
  it("defaults: no backup, no OpenAI-compatible endpoint or model, no Cloudflare model, openai transport, no secrets", async () => {
    const res = await request(app()).get("/api/settings");
    expect(res.body).toEqual({
      provider: "gemini",
      backupProvider: null,
      geminiModel: expect.any(String),
      ollamaModel: expect.any(String),
      ollamaUrl: "http://127.0.0.1:11434",
      openaiBaseUrl: "",
      openaiModel: "",
      cloudflareModel: "",
      cloudflareTransport: "openai",
      hasGeminiKey: false,
      hasOpenaiKey: false,
      hasCloudflareToken: false,
      hasCloudflareAccount: false,
    });
  });

  it("new fields round-trip (trailing slash trimmed) and take effect via getProvider", async () => {
    const a = app();
    const put = await request(a).put("/api/settings").send(full);
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({ ...full, openaiBaseUrl: "https://api.mistral.ai/v1" });
    const get = await request(createApp({ hostCheck: false, dataDir: dir })).get("/api/settings");
    expect(get.body).toMatchObject({ ...full, openaiBaseUrl: "https://api.mistral.ai/v1" });
    const p = await a.locals.ctx.getProvider();
    expect(p).toBeInstanceOf(FallbackProvider);
    expect(p.chain).toEqual([
      { name: "cloudflare", model: full.cloudflareModel },
      { name: "openai-compatible (api.mistral.ai)", model: "mistral-small-latest" },
    ]);
  });

  it("an old client that sends only the original four fields keeps the saved new fields", async () => {
    const a = app();
    await request(a).put("/api/settings").send(full).expect(200);
    await request(a).put("/api/settings").send({ ...base, provider: "cloudflare" }).expect(200);
    const get = await request(a).get("/api/settings");
    expect(get.body).toMatchObject({ backupProvider: "openai-compatible", cloudflareModel: full.cloudflareModel, cloudflareTransport: "native" });
  });

  it("an old settings.json (before the new providers) still loads", async () => {
    fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ provider: "ollama", geminiModel: "x", ollamaModel: "llava", ollamaUrl: "http://127.0.0.1:11434" }));
    const res = await request(app()).get("/api/settings");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ provider: "ollama", ollamaModel: "llava", backupProvider: null, cloudflareModel: "", cloudflareTransport: "openai" });
  });

  it("invalid hand-edited new fields fall back to defaults one by one", async () => {
    fs.writeFileSync(
      path.join(dir, "settings.json"),
      JSON.stringify({
        provider: "cloudflare",
        backupProvider: "cloudflare",
        openaiBaseUrl: "http://evil.example/v1",
        openaiModel: 42,
        cloudflareModel: "../../etc",
        cloudflareTransport: "carrier-pigeon",
        geminiModel: "kept",
      }),
    );
    const res = await request(app()).get("/api/settings");
    expect(res.body).toMatchObject({
      provider: "cloudflare",
      backupProvider: null,
      openaiBaseUrl: "",
      openaiModel: "",
      cloudflareModel: "",
      cloudflareTransport: "openai",
      geminiModel: "kept",
    });
  });

  it("a hand-edited paid OpenRouter model is dropped on load", async () => {
    fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ openaiBaseUrl: "https://openrouter.ai/api/v1", openaiModel: "openai/gpt-5" }));
    const s = await loadSettings(app().locals.ctx.store);
    expect(s.openaiModel).toBe("");
  });

  it("rejects bad input with 422 and never echoes secret-looking values", async () => {
    const a = app();
    const bad: [Record<string, unknown>, RegExp][] = [
      [{ ...full, provider: "openai" }, /provider/],
      [{ ...full, backupProvider: "cloudflare" }, /backup provider must differ/],
      [{ ...full, backupProvider: "nope" }, /backupProvider/],
      [{ ...full, openaiBaseUrl: "http://example.com/v1" }, /https/],
      [{ ...full, openaiBaseUrl: "https://user:PWSECRET999@example.com/v1" }, /user name or password/],
      [{ ...full, openaiBaseUrl: "https://example.com/v1?api_key=PWSECRET999" }, /query string/],
      [{ ...full, openaiBaseUrl: "ftp://example.com" }, /https/],
      [{ ...full, openaiBaseUrl: "javascript:alert(1)" }, /https/],
      [{ ...full, cloudflareModel: "llava" }, /cloudflareModel/],
      [{ ...full, cloudflareModel: "@cf/../x" }, /cloudflareModel/],
      [{ ...full, cloudflareTransport: "grpc" }, /cloudflareTransport/],
      [{ ...full, openaiBaseUrl: "https://openrouter.ai/api/v1", openaiModel: "anthropic/claude" }, /Only OpenRouter models ending in :free are allowed/],
      [{ ...full, openaiModel: "x\u0007" }, /control/],
    ];
    for (const [body, why] of bad) {
      const res = await request(a).put("/api/settings").send(body);
      expect(res.status, JSON.stringify(body)).toBe(422);
      expect(res.body.error).toMatch(why);
      expect(res.body.error).not.toContain("PWSECRET999");
    }
    expect(fs.existsSync(path.join(dir, "settings.json"))).toBe(false);
  });

  it("OpenRouter ':free' models are accepted", async () => {
    const res = await request(app()).put("/api/settings").send({ ...full, openaiBaseUrl: "https://openrouter.ai/api/v1", openaiModel: "google/gemma-3-27b-it:free" });
    expect(res.status).toBe(200);
  });

  it("switching to OpenRouter with a previously saved non-free model is refused", async () => {
    const a = app();
    await request(a).put("/api/settings").send(full).expect(200);
    const { openaiModel: _drop, ...noModel } = full;
    const res = await request(a).put("/api/settings").send({ ...noModel, openaiBaseUrl: "https://openrouter.ai/api/v1" });
    expect(res.status).toBe(422);
    expect(res.body.error).toMatch(/:free/);
  });

  it("keys, tokens and account ids for the new providers are refused by the settings API", async () => {
    const a = app();
    for (const field of ["openaiKey", "cloudflareToken", "cloudflareApiToken", "cloudflareAccountId", "apiKey"]) {
      const res = await request(a).put("/api/settings").send({ ...full, [field]: "PWSECRET999" });
      expect(res.status).toBe(422);
      expect(res.body.error).toMatch(/\.env/);
      expect(res.body.error).not.toContain("PWSECRET999");
    }
    expect(fs.existsSync(path.join(dir, "settings.json"))).toBe(false);
  });

  it("env credentials are reported only as booleans", async () => {
    process.env.OPENAI_COMPAT_API_KEY = "k1";
    process.env.CLOUDFLARE_ACCOUNT_ID = "acct";
    process.env.CLOUDFLARE_API_TOKEN = "tok";
    const res = await request(app()).get("/api/settings");
    expect(res.body).toMatchObject({ hasOpenaiKey: true, hasCloudflareAccount: true, hasCloudflareToken: true });
    expect(loadConfig().cloudflareToken).toBe("tok");
  });

  it("createProvider gets the env credentials", async () => {
    process.env.CLOUDFLARE_ACCOUNT_ID = "0123456789abcdef";
    process.env.CLOUDFLARE_API_TOKEN = "tok";
    process.env.OPENAI_COMPAT_API_KEY = "k1";
    const s = await loadSettings(app().locals.ctx.store);
    expect(s).toMatchObject({ cloudflareAccountId: "0123456789abcdef", cloudflareToken: "tok", openaiKey: "k1" });
    const a = app();
    await request(a).put("/api/settings").send({ ...full, backupProvider: null }).expect(200);
    expect(await a.locals.ctx.getProvider()).toBeInstanceOf(CloudflareProvider);
    await request(a).put("/api/settings").send({ ...full, provider: "openai-compatible", backupProvider: null }).expect(200);
    expect(await a.locals.ctx.getProvider()).toBeInstanceOf(OpenAiCompatProvider);
  });
});

/* ---------------- secrets never leak anywhere ---------------- */

const SECRETS = {
  GEMINI_API_KEY: "GEMSECRET-aa11bb22cc33",
  OPENAI_COMPAT_API_KEY: "OAISECRET-dd44ee55ff66",
  CLOUDFLARE_ACCOUNT_ID: "f00dfacecafe1234f00dfacecafe1234",
  CLOUDFLARE_API_TOKEN: "CFSECRET-gg77hh88ii99",
};
const FILE_SECRET = "FILESECRET-jj00kk11";

describe("secrets never appear in API responses, error bodies or logs", () => {
  it("settings GET/PUT, review/advanced/colors/type/compare error bodies, and console output", async () => {
    Object.assign(process.env, SECRETS);
    // settings.json with a saved Gemini key plus junk secret fields a user might hand-edit in.
    fs.writeFileSync(
      path.join(dir, "settings.json"),
      JSON.stringify({ ...base, geminiKey: FILE_SECRET, cloudflareToken: FILE_SECRET, openaiKey: FILE_SECRET, apiKey: FILE_SECRET }),
    );
    const all = [...Object.values(SECRETS), FILE_SECRET];
    // Every upstream answer echoes back whatever secret it was sent (URL, headers), with assorted statuses.
    const statuses = [400, 401, 403, 404, 429, 500];
    const catalogInits: string[] = [];
    let n = 0;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const sent = `${url} ${JSON.stringify(init?.headers ?? {})}`;
      if (String(url) === "https://openrouter.ai/api/v1/models") {
        // The public catalogue: must never receive a key.
        catalogInits.push(JSON.stringify(init ?? {}));
        return new Response(
          JSON.stringify({
            data: [{ id: "meta/muse-ember-1.1:free", pricing: { prompt: "0", completion: "0" }, architecture: { input_modalities: ["text", "image"] } }],
          }),
          { status: 200 },
        );
      }
      if (String(url).includes("/ai/models/search")) {
        return new Response(JSON.stringify({ success: true, result: [{ name: "@cf/mistralai/mistral-small-3.1-24b-instruct", properties: [] }] }), { status: 200 });
      }
      const status = statuses[n++ % statuses.length]!;
      const msg = `echo ${all.filter((x) => sent.includes(x)).join(" ")} url=${url}`;
      return new Response(JSON.stringify({ error: { message: msg }, errors: [{ code: 1, message: msg }] }), { status, headers: { "retry-after": "1" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const logs: string[] = [];
    for (const m of ["log", "warn", "error", "info", "debug"] as const) {
      vi.spyOn(console, m).mockImplementation((...args: unknown[]) => {
        logs.push(args.map((x) => (x instanceof Error ? `${x.message} ${x.stack}` : typeof x === "string" ? x : JSON.stringify(x))).join(" "));
      });
    }
    const a = createApp({ hostCheck: false, dataDir: dir, providerDeps: { sleep: async () => {} } });
    const ctx = a.locals.ctx;
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 200, g: 10, b: 10 } } }).png().toBuffer();
    const id = (await ctx.projects.create(ctx, "p", { buffer: png, originalName: "a.png" })).id;
    const id2 = (await ctx.projects.create(ctx, "q", { buffer: png, originalName: "b.png" })).id;

    const bodies: string[] = [];
    const hit = async (r: Promise<{ status: number; body: unknown; headers: Record<string, string> }>) => {
      const res = await r;
      bodies.push(JSON.stringify(res.body), JSON.stringify(res.headers));
      return res;
    };
    await hit(request(a).get("/api/settings"));
    const configs = [
      { ...full, backupProvider: null, provider: "gemini" },
      { ...full, backupProvider: null, provider: "openai-compatible" },
      { ...full, backupProvider: null, provider: "cloudflare" },
      { ...full, backupProvider: null, provider: "cloudflare", cloudflareTransport: "openai" },
      { ...full, provider: "cloudflare", backupProvider: "openai-compatible" },
      { ...full, provider: "openai-compatible", backupProvider: "gemini" },
      { ...full, provider: "openai-compatible", backupProvider: "cloudflare", openaiBaseUrl: "https://openrouter.ai/api/v1", openaiModel: "meta/muse-ember-1.1:free" },
    ];
    for (const cfg of configs) {
      const put = await hit(request(a).put("/api/settings").send(cfg));
      expect(put.status).toBe(200);
      for (let i = 0; i < 3; i++) {
        const r = await hit(request(a).post(`/api/projects/${id}/review`).send({ force: true }));
        expect(r.status).toBeGreaterThanOrEqual(400);
        await hit(request(a).post(`/api/projects/${id}/advanced-review`).send({ force: true }));
        await hit(request(a).post(`/api/projects/${id}/colors/suggest`).send({}));
        await hit(request(a).post(`/api/projects/${id}/type/suggest`).send({}));
        await hit(request(a).post(`/api/compares`).send({ items: [{ projectId: id }, { projectId: id2 }] }));
      }
    }
    await hit(request(a).get("/api/settings"));
    expect(fetchMock).toHaveBeenCalled();
    // Each secret was really sent somewhere (so the echo test is meaningful), except the env Gemini key, which the
    // saved key in settings.json overrides.
    const sentAll = fetchMock.mock.calls.map(([u, i]) => `${u} ${JSON.stringify(i?.headers ?? {})}`).join(" ");
    for (const s of [FILE_SECRET, SECRETS.OPENAI_COMPAT_API_KEY, SECRETS.CLOUDFLARE_ACCOUNT_ID, SECRETS.CLOUDFLARE_API_TOKEN]) {
      expect(sentAll).toContain(s);
    }
    expect(catalogInits.length).toBeGreaterThan(0);
    for (const s of Object.values(SECRETS)) expect(catalogInits.join(" ")).not.toContain(s);
    const haystack = [...bodies, ...logs].join("\n");
    for (const s of all) expect(haystack, s).not.toContain(s);
    // The responses did carry real error messages (not a blanket 500).
    expect(haystack).toMatch(/BAD_KEY|RATE_LIMIT|NETWORK|BAD_MODEL|BAD_OUTPUT/);
  }, 30_000);
});
