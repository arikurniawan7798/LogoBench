import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import {
  CloudflareProvider,
  CloudflareCatalog,
  CLOUDFLARE_PAID_MESSAGE,
  CATALOG_FAILED,
  DEFAULT_CLOUDFLARE_TRANSPORT,
  isCloudflareModelId,
} from "../src/ai/cloudflare.js";
import { AiError } from "../src/ai/provider.js";
import { UNSUPPORTED_REQUEST_MESSAGE } from "../src/ai/openai-compat.js";
import { FallbackProvider } from "../src/ai/fallback.js";
import { FakeProvider } from "../src/ai/fake.js";

const ACCOUNT = "0123456789abcdef0123456789abcdef";
const TOKEN = "CF-SECRET-TOKEN-55512";
const MODEL = "@cf/mistralai/mistral-small-3.1-24b-instruct";
const schema = z.object({ score: z.number() });
const IMG = Buffer.from("png");
const req = { system: "sys", prompt: "go", images: [{ mime: "image/png", bytes: IMG }], schema };
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

const catalogEntry = (name: string, paid = false) => ({
  name,
  task: { name: "Text Generation" },
  description: "vision capable",
  properties: paid ? [{ property_id: "require_workers_paid", value: "true" }] : [{ property_id: "context_window", value: "128000" }],
});
const catalogOk = (entries: unknown[]) => json(200, { success: true, result: entries, errors: [], messages: [] });

/** Routes catalog lookups and model calls to separate mocks. */
function router(opts: { catalog?: () => Response | Promise<Response>; run?: () => Response | Promise<Response> }) {
  return vi.fn(async (url: string, _init?: RequestInit) => {
    if (String(url).includes("/ai/models/search")) return opts.catalog ? opts.catalog() : catalogOk([catalogEntry(MODEL)]);
    return opts.run ? opts.run() : json(200, { choices: [{ message: { content: '{"score": 7}' } }] });
  });
}
const runCalls = (f: ReturnType<typeof router>) => f.mock.calls.filter(([u]) => !String(u).includes("/ai/models/search"));
const catalogCalls = (f: ReturnType<typeof router>) => f.mock.calls.filter(([u]) => String(u).includes("/ai/models/search"));

const NOW = new Date("2026-12-15T22:30:00Z");
function mk(f: any, o: Partial<ConstructorParameters<typeof CloudflareProvider>[0]> = {}) {
  const sleep = vi.fn(async (_ms: number) => {});
  const p = new CloudflareProvider({
    accountId: ACCOUNT,
    apiToken: TOKEN,
    model: MODEL,
    fetch: f,
    sleep,
    retries: 1,
    now: () => NOW,
    catalog: new CloudflareCatalog(),
    ...o,
  });
  return { p, sleep };
}

describe("CloudflareProvider credentials and model id", () => {
  it("missing env credentials -> NO_KEY naming both variables, before any network call", async () => {
    const f = router({});
    for (const o of [{ accountId: undefined }, { apiToken: undefined }, { accountId: undefined, apiToken: undefined }]) {
      const err = await mk(f, o).p.generateJson(req).catch((e) => e);
      expect(err).toMatchObject({ code: "NO_KEY" });
      expect(err.message).toMatch(/CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in \.env/);
    }
    expect(f).not.toHaveBeenCalled();
  });

  it("no model chosen, or a malformed id -> BAD_MODEL before any network call", async () => {
    const f = router({});
    for (const model of ["", "llava", "@cf/../../accounts", "@cf/a/b?x=1", "@cf/a/b#c", "https://evil/@cf/a/b", "@cf/a//b", "@cf/a/b c"]) {
      await expect(mk(f, { model }).p.generateJson(req), model).rejects.toMatchObject({ code: "BAD_MODEL" });
    }
    expect(f).not.toHaveBeenCalled();
  });

  it("model id allow-list", () => {
    expect(isCloudflareModelId(MODEL)).toBe(true);
    expect(isCloudflareModelId("@cf/meta/llama-3.2-11b-vision-instruct")).toBe(true);
    expect(isCloudflareModelId("@cf/moondream/moondream3.1-9B-A2B")).toBe(true);
    expect(isCloudflareModelId("@cf/a/..")).toBe(false);
    expect(isCloudflareModelId("@cf/a")).toBe(false);
  });

  it("a malformed account id is refused without echoing it", async () => {
    const f = router({});
    const err = await mk(f, { accountId: "abc/../../x" }).p.generateJson(req).catch((e) => e);
    expect(err).toMatchObject({ code: "BAD_KEY" });
    expect(err.message).not.toContain("abc/../../x");
    expect(f).not.toHaveBeenCalled();
  });

  it("default transport is a single constant", () => {
    expect(DEFAULT_CLOUDFLARE_TRANSPORT).toBe("openai");
    expect(mk(router({})).p.transport).toBe("openai");
  });
});

