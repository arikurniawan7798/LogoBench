import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import { OpenAiCompatProvider } from "../src/ai/openai-compat.js";
import {
  OpenRouterCatalog,
  OPENROUTER_CATALOG_URL,
  OR_CATALOG_FAILED,
  OR_NO_IMAGE,
  OR_NOT_FOUND,
  OR_NOT_FREE,
  OR_PAID_MESSAGE,
  OR_RATE_LIMITED,
  catalogProblem,
} from "../src/ai/openrouter.js";
import { OPENROUTER_FREE_ONLY } from "../src/ai/baseurl.js";
import { FallbackProvider } from "../src/ai/fallback.js";
import { FakeProvider } from "../src/ai/fake.js";
import { AiError, answeredByOf, attributionOf } from "../src/ai/provider.js";

const KEY = "sk-or-v1-TESTSECRET-4455";
const BASE = "https://openrouter.ai/api/v1";
const schema = z.object({ score: z.number() });
const req = { system: "s", prompt: "p", images: [{ mime: "image/png", bytes: Buffer.from("png") }], schema };
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

const FREE_PRICING = { prompt: "0", completion: "0", request: "0", image: "0", web_search: "0", internal_reasoning: "0" };
const model = (id: string, o: { pricing?: Record<string, unknown> | null; mods?: string[] } = {}) => ({
  id,
  pricing: o.pricing === null ? undefined : (o.pricing ?? FREE_PRICING),
  architecture: { input_modalities: o.mods ?? ["text", "image"] },
});
const CATALOG = [
  model("meta/muse-ember-1.1:free"),
  model("nvidia/nemotron-3.5-super-vl:free", { pricing: { prompt: "0.0", completion: "0.000" } }),
  model("sneaky/paid-but-named:free", { pricing: { prompt: "0.0000005", completion: "0.0000015" } }),
  model("sneaky/image-costs:free", { pricing: { ...FREE_PRICING, image: "0.001" } }),
  model("text/only:free", { mods: ["text"] }),
  model("openrouter/free", { pricing: { prompt: "-1", completion: "-1" } }),
];

function router(opts: { catalog?: () => Response | Promise<Response>; chat?: () => Response | Promise<Response> } = {}) {
  return vi.fn(async (url: string, _init?: RequestInit) => {
    if (url === OPENROUTER_CATALOG_URL) return opts.catalog ? opts.catalog() : json(200, { data: CATALOG });
    return opts.chat
      ? opts.chat()
      : json(200, {
          id: "gen-1",
          provider: "Meta",
          model: "meta/muse-ember-1.1:free",
          choices: [{ finish_reason: "stop", message: { role: "assistant", content: '{"score": 7}', refusal: null, reasoning: "hm", reasoning_details: [] } }],
          usage: { prompt_tokens: 900, completion_tokens: 760, cost: 0 },
        });
  });
}
const catalogCalls = (f: ReturnType<typeof router>) => f.mock.calls.filter(([u]) => u === OPENROUTER_CATALOG_URL);
const chatCalls = (f: ReturnType<typeof router>) => f.mock.calls.filter(([u]) => u !== OPENROUTER_CATALOG_URL);

function mk(f: any, o: Partial<ConstructorParameters<typeof OpenAiCompatProvider>[0]> = {}) {
  const sleep = vi.fn(async (_ms: number) => {});
  const p = new OpenAiCompatProvider({
    baseUrl: BASE,
    model: "meta/muse-ember-1.1:free",
    apiKey: KEY,
    fetch: f,
    sleep,
    retries: 1,
    now: () => new Date("2026-12-16T10:00:00Z"),
    openRouterCatalog: new OpenRouterCatalog(),
    ...o,
  });
  return { p, sleep };
}

describe("catalogProblem (free = every listed price exactly zero, plus image input)", () => {
  it.each([
    ["free with image", model("a:free"), null],
    ["zero written as 0.0 / 0.000 / number 0", model("a:free", { pricing: { prompt: "0.0", completion: 0, image: "0.000" } }), null],
    ["missing entry", undefined, OR_NOT_FOUND],
    ["':free' id but a non-zero prompt price", model("a:free", { pricing: { prompt: "0.0000005", completion: "0" } }), OR_NOT_FREE],
    ["non-zero completion", model("a:free", { pricing: { prompt: "0", completion: "0.01" } }), OR_NOT_FREE],
    ["non-zero image price", model("a:free", { pricing: { ...FREE_PRICING, image: "0.001" } }), OR_NOT_FREE],
    ["non-zero request price", model("a:free", { pricing: { ...FREE_PRICING, request: "0.02" } }), OR_NOT_FREE],
    ["non-zero cache read", model("a:free", { pricing: { ...FREE_PRICING, input_cache_read: "0.1" } }), OR_NOT_FREE],
    ["router price -1", model("a:free", { pricing: { prompt: "-1", completion: "-1" } }), OR_NOT_FREE],
    ["missing completion price", model("a:free", { pricing: { prompt: "0" } }), OR_NOT_FREE],
    ["no pricing at all", model("a:free", { pricing: null }), OR_NOT_FREE],
    ["non-numeric price", model("a:free", { pricing: { prompt: "free", completion: "0" } }), OR_NOT_FREE],
    ["text only", model("a:free", { mods: ["text"] }), OR_NO_IMAGE],
  ] as const)("%s", (_l, entry, expected) => {
    expect(catalogProblem(entry as never)).toBe(expected);
  });
});

