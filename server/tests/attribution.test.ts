import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { request } from "./helpers/request.js";
import { createApp } from "../src/app.js";
import { FakeProvider } from "../src/ai/fake.js";
import { FallbackProvider } from "../src/ai/fallback.js";
import { AiError, type AnsweredBy, type GenerateRequest, type Provider } from "../src/ai/provider.js";
import { cacheKey, readReview, writeReview } from "../src/review/cache.js";
import { PROMPT_VERSION } from "../src/review/review.js";
import { ADVANCED_PROMPT_VERSION } from "../src/review/prompts.js";
import type { AppContext } from "../src/context.js";

const dims = ["readability", "originality", "balance", "scalability", "misinterpretation"];
const good = (summary = "Looks solid.") => ({
  scores: Object.fromEntries(dims.map((d) => [d, { score: 6, reason: `${d} reason.` }])),
  personality: { presence: "calm", attitude: "friendly", formality: "casual", style: "geometric", tone: "warm", positioning: "mid-market" },
  summary,
});
const advanced = () => ({
  ...good(),
  fixes: [{ issue: "Thin strokes", fix: "Thicken them", priority: "high" }],
  checklist: [{ item: "Test at 16 px", done: false }],
  presentationIdeas: ["Show on a cup"],
});

/** A fake that reports a server-side model alias, like Cloudflare does. */
class AliasFake extends FakeProvider {
  answeredBy(): AnsweredBy {
    return { name: this.name, model: this.model, reportedModel: `${this.model}-served-alias` };
  }
}
class Failing implements Provider {
  constructor(readonly name: string, readonly model: string, private err: AiError) {}
  async generateJson<T>(_r: GenerateRequest<T>): Promise<T> {
    throw this.err;
  }
}

let dir: string;
let png: Buffer;
let png2: Buffer;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "logobench-attr-"));
  png = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 200, g: 30, b: 30 } } }).png().toBuffer();
  png2 = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 20, g: 30, b: 200 } } }).png().toBuffer();
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

async function setup(provider: Provider) {
  const app = createApp({ hostCheck: false, dataDir: dir, provider });
  const ctx: AppContext = app.locals.ctx;
  const id = (await ctx.projects.create(ctx, "p", { buffer: png, originalName: "a.png" })).id;
  return { app, ctx, id };
}

describe("review attribution and cache with a fallback chain", () => {
  it("single provider: POST and GET carry provider + model; the entry stores them", async () => {
    const fake = new FakeProvider([good()], { name: "gemini", model: "g-1" });
    const { app, ctx, id } = await setup(fake);
    const post = await request(app).post(`/api/projects/${id}/review`).send({});
    expect(post.body).toMatchObject({ cached: false, provider: "gemini", model: "g-1" });
    const get = await request(app).get(`/api/projects/${id}/review`);
    expect(get.body).toMatchObject({ cached: true, provider: "gemini", model: "g-1" });
    const stored = await readReview(ctx, id);
    expect(stored).toMatchObject({ provider: "gemini", model: "g-1", key: cacheKey(png, PROMPT_VERSION, "gemini", "g-1", "") });
  });

  it("the backup answers: stored under the backup's key with its name and reported model; the badge data says so", async () => {
    const primary = new Failing("cloudflare", "@cf/a/b", new AiError("QUOTA_EXHAUSTED", "used up", { resetsAt: "2026-12-16T00:00:00.000Z" }));
    const backup = new AliasFake([good("From the backup.")], { name: "gemini", model: "g-1" });
    const { app, ctx, id } = await setup(new FallbackProvider([primary, backup]));
    const post = await request(app).post(`/api/projects/${id}/review`).send({});
    expect(post.status).toBe(200);
    expect(post.body).toMatchObject({ cached: false, provider: "gemini", model: "g-1-served-alias" });
    const stored = await readReview(ctx, id);
    expect(stored?.key).toBe(cacheKey(png, PROMPT_VERSION, "gemini", "g-1", ""));
    expect(stored).toMatchObject({ provider: "gemini", model: "g-1-served-alias" });
    // A second request is a cache hit (the stored key matches the chain's backup), without calling anyone.
    const again = await request(app).post(`/api/projects/${id}/review`).send({});
    expect(again.body).toMatchObject({ cached: true, provider: "gemini", model: "g-1-served-alias", result: { summary: "From the backup." } });
    expect(backup.callCount).toBe(1);
    const get = await request(app).get(`/api/projects/${id}/review`);
    expect(get.body).toMatchObject({ provider: "gemini", model: "g-1-served-alias" });
  });

  it("chain lookup: a stored entry for the primary's key is a hit too", async () => {
    const primary = new FakeProvider([], { name: "cloudflare", model: "@cf/a/b" });
    const backup = new FakeProvider([], { name: "gemini", model: "g-1" });
    const { app, ctx, id } = await setup(new FallbackProvider([primary, backup]));
    await writeReview(ctx, id, { key: cacheKey(png, PROMPT_VERSION, "cloudflare", "@cf/a/b", ""), result: good("primary"), createdAt: "2026-01-01T00:00:00.000Z", provider: "cloudflare", model: "@cf/a/b" });
    const r = await request(app).post(`/api/projects/${id}/review`).send({});
    expect(r.body).toMatchObject({ cached: true, provider: "cloudflare", result: { summary: "primary" } });
    expect(primary.callCount + backup.callCount).toBe(0);
  });

  it("an entry from a provider outside the chain is a miss", async () => {
    const fake = new FakeProvider([good("fresh")], { name: "gemini", model: "g-1" });
    const { app, ctx, id } = await setup(fake);
    await writeReview(ctx, id, { key: cacheKey(png, PROMPT_VERSION, "ollama", "llava", ""), result: good("old"), createdAt: "2026-01-01T00:00:00.000Z" });
    const r = await request(app).post(`/api/projects/${id}/review`).send({});
    expect(r.body).toMatchObject({ cached: false, result: { summary: "fresh" } });
  });

  it("old entries without provider/model stay valid (cache hit and GET), just without attribution", async () => {
    const fake = new FakeProvider([], { name: "gemini", model: "g-1" });
    const { app, ctx, id } = await setup(fake);
    await writeReview(ctx, id, { key: cacheKey(png, PROMPT_VERSION, "gemini", "g-1", ""), result: good("legacy"), createdAt: "2026-01-01T00:00:00.000Z" });
    const post = await request(app).post(`/api/projects/${id}/review`).send({});
    expect(post.body).toEqual({ result: expect.objectContaining({ summary: "legacy" }), cached: true });
    const get = await request(app).get(`/api/projects/${id}/review`);
    expect(get.body).toEqual({ result: expect.objectContaining({ summary: "legacy" }), cached: true, createdAt: "2026-01-01T00:00:00.000Z" });
  });

  it("advanced review: POST and GET carry provider + model", async () => {
    const fake = new FakeProvider([advanced()], { name: "cloudflare", model: "@cf/x/y" });
    const { app, ctx, id } = await setup(fake);
    const post = await request(app).post(`/api/projects/${id}/advanced-review`).send({});
    expect(post.body).toMatchObject({ cached: false, provider: "cloudflare", model: "@cf/x/y" });
    const get = await request(app).get(`/api/projects/${id}/advanced`);
    expect(get.body).toMatchObject({ cached: true, provider: "cloudflare", model: "@cf/x/y" });
    const stored = await readReview(ctx, id, "advanced-review");
    expect(stored?.key).toBe(cacheKey(png, ADVANCED_PROMPT_VERSION, "cloudflare", "@cf/x/y", ""));
  });
});