describe("CloudflareProvider free-only catalog guard", () => {
  it("looks the model up in the account's catalog with the token, then calls the model", async () => {
    const f = router({});
    await expect(mk(f).p.generateJson(req)).resolves.toEqual({ score: 7 });
    const [url, init] = catalogCalls(f)[0]!;
    expect(String(url)).toBe(
      `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/models/search?search=mistral-small-3.1-24b-instruct&per_page=50`,
    );
    expect((init!.headers as Record<string, string>).authorization).toBe(`Bearer ${TOKEN}`);
    expect(runCalls(f)).toHaveLength(1);
  });

  it("a model flagged require_workers_paid is refused without ever calling the model", async () => {
    const f = router({ catalog: () => catalogOk([catalogEntry("@cf/other/model"), catalogEntry(MODEL, true)]) });
    await expect(mk(f).p.generateJson(req)).rejects.toMatchObject({ code: "BAD_MODEL", message: CLOUDFLARE_PAID_MESSAGE });
    expect(runCalls(f)).toHaveLength(0);
  });

  it("a model missing from the catalog (only near matches) is refused", async () => {
    const f = router({ catalog: () => catalogOk([catalogEntry(`${MODEL}-v2`), catalogEntry("@cf/x/mistral-small-3.1-24b-instruct")]) });
    await expect(mk(f).p.generateJson(req)).rejects.toMatchObject({ code: "BAD_MODEL", message: expect.stringMatching(/not found in your Cloudflare catalog/) });
    expect(runCalls(f)).toHaveLength(0);
  });

  it.each([
    ["network error", () => Promise.reject(new TypeError("fetch failed"))],
    ["401", () => json(401, { success: false, errors: [{ code: 10000, message: "Authentication error" }] })],
    ["403", () => json(403, { success: false, errors: [] })],
    ["500", () => json(500, {})],
    ["success:false", () => json(200, { success: false, errors: [{ code: 1, message: "x" }], result: null })],
    ["non-JSON", () => new Response("<html>", { status: 200 })],
    ["result not a list", () => json(200, { success: true, result: {} })],
  ])("a failed lookup (%s) fails closed and is not cached", async (_label, catalog) => {
    const f = router({ catalog: catalog as () => Response });
    const shared = new CloudflareCatalog();
    for (let i = 0; i < 2; i++) {
      const err = await mk(f, { catalog: shared }).p.generateJson(req).catch((e) => e);
      expect(err).toBeInstanceOf(AiError);
      expect(err.code).toBe("BAD_MODEL");
      expect(err.message).toContain(CATALOG_FAILED);
      expect(err.message).not.toContain(TOKEN);
      expect(err.message).not.toContain(ACCOUNT);
    }
    expect(catalogCalls(f)).toHaveLength(2);
    expect(runCalls(f)).toHaveLength(0);
  });

  it("a free model's verdict is cached for an hour across provider instances (one catalog call for many requests)", async () => {
    const f = router({});
    const shared = new CloudflareCatalog();
    let now = NOW;
    for (let i = 0; i < 5; i++) await mk(f, { catalog: shared, now: () => now }).p.generateJson(req);
    expect(catalogCalls(f)).toHaveLength(1);
    expect(runCalls(f)).toHaveLength(5);
    now = new Date(NOW.getTime() + 59 * 60_000);
    await mk(f, { catalog: shared, now: () => now }).p.generateJson(req);
    expect(catalogCalls(f)).toHaveLength(1);
    now = new Date(NOW.getTime() + 61 * 60_000);
    await mk(f, { catalog: shared, now: () => now }).p.generateJson(req);
    expect(catalogCalls(f)).toHaveLength(2);
    // another model is looked up separately
    await mk(f, { catalog: shared, model: "@cf/qwen/qwen3.8-27b" }).p.generateJson(req).catch(() => {});
    expect(catalogCalls(f)).toHaveLength(3);
  });
});