describe("OpenRouter free-model guard", () => {
  it("looks the model up in the public catalogue WITHOUT the key, then calls the model with the key and X-Title", async () => {
    const f = router();
    const { p } = mk(f);
    await expect(p.generateJson(req)).resolves.toEqual({ score: 7 });
    const [url, init] = catalogCalls(f)[0]!;
    expect(url).toBe("https://openrouter.ai/api/v1/models");
    expect(JSON.stringify(init)).not.toContain(KEY);
    expect(Object.keys((init!.headers ?? {}) as Record<string, string>).map((h) => h.toLowerCase())).not.toContain("authorization");
    const [chatUrl, chatInit] = chatCalls(f)[0]!;
    expect(chatUrl).toBe("https://openrouter.ai/api/v1/chat/completions");
    const h = chatInit!.headers as Record<string, string>;
    expect(h.authorization).toBe(`Bearer ${KEY}`);
    expect(h["x-title"]).toBe("LogoBench");
    expect(Object.keys(h).map((k) => k.toLowerCase())).not.toContain("referer");
  });

  it.each([
    ["a ':free' id with non-zero pricing", "sneaky/paid-but-named:free", OR_NOT_FREE],
    ["a ':free' id with a non-zero image price", "sneaky/image-costs:free", OR_NOT_FREE],
    ["a text-only model", "text/only:free", OR_NO_IMAGE],
    ["a model missing from the catalogue", "ghost/model:free", OR_NOT_FOUND],
  ])("refuses %s without ever calling the model, and without falling back", async (_l, id, message) => {
    const f = router();
    const { p, sleep } = mk(f, { model: id });
    await expect(p.generateJson(req)).rejects.toMatchObject({ code: "BAD_MODEL", message });
    expect(chatCalls(f)).toHaveLength(0);
    expect(sleep).not.toHaveBeenCalled();
    const backup = new FakeProvider([{ score: 1 }]);
    await expect(new FallbackProvider([mk(router(), { model: id }).p, backup]).generateJson(req)).rejects.toMatchObject({ code: "BAD_MODEL" });
    expect(backup.callCount).toBe(0);
  });

  it("the ':free' id rule still applies first (openrouter/free and paid ids never reach the catalogue)", async () => {
    for (const id of ["openrouter/free", "openai/gpt-5"]) {
      const f = router();
      await expect(mk(f, { model: id }).p.generateJson(req)).rejects.toMatchObject({ code: "BAD_MODEL", message: OPENROUTER_FREE_ONLY });
      expect(f).not.toHaveBeenCalled();
    }
  });

  it("no key -> NO_KEY before any network call (not even the catalogue)", async () => {
    const f = router();
    await expect(mk(f, { apiKey: undefined }).p.generateJson(req)).rejects.toMatchObject({ code: "NO_KEY" });
    expect(f).not.toHaveBeenCalled();
  });

  it.each([
    ["network error", () => Promise.reject(new TypeError("fetch failed"))],
    ["HTTP 500", () => json(500, {})],
    ["HTTP 429", () => json(429, {})],
    ["no data list", () => json(200, { models: [] })],
    ["not JSON", () => new Response("<html>", { status: 200 })],
  ])("a failed catalogue lookup (%s) fails closed and is not cached", async (_l, catalog) => {
    const f = router({ catalog: catalog as () => Response });
    const shared = new OpenRouterCatalog();
    for (let i = 0; i < 2; i++) {
      const err = await mk(f, { openRouterCatalog: shared }).p.generateJson(req).catch((e) => e);
      expect(err).toBeInstanceOf(AiError);
      expect(err).toMatchObject({ code: "BAD_MODEL", message: OR_CATALOG_FAILED });
      expect(err.message).not.toContain(KEY);
    }
    expect(catalogCalls(f)).toHaveLength(2);
    expect(chatCalls(f)).toHaveLength(0);
  });

  it("the catalogue is fetched once per hour for any number of requests and models", async () => {
    const f = router();
    const shared = new OpenRouterCatalog();
    let now = new Date("2026-12-16T10:00:00Z");
    for (let i = 0; i < 4; i++) await mk(f, { openRouterCatalog: shared, now: () => now }).p.generateJson(req);
    await mk(f, { openRouterCatalog: shared, now: () => now, model: "nvidia/nemotron-3.5-super-vl:free" }).p.generateJson(req);
    expect(catalogCalls(f)).toHaveLength(1);
    expect(chatCalls(f)).toHaveLength(5);
    now = new Date(now.getTime() + 61 * 60_000);
    await mk(f, { openRouterCatalog: shared, now: () => now }).p.generateJson(req);
    expect(catalogCalls(f)).toHaveLength(2);
  });

  it("other hosts never consult the OpenRouter catalogue", async () => {
    const f = router();
    await mk(f, { baseUrl: "https://api.mistral.ai/v1", model: "mistral-small-latest" }).p.generateJson(req);
    expect(catalogCalls(f)).toHaveLength(0);
  });
});

