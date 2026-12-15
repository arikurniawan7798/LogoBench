import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import { FallbackProvider, shouldFallBack } from "../src/ai/fallback.js";
import { AiError, createProvider, answeredByOf, type AiErrorCode, type GenerateRequest, type Provider } from "../src/ai/provider.js";
import { FakeProvider } from "../src/ai/fake.js";
import { OpenAiCompatProvider } from "../src/ai/openai-compat.js";
import { CloudflareProvider } from "../src/ai/cloudflare.js";
import { GeminiProvider } from "../src/ai/gemini.js";

const schema = z.object({ score: z.number() });
const req: GenerateRequest<{ score: number }> = { system: "s", prompt: "p", images: [], schema };

class Failing implements Provider {
  calls = 0;
  constructor(readonly name: string, readonly model: string, private err: unknown) {}
  async generateJson<T>(_r: GenerateRequest<T>): Promise<T> {
    this.calls++;
    throw this.err;
  }
}

describe("FallbackProvider", () => {
  it("answers from the primary when it works; the backup is never called", async () => {
    const primary = new FakeProvider([{ score: 1 }], { name: "p1", model: "m1" });
    const backup = new FakeProvider([{ score: 2 }], { name: "p2", model: "m2" });
    const fb = new FallbackProvider([primary, backup]);
    await expect(fb.generateJson(req)).resolves.toEqual({ score: 1 });
    expect(backup.callCount).toBe(0);
    expect(fb.answeredBy()).toEqual({ name: "p1", model: "m1" });
    expect(fb.name).toBe("p1");
    expect(fb.chain).toEqual([{ name: "p1", model: "m1" }, { name: "p2", model: "m2" }]);
  });

  it.each(["RATE_LIMIT", "NETWORK", "QUOTA_EXHAUSTED"] as AiErrorCode[])("switches to the backup on %s", async (code) => {
    const primary = new Failing("p1", "m1", new AiError(code, "primary trouble"));
    const backup = new FakeProvider([{ score: 2 }], { name: "p2", model: "m2" });
    const fb = new FallbackProvider([primary, backup]);
    await expect(fb.generateJson(req)).resolves.toEqual({ score: 2 });
    expect(fb.answeredBy()).toEqual({ name: "p2", model: "m2" });
    expect(answeredByOf(fb)).toEqual({ name: "p2", model: "m2" });
  });

  it.each(["NO_KEY", "BAD_KEY", "BAD_MODEL", "BAD_OUTPUT"] as AiErrorCode[])("does not switch on %s (reported as is)", async (code) => {
    const err = new AiError(code, "config problem");
    const backup = new FakeProvider([{ score: 2 }]);
    const fb = new FallbackProvider([new Failing("p1", "m1", err), backup]);
    await expect(fb.generateJson(req)).rejects.toBe(err);
    expect(backup.callCount).toBe(0);
    expect(fb.answeredBy()).toBeUndefined();
  });

  it("does not switch on non-AI errors", async () => {
    const err = new Error("boom");
    const backup = new FakeProvider([{ score: 2 }]);
    await expect(new FallbackProvider([new Failing("p1", "m1", err), backup]).generateJson(req)).rejects.toBe(err);
    expect(backup.callCount).toBe(0);
  });

  it("both fail: the primary's error, annotated with the backup's (scrubbed) message", async () => {
    const primary = new Failing("cloudflare", "@cf/a/b", new AiError("QUOTA_EXHAUSTED", "Daily allowance used up.", { resetsAt: "2026-12-16T00:00:00.000Z" }));
    const backup = new Failing("gemini", "g", new AiError("RATE_LIMIT", "Gemini rate limit or quota reached", { retryAfterSec: 40 }));
    const err = await new FallbackProvider([primary, backup]).generateJson(req).catch((e) => e);
    expect(err).toBeInstanceOf(AiError);
    expect(err.code).toBe("QUOTA_EXHAUSTED");
    expect(err.resetsAt).toBe("2026-12-16T00:00:00.000Z");
    expect(err.message).toBe("Daily allowance used up. The backup provider (gemini) also failed: Gemini rate limit or quota reached");
  });

  it("a non-AI backup failure is described with our own words only", async () => {
    const primary = new Failing("p1", "m1", new AiError("NETWORK", "down"));
    const backup = new Failing("p2", "m2", new Error("secret internal detail"));
    const err = await new FallbackProvider([primary, backup]).generateJson(req).catch((e) => e);
    expect(err.message).toBe("down The backup provider (p2) also failed: an unexpected error");
  });

  it("shouldFallBack", () => {
    expect(shouldFallBack(new AiError("QUOTA_EXHAUSTED", "x"))).toBe(true);
    expect(shouldFallBack(new AiError("BAD_MODEL", "x"))).toBe(false);
    expect(shouldFallBack("x")).toBe(false);
  });
});

/* ---------------- through real adapters (mock fetch, no network) ---------------- */

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const okReply = (score: number, model?: string) => json(200, { choices: [{ message: { content: JSON.stringify({ score }) } }], ...(model ? { model } : {}) });