describe("CloudflareProvider transports", () => {
  it("openai: POST .../ai/v1/chat/completions, model in the body, image as a data URL, max_tokens set, no JSON mode", async () => {
    const f = router({});
    await mk(f, { transport: "openai" }).p.generateJson(req);
    const [url, init] = runCalls(f)[0]!;
    expect(url).toBe(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/v1/chat/completions`);
    expect((init!.headers as Record<string, string>).authorization).toBe(`Bearer ${TOKEN}`);
    const b = JSON.parse(String(init!.body));
    expect(b.model).toBe(MODEL);
    expect(b.max_tokens).toBeGreaterThanOrEqual(4096);
    expect(b.response_format).toBeUndefined();
    expect(b.messages[1].content[1].image_url.url).toBe(`data:image/png;base64,${IMG.toString("base64")}`);
  });

  it("native: POST .../ai/run/@cf/... with the slashes unencoded, messages in the body, no model field", async () => {
    const f = router({ run: () => json(200, { result: { response: '{"score": 2}', usage: { prompt_tokens: 5, completion_tokens: 6, total_tokens: 11, neurons: 3.2 } }, success: true, errors: [], messages: [] }) });
    const { p } = mk(f, { transport: "native" });
    await expect(p.generateJson(req)).resolves.toEqual({ score: 2 });
    const [url, init] = runCalls(f)[0]!;
    expect(url).toBe(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/run/${MODEL}`);
    const b = JSON.parse(String(init!.body));
    expect(b.model).toBeUndefined();
    expect(b.max_tokens).toBeGreaterThanOrEqual(4096);
    expect(b.messages[1].content[0]).toEqual({ type: "text", text: "go" });
    expect(p.lastCall?.usage).toEqual({ promptTokens: 5, completionTokens: 6, totalTokens: 11, neurons: 3.2 });
  });

  it("reports the model the server actually used (alias) for attribution", async () => {
    const f = router({ run: () => json(200, { result: { response: '{"score": 2}', model: "@cf/meta/llama-3.1-8b-fast-v2" }, success: true }) });
    const { p } = mk(f, { transport: "native" });
    await p.generateJson(req);
    expect(p.answeredBy()).toEqual({ name: "cloudflare", model: MODEL, reportedModel: "@cf/meta/llama-3.1-8b-fast-v2" });
  });

  it("native error envelope {success:false, errors:[...]} on a 200 is an error, not a reply", async () => {
    const f = router({ run: () => json(200, { success: false, errors: [{ code: 5006, message: "Bad input" }], result: null }) });
    await expect(mk(f, { transport: "native", retries: 0 }).p.generateJson(req)).rejects.toMatchObject({ code: "BAD_OUTPUT" });
  });
});