describe("answeredBy on colors, type and compare", () => {
  it("colors/suggest and type/suggest report who answered", async () => {
    const primary = new Failing("openai-compatible (api.example)", "m", new AiError("RATE_LIMIT", "slow"));
    const backup = new FakeProvider([], { name: "gemini", model: "g-1" });
    const { app, id } = await setup(new FallbackProvider([primary, backup]));
    backup.enqueue({ main: undefined, swatches: [], summary: "Warm." });
    const colors = await request(app).post(`/api/projects/${id}/colors/suggest`).send({});
    expect(colors.status).toBe(200);
    expect(colors.body.answeredBy).toEqual({ provider: "gemini", model: "g-1" });
    backup.enqueue({ heading: "Inter", body: "Inter" });
    const type = await request(app).post(`/api/projects/${id}/type/suggest`).send({});
    expect(type.status).toBe(200);
    expect(type.body.answeredBy).toEqual({ provider: "gemini", model: "g-1" });
  });

  it("compare: POST and GET include answeredBy; compares stored without it still load", async () => {
    const fake = new AliasFake([], { name: "cloudflare", model: "@cf/x/y" });
    const { app, ctx, id } = await setup(fake);
    const id2 = (await ctx.projects.create(ctx, "q", { buffer: png2, originalName: "b.png" })).id;
    const s = { score: 6, reason: "ok" };
    const scores = Object.fromEntries(dims.map((d) => [d, s]));
    fake.enqueue({ scores: { A: scores, B: scores }, winner: "B", reason: "Cleaner.", notes: [] });
    const post = await request(app).post("/api/compares").send({ items: [{ projectId: id }, { projectId: id2 }] });
    expect(post.status).toBe(201);
    expect(post.body.answeredBy).toEqual({ provider: "cloudflare", model: "@cf/x/y-served-alias" });
    const get = await request(app).get(`/api/compares/${post.body.id}`);
    expect(get.body.answeredBy).toEqual({ provider: "cloudflare", model: "@cf/x/y-served-alias" });
    // legacy record
    const legacy = { ...post.body, id: "legacy-1" };
    delete legacy.answeredBy;
    await ctx.store.writeJson("compares/legacy-1.json", legacy);
    const old = await request(app).get("/api/compares/legacy-1");
    expect(old.status).toBe(200);
    expect(old.body.answeredBy).toBeUndefined();
  });
});