describe("fallback with real adapters", () => {
  it("switches after the primary's 429 backoff is exhausted", async () => {
    const sleep = vi.fn(async (_ms: number) => {});
    const pf = vi.fn(async () => json(429, { error: { message: "slow down" } }, { "retry-after": "1" }));
    const bf = vi.fn(async () => okReply(9, "served-model"));
    const primary = new OpenAiCompatProvider({ baseUrl: "http://127.0.0.1:9/v1", model: "a", fetch: pf as any, sleep, retries: 2 });
    const backup = new OpenAiCompatProvider({ baseUrl: "http://127.0.0.1:10/v1", model: "b", fetch: bf as any, sleep });
    const fb = new FallbackProvider([primary, backup]);
    await expect(fb.generateJson(req)).resolves.toEqual({ score: 9 });
    expect(pf).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(fb.answeredBy()).toEqual({ name: "openai-compatible (127.0.0.1:10)", model: "b", reportedModel: "served-model" });
  });

  it("switches IMMEDIATELY on quota exhausted: no sleep calls, one primary request", async () => {
    const sleep = vi.fn(async (_ms: number) => {});
    const pf = vi.fn(async () => json(429, { error: { message: "daily free allocation of neurons used up" } }));
    const bf = vi.fn(async () => okReply(3));
    const primary = new OpenAiCompatProvider({ baseUrl: "http://127.0.0.1:9/v1", model: "a", fetch: pf as any, sleep, retries: 3 });
    const backup = new OpenAiCompatProvider({ baseUrl: "http://127.0.0.1:10/v1", model: "b", fetch: bf as any, sleep });
    await expect(new FallbackProvider([primary, backup]).generateJson(req)).resolves.toEqual({ score: 3 });
    expect(pf).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("does not switch on 401 or on a paid-model answer", async () => {
    for (const [status, msg, code] of [[401, "bad key", "BAD_KEY"], [402, "payment required", "BAD_MODEL"]] as const) {
      const bf = vi.fn(async () => okReply(3));
      const primary = new OpenAiCompatProvider({ baseUrl: "http://127.0.0.1:9/v1", model: "a", fetch: vi.fn(async () => json(status, { error: { message: msg } })) as any, retries: 0 });
      const backup = new OpenAiCompatProvider({ baseUrl: "http://127.0.0.1:10/v1", model: "b", fetch: bf as any });
      await expect(new FallbackProvider([primary, backup]).generateJson(req)).rejects.toMatchObject({ code });
      expect(bf).not.toHaveBeenCalled();
    }
  });
});

describe("createProvider", () => {
  const base = { provider: "gemini" as const, geminiModel: "g", ollamaModel: "o", ollamaUrl: "http://127.0.0.1:11434" };

  it("builds each provider; never throws for missing credentials", () => {
    expect(createProvider(base)).toBeInstanceOf(GeminiProvider);
    expect(createProvider({ ...base, provider: "openai-compatible" })).toBeInstanceOf(OpenAiCompatProvider);
    expect(createProvider({ ...base, provider: "cloudflare" })).toBeInstanceOf(CloudflareProvider);
  });

  it("wraps primary + backup in a FallbackProvider whose chain lists both", () => {
    const p = createProvider({ ...base, provider: "cloudflare", cloudflareModel: "@cf/a/b", backupProvider: "gemini" });
    expect(p).toBeInstanceOf(FallbackProvider);
    expect(p.chain).toEqual([{ name: "cloudflare", model: "@cf/a/b" }, { name: "gemini", model: "g" }]);
  });

  it("backup equal to the primary, or null, is no chain", () => {
    expect(createProvider({ ...base, backupProvider: "gemini" })).toBeInstanceOf(GeminiProvider);
    expect(createProvider({ ...base, backupProvider: null })).toBeInstanceOf(GeminiProvider);
  });

  it("unconfigured members fail lazily with a NO_KEY naming the env variables, and do not fall back", async () => {
    const f = vi.fn();
    const p = createProvider({ ...base, provider: "cloudflare", backupProvider: "openai-compatible" }, { fetch: f as any });
    const err = await p.generateJson(req).catch((e) => e);
    expect(err).toMatchObject({ code: "NO_KEY", message: expect.stringContaining("CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in .env") });
    expect(f).not.toHaveBeenCalled();
  });

  it("no backup: QUOTA_EXHAUSTED surfaces with resetsAt from the injected clock", async () => {
    const f = vi.fn(async () => json(429, { error: { message: "daily limit reached" } }));
    const p = createProvider(
      { ...base, provider: "openai-compatible", openaiBaseUrl: "http://127.0.0.1:5/v1", openaiModel: "m" },
      { fetch: f as any, now: () => new Date("2026-12-15T23:59:59.500Z") },
    );
    await expect(p.generateJson(req)).rejects.toMatchObject({ code: "QUOTA_EXHAUSTED", resetsAt: "2026-12-16T00:00:00.000Z" });
  });
});