describe("CloudflareProvider errors", () => {
  it.each(["openai", "native"] as const)("%s: daily allowance used up -> QUOTA_EXHAUSTED at once, resetsAt next 00:00 UTC, no waiting", async (transport) => {
    const f = router({
      run: () => json(429, { success: false, errors: [{ code: 4006, message: "you have used up your daily free allocation of 10,000 neurons, please upgrade to Cloudflare's Workers Paid plan if you would like to continue usage." }] }),
    });
    const { p, sleep } = mk(f, { transport });
    const err = await p.generateJson(req).catch((e) => e);
    expect(err).toMatchObject({ code: "QUOTA_EXHAUSTED", resetsAt: "2026-12-16T00:00:00.000Z" });
    expect(err.message).toMatch(/00:00 UTC/);
    expect(err.message).toMatch(/about 1 h 30 min/);
    expect(runCalls(f)).toHaveLength(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("an ordinary 429 stays RATE_LIMIT (retried with backoff)", async () => {
    let n = 0;
    const f = router({ run: () => (n++ === 0 ? json(429, { success: false, errors: [{ code: 3040, message: "Capacity temporarily exceeded" }] }) : json(200, { result: { response: '{"score": 1}' }, success: true })) });
    const { p, sleep } = mk(f);
    await expect(p.generateJson(req)).resolves.toEqual({ score: 1 });
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it.each([
    [400, { success: false, errors: [{ code: 5018, message: "This model requires Workers Paid" }] }],
    [403, { success: false, errors: [{ code: 1, message: "Model not available on the free plan" }] }],
    [402, { success: false, errors: [{ code: 1, message: "Payment required" }] }],
    [400, { success: false, errors: [{ code: 1, message: "requires prepaid credits" }] }],
    [400, { success: false, errors: [{ code: 1, message: "billing account required" }] }],
  ])("a paid-plan answer (%s) -> BAD_MODEL with the fixed free-only message, never retried", async (status, payload) => {
    const f = router({ run: () => json(status, payload) });
    const { p, sleep } = mk(f, { retries: 3 });
    await expect(p.generateJson(req)).rejects.toMatchObject({ code: "BAD_MODEL", message: CLOUDFLARE_PAID_MESSAGE });
    expect(runCalls(f)).toHaveLength(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it.each(["openai", "native"] as const)(
    "%s: a model with another input schema (clef-style 400/5006 'required properties') -> BAD_MODEL, never retried, no backup",
    async (transport) => {
      const clef = () =>
        json(400, { success: false, errors: [{ code: 5006, message: "Bad input: required properties at / are model,state,questions" }], result: null });
      const f = router({ run: clef });
      const { p, sleep } = mk(f, { transport, retries: 3 });
      const err = await p.generateJson(req).catch((e) => e);
      expect(err).toMatchObject({ code: "BAD_MODEL", message: UNSUPPORTED_REQUEST_MESSAGE });
      expect(runCalls(f)).toHaveLength(1);
      expect(sleep).not.toHaveBeenCalled();
      const backup = new FakeProvider([{ score: 1 }]);
      const chained = new FallbackProvider([mk(router({ run: clef }), { transport }).p, backup]);
      await expect(chained.generateJson(req)).rejects.toMatchObject({ code: "BAD_MODEL", message: UNSUPPORTED_REQUEST_MESSAGE });
      expect(backup.callCount).toBe(0);
    },
  );

  it("auth error -> BAD_KEY; unknown model -> BAD_MODEL; image refused -> BAD_MODEL mentioning images", async () => {
    const cases: [number, unknown, string, RegExp?][] = [
      [401, { success: false, errors: [{ code: 10000, message: "Authentication error" }] }, "BAD_KEY"],
      [400, { success: false, errors: [{ code: 5007, message: "No such model" }] }, "BAD_MODEL"],
      [400, { success: false, errors: [{ code: 5006, message: "this model does not accept image input" }] }, "BAD_MODEL", /may not accept images/],
    ];
    for (const [status, payload, code, msg] of cases) {
      const f = router({ run: () => json(status, payload) });
      const err = await mk(f, { retries: 0 }).p.generateJson(req).catch((e) => e);
      expect(err.code).toBe(code);
      if (msg) expect(err.message).toMatch(msg);
    }
  });

  it("the token and the account id never appear in an error message", async () => {
    for (const status of [400, 401, 403, 404, 429, 500]) {
      const f = router({ run: () => json(status, { success: false, errors: [{ code: 9, message: `failed for accounts/${ACCOUNT} with ${TOKEN}` }] }) });
      const err = await mk(f, { retries: 0 }).p.generateJson(req).catch((e) => e);
      expect(err).toBeInstanceOf(AiError);
      expect(err.message).not.toContain(TOKEN);
      expect(err.message).not.toContain(ACCOUNT);
    }
    const down = vi.fn(async (url: string) => {
      if (String(url).includes("/ai/models/search")) return catalogOk([catalogEntry(MODEL)]);
      throw new TypeError(`connect failed ${url}`);
    });
    const err = await mk(down, { retries: 0 }).p.generateJson(req).catch((e) => e);
    expect(err.code).toBe("NETWORK");
    expect(err.message).not.toContain(ACCOUNT);
  });
});