describe("OpenRouter replies and errors", () => {
  it("records the upstream provider; the attribution reads 'model via Meta'", async () => {
    const f = router();
    const { p } = mk(f);
    await p.generateJson(req);
    expect(p.lastCall).toMatchObject({ upstreamProvider: "Meta", reportedModel: "meta/muse-ember-1.1:free" });
    expect(answeredByOf(p)).toMatchObject({ name: "openai-compatible (openrouter.ai)", via: "Meta" });
    expect(attributionOf(p)).toEqual({ provider: "openai-compatible (openrouter.ai)", model: "meta/muse-ember-1.1:free via Meta" });
  });

  it("a long or odd provider value is ignored", async () => {
    const f = router({
      chat: () => json(200, { provider: "x".repeat(200), choices: [{ finish_reason: "stop", message: { content: '{"score": 1}' } }] }),
    });
    const { p } = mk(f);
    await p.generateJson(req);
    expect(p.lastCall?.upstreamProvider).toBeUndefined();
  });

  it("upstream 'temporarily rate-limited' 429 -> RATE_LIMIT with the free-model message, backoff, then the backup", async () => {
    const f = router({
      chat: () => json(429, { error: { message: "google/gemma-4-31b-it:free is temporarily rate-limited upstream. Please retry shortly.", code: 429 } }),
    });
    const { p, sleep } = mk(f, { model: "meta/muse-ember-1.1:free", retries: 2 });
    await expect(p.generateJson(req)).rejects.toMatchObject({ code: "RATE_LIMIT", message: OR_RATE_LIMITED });
    expect(sleep).toHaveBeenCalledTimes(2);
    const backup = new FakeProvider([{ score: 4 }], { name: "gemini", model: "g" });
    await expect(new FallbackProvider([mk(f, { retries: 0 }).p, backup]).generateJson(req)).resolves.toEqual({ score: 4 });
  });

  it.each([
    [402, "Insufficient credits. Add more using https://openrouter.ai/credits"],
    [400, "This model requires credits"],
    [403, "Requires credits to use this model"],
  ])("%s %s -> BAD_MODEL 'would need paid credits', never retried, never sent to the backup", async (status, message) => {
    const f = router({ chat: () => json(status, { error: { message, code: status } }) });
    const { p, sleep } = mk(f, { retries: 3 });
    await expect(p.generateJson(req)).rejects.toMatchObject({ code: "BAD_MODEL", message: OR_PAID_MESSAGE });
    expect(chatCalls(f)).toHaveLength(1);
    expect(sleep).not.toHaveBeenCalled();
    const backup = new FakeProvider([{ score: 4 }]);
    await expect(new FallbackProvider([mk(f, { retries: 0 }).p, backup]).generateJson(req)).rejects.toMatchObject({ code: "BAD_MODEL" });
    expect(backup.callCount).toBe(0);
  });

  it("the free daily cap is QUOTA_EXHAUSTED (switches to the backup at once)", async () => {
    const f = router({
      chat: () => json(429, { error: { message: "Rate limit exceeded: free-models-per-day. Add 10 credits to unlock 1000 free model requests per day" } }),
    });
    await expect(mk(f).p.generateJson(req)).rejects.toMatchObject({ code: "QUOTA_EXHAUSTED", resetsAt: "2026-12-17T00:00:00.000Z" });
  });

  it("empty content with reasoning_details, or finish_reason 'length', is the 'cut off' error after one doubled-budget retry", async () => {
    const f = router({
      chat: () => json(200, { choices: [{ finish_reason: "stop", message: { content: "", reasoning: null, reasoning_details: [{ type: "reasoning.text", text: "{\"score\": 1}" }] } }] }),
    });
    const err = await mk(f).p.generateJson(req).catch((e) => e);
    expect(err.message).toMatch(/cut off before the JSON finished/);
    expect(chatCalls(f).map(([, i]) => JSON.parse(String(i!.body)).max_tokens)).toEqual([4096, 8192]);
  });
});
