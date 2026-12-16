import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import {
  OpenAiCompatProvider,
  MAX_OUTPUT_TOKENS,
  MAX_OUTPUT_TOKENS_RETRY,
  TRUNCATED_MESSAGE,
  extractReply,
  GENERIC_PAID_MESSAGE,
} from "../src/ai/openai-compat.js";
import { AiError } from "../src/ai/provider.js";
import { OPENROUTER_FREE_ONLY } from "../src/ai/baseurl.js";

const schema = z.object({ score: z.number() });
const KEY = "OAI-SECRET-KEY-77731";
const IMG = Buffer.from("png-bytes");
const req = { system: "sys", prompt: "rate it", images: [{ mime: "image/png", bytes: IMG }], schema };
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const ok = (content: unknown, extra: Record<string, unknown> = {}) => json(200, { choices: [{ message: { content } }], ...extra });

const mk = (f: any, o: Partial<ConstructorParameters<typeof OpenAiCompatProvider>[0]> = {}) => {
  const sleep = vi.fn(async (_ms: number) => {});
  const p = new OpenAiCompatProvider({
    baseUrl: "https://api.example.test/v1/",
    model: "vision-model",
    apiKey: KEY,
    fetch: f,
    sleep,
    retries: 2,
    now: () => new Date("2026-12-15T10:00:00Z"),
    ...o,
  });
  return { p, sleep };
};
const body = (f: any, i = 0) => JSON.parse(f.mock.calls[i][1].body);

describe("OpenAiCompatProvider request", () => {
  it("POSTs to <baseUrl>/chat/completions with a Bearer key, system + text + image_url data URL, max_tokens, low temperature", async () => {
    const f = vi.fn().mockResolvedValue(ok('{"score": 4}'));
    const { p } = mk(f);
    await expect(p.generateJson(req)).resolves.toEqual({ score: 4 });
    const [url, init] = f.mock.calls[0];
    expect(url).toBe("https://api.example.test/v1/chat/completions");
    expect(String(url)).not.toContain(KEY);
    expect(init.method).toBe("POST");
    expect(init.headers.authorization).toBe(`Bearer ${KEY}`);
    const b = body(f);
    expect(b.model).toBe("vision-model");
    expect(b.max_tokens).toBe(MAX_OUTPUT_TOKENS);
    expect(b.max_tokens).toBeGreaterThanOrEqual(4096);
    expect(b.temperature).toBeLessThanOrEqual(0.3);
    expect(b.messages[0]).toEqual({ role: "system", content: "sys" });
    expect(b.messages[1].role).toBe("user");
    expect(b.messages[1].content[0]).toEqual({ type: "text", text: "rate it" });
    expect(b.messages[1].content[1]).toEqual({ type: "image_url", image_url: { url: `data:image/png;base64,${IMG.toString("base64")}` } });
    expect(b.response_format).toBeUndefined(); // unknown host: no JSON mode
  });

  it("no key for a remote host -> NO_KEY naming OPENAI_COMPAT_API_KEY, before any network call", async () => {
    const f = vi.fn();
    const { p } = mk(f, { apiKey: undefined });
    await expect(p.generateJson(req)).rejects.toMatchObject({ code: "NO_KEY", message: expect.stringContaining("OPENAI_COMPAT_API_KEY") });
    expect(f).not.toHaveBeenCalled();
  });

  it("a loopback server needs no key (no Authorization header)", async () => {
    const f = vi.fn().mockResolvedValue(ok('{"score": 1}'));
    const { p } = mk(f, { apiKey: undefined, baseUrl: "http://127.0.0.1:1234/v1" });
    await p.generateJson(req);
    expect(f.mock.calls[0][1].headers.authorization).toBeUndefined();
  });

  it("invalid base URL or empty model are reported before any network call", async () => {
    const f = vi.fn();
    await expect(mk(f, { baseUrl: "http://evil.example/v1" }).p.generateJson(req)).rejects.toMatchObject({ code: "NO_KEY" });
    await expect(mk(f, { baseUrl: "" }).p.generateJson(req)).rejects.toMatchObject({ code: "NO_KEY" });
    await expect(mk(f, { model: " " }).p.generateJson(req)).rejects.toMatchObject({ code: "BAD_MODEL" });
    expect(f).not.toHaveBeenCalled();
  });

  it("OpenRouter: only ':free' models are used; anything else is refused before any network call", async () => {
    const f = vi.fn().mockResolvedValue(ok('{"score": 2}'));
    const paid = mk(f, { baseUrl: "https://openrouter.ai/api/v1", model: "openai/gpt-5" }).p;
    await expect(paid.generateJson(req)).rejects.toMatchObject({ code: "BAD_MODEL", message: OPENROUTER_FREE_ONLY });
    expect(f).not.toHaveBeenCalled();
    const free = mk(f, { baseUrl: "https://openrouter.ai/api/v1", model: "google/gemma-3-27b-it:free" }).p;
    await expect(free.generateJson(req)).resolves.toEqual({ score: 2 });
  });
});

describe("OpenAiCompatProvider replies", () => {
  it.each([
    ["string content", { choices: [{ message: { content: '{"score": 5}' } }] }],
    ["array of text parts", { choices: [{ message: { content: [{ type: "text", text: '{"score"' }, { type: "text", text: ": 5}" }] } }] }],
    ["choices[0].text", { choices: [{ text: '{"score": 5}' }] }],
    ["native result.response", { result: { response: '{"score": 5}' }, success: true, errors: [], messages: [] }],
    ["native result.choices[0].text", { result: { choices: [{ text: '{"score": 5}' }] }, success: true }],
    ["native result.choices[0].message.content", { result: { choices: [{ message: { content: '{"score": 5}' } }] }, success: true }],
    ["top-level response string", { response: '{"score": 5}' }],
    ["response already parsed (JSON mode)", { result: { response: { score: 5 } }, success: true }],
    ["fenced with prose", { choices: [{ message: { content: 'Sure! ```json\n{"score": 5}\n``` hope that helps' } }] }],
  ])("parses %s", async (_label, data) => {
    const f = vi.fn().mockResolvedValue(json(200, data));
    await expect(mk(f).p.generateJson(req)).resolves.toEqual({ score: 5 });
  });

  it("records usage (tokens, neurons), the model the server reports, attempts and latency in lastCall", async () => {
    const f = vi.fn().mockResolvedValue(
      json(200, {
        result: {
          response: '{"score": 3}',
          usage: { prompt_tokens: 812, completion_tokens: 90, total_tokens: 902, neurons: 41.5 },
          model: "@cf/meta/llama-3.1-8b-fast-v2",
        },
        success: true,
      }),
    );
    const { p } = mk(f);
    await p.generateJson(req);
    expect(p.lastCall).toMatchObject({
      attempts: 1,
      retries: 0,
      firstReplyInvalid: false,
      usage: { promptTokens: 812, completionTokens: 90, totalTokens: 902, neurons: 41.5 },
      reportedModel: "@cf/meta/llama-3.1-8b-fast-v2",
    });
    expect(p.lastCall!.latencyMs).toBeGreaterThanOrEqual(0);
    expect(p.answeredBy()).toEqual({ name: p.name, model: "vision-model", reportedModel: "@cf/meta/llama-3.1-8b-fast-v2" });
  });

  it("extractReply leaves usage out when the server reports none", () => {
    expect(extractReply({ choices: [{ message: { content: "x" } }] })).toEqual({
      text: "x",
      usage: undefined,
      model: undefined,
      finishReason: undefined,
      reasoning: false,
    });
  });

  it("invalid JSON, then one corrective retry carrying a hint; the stats say the first reply was invalid", async () => {
    const f = vi.fn().mockResolvedValueOnce(ok("I think it scores well")).mockResolvedValueOnce(ok('{"score": 6}'));
    const { p } = mk(f);
    await expect(p.generateJson(req)).resolves.toEqual({ score: 6 });
    expect(f).toHaveBeenCalledTimes(2);
    expect(body(f, 1).messages[1].content[0].text).toMatch(/Reply again with ONLY the JSON object/);
    expect(p.lastCall).toMatchObject({ attempts: 2, retries: 1, firstReplyInvalid: true });
  });

  it("invalid twice -> BAD_OUTPUT after exactly two calls", async () => {
    const f = vi.fn().mockImplementation(async () => ok('{"score": "high"}'));
    await expect(mk(f).p.generateJson(req)).rejects.toMatchObject({ code: "BAD_OUTPUT" });
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("empty content -> BAD_OUTPUT", async () => {
    const f = vi.fn().mockImplementation(async () => json(200, { choices: [{ message: { content: "" } }] }));
    await expect(mk(f).p.generateJson(req)).rejects.toMatchObject({ code: "BAD_OUTPUT", message: expect.stringMatching(/no content/) });
  });
});

describe("OpenAiCompatProvider: truncated and reasoning replies", () => {
  const SECRET_THOUGHT = "SECRET-THOUGHT-7781";
  const qwen = (content: string, finish: string, reasoning = `Let me think. ${SECRET_THOUGHT}`) =>
    json(200, {
      choices: [{ index: 0, finish_reason: finish, message: { role: "assistant", content, refusal: null, reasoning } }],
      usage: { prompt_tokens: 1517, completion_tokens: 761, total_tokens: 2278, neurons: 283 },
    });

  it("a reasoning model's normal reply (leading newlines, finish 'stop') is used; stats record finish_reason and reasoning", async () => {
    const f = vi.fn().mockResolvedValue(qwen('\n\n{"score": 8}', "stop"));
    const { p } = mk(f);
    await expect(p.generateJson(req)).resolves.toEqual({ score: 8 });
    expect(p.lastCall).toMatchObject({ finishReason: "stop", reasoning: true, maxTokens: MAX_OUTPUT_TOKENS, attempts: 1, firstReplyInvalid: false });
    expect(body(f).max_tokens).toBe(MAX_OUTPUT_TOKENS);
  });

  it("finish_reason 'length' with unterminated JSON: the single retry is sent with a doubled budget (8192) and succeeds", async () => {
    const f = vi.fn().mockResolvedValueOnce(qwen('{"score": ', "length")).mockResolvedValueOnce(qwen('{"score": 9}', "stop"));
    const { p, sleep } = mk(f);
    await expect(p.generateJson(req)).resolves.toEqual({ score: 9 });
    expect(f).toHaveBeenCalledTimes(2);
    expect(body(f, 0).max_tokens).toBe(4096);
    expect(body(f, 1).max_tokens).toBe(8192);
    expect(MAX_OUTPUT_TOKENS_RETRY).toBe(8192);
    expect(sleep).not.toHaveBeenCalled();
    expect(p.lastCall).toMatchObject({ attempts: 2, firstReplyInvalid: true, finishReason: "stop", maxTokens: 8192 });
  });

  it("truncated twice: the clear error in our own words (never the model's text), after exactly two calls", async () => {
    const f = vi.fn().mockImplementation(async () => qwen(`{"score": "${SECRET_THOUGHT}`, "length"));
    const { p } = mk(f);
    const err = await p.generateJson(req).catch((e) => e);
    expect(err).toBeInstanceOf(AiError);
    expect(err).toMatchObject({ code: "BAD_OUTPUT", message: TRUNCATED_MESSAGE });
    expect(err.message).not.toContain(SECRET_THOUGHT);
    expect(f).toHaveBeenCalledTimes(2);
    expect(body(f, 1).max_tokens).toBe(8192);
  });

  it("empty content with a JSON object only inside reasoning: the reasoning is NOT used; clear error", async () => {
    const f = vi.fn().mockImplementation(async () => qwen("", "stop", 'Thinking... the answer is {"score": 3} ' + SECRET_THOUGHT));
    const { p } = mk(f);
    const err = await p.generateJson(req).catch((e) => e);
    expect(err).toMatchObject({ code: "BAD_OUTPUT", message: TRUNCATED_MESSAGE });
    expect(err.message).not.toContain(SECRET_THOUGHT);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("reasoning_content (another server's field name) counts as reasoning too", async () => {
    const f = vi.fn().mockImplementation(async () => json(200, { choices: [{ finish_reason: "stop", message: { content: "  ", reasoning_content: "hmm" } }] }));
    await expect(mk(f).p.generateJson(req)).rejects.toMatchObject({ message: TRUNCATED_MESSAGE });
  });

  it("other unusable replies keep the generic wording", async () => {
    const f = vi.fn().mockImplementation(async () => ok("no json here"));
    await expect(mk(f).p.generateJson(req)).rejects.toMatchObject({ code: "BAD_OUTPUT", message: "Model reply contained no JSON object" });
    const empty = vi.fn().mockImplementation(async () => ok(""));
    await expect(mk(empty).p.generateJson(req)).rejects.toMatchObject({ message: expect.stringMatching(/returned no content/) });
    // a fresh call starts again at the normal budget
    const f2 = vi.fn().mockResolvedValueOnce(qwen("{", "length")).mockResolvedValueOnce(qwen('{"score": 1}', "stop")).mockResolvedValueOnce(qwen('{"score": 2}', "stop"));
    const { p } = mk(f2);
    await p.generateJson(req);
    await p.generateJson(req);
    expect(body(f2, 2).max_tokens).toBe(4096);
  });
});

describe("OpenAiCompatProvider errors", () => {
  it("429 with Retry-After seconds is waited out and retried", async () => {
    const f = vi.fn().mockResolvedValueOnce(json(429, { error: { message: "slow down" } }, { "retry-after": "3" })).mockResolvedValueOnce(ok('{"score": 1}'));
    const { p, sleep } = mk(f);
    await expect(p.generateJson(req)).resolves.toEqual({ score: 1 });
    expect(sleep).toHaveBeenCalledWith(3000);
    expect(p.lastCall).toMatchObject({ attempts: 2, retries: 1 });
  });

  it("429 with an HTTP-date Retry-After is converted with the injected clock", async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(json(429, { error: { message: "slow down" } }, { "retry-after": "Tue, 15 Dec 2026 10:00:05 GMT" }))
      .mockResolvedValueOnce(ok('{"score": 1}'));
    const { p, sleep } = mk(f);
    await p.generateJson(req);
    expect(sleep).toHaveBeenCalledWith(5000);
  });

  it("Retry-After above 20 s fails fast with RATE_LIMIT and the wait, no sleeping", async () => {
    const f = vi.fn().mockImplementation(async () => json(429, { error: { message: "slow down" } }, { "retry-after": "120" }));
    const { p, sleep } = mk(f);
    await expect(p.generateJson(req)).rejects.toMatchObject({ code: "RATE_LIMIT", retryAfterSec: 120 });
    expect(sleep).not.toHaveBeenCalled();
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("maps statuses: 401/403 key -> BAD_KEY, 404 -> BAD_MODEL, 5xx -> NETWORK, image 400 -> BAD_MODEL, other 400 -> BAD_OUTPUT", async () => {
    const cases: [number, unknown, string, RegExp?][] = [
      [401, { error: { message: "Invalid API key" } }, "BAD_KEY"],
      [403, { error: { message: "token lacks permission" } }, "BAD_KEY"],
      [404, { error: { message: "nope" } }, "BAD_MODEL", /not found/],
      [400, { error: { message: "The model `x` does not exist" } }, "BAD_MODEL"],
      [500, { error: { message: "boom" } }, "NETWORK"],
      [503, "upstream down", "NETWORK"],
      [400, { error: { message: "image_url is not supported by this model" } }, "BAD_MODEL", /may not accept images/],
      [400, { error: { message: "messages too long" } }, "BAD_OUTPUT", /messages too long/],
      [402, { error: { message: "Insufficient credits" } }, "BAD_MODEL", /LogoBench only uses free models/],
    ];
    for (const [status, payload, code, msg] of cases) {
      const f = vi.fn().mockImplementation(async () => (typeof payload === "string" ? new Response(payload, { status }) : json(status, payload)));
      const err = await mk(f, { retries: 0 }).p.generateJson(req).catch((e) => e);
      expect(err, `${status} ${JSON.stringify(payload)}`).toBeInstanceOf(AiError);
      expect(err.code, `${status} ${JSON.stringify(payload)}`).toBe(code);
      if (msg) expect(err.message).toMatch(msg);
    }
  });

  it("paid/credits answers are BAD_MODEL and never retried", async () => {
    const f = vi.fn().mockImplementation(async () => json(402, { error: { message: "This request requires more credits" } }));
    const { p, sleep } = mk(f);
    await expect(p.generateJson(req)).rejects.toMatchObject({ code: "BAD_MODEL", message: GENERIC_PAID_MESSAGE });
    expect(f).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("a daily-limit answer is QUOTA_EXHAUSTED with resetsAt = next 00:00 UTC, not retried or waited for", async () => {
    const f = vi.fn().mockImplementation(async () => json(429, { error: { message: "Rate limit exceeded: free-models-per-day" } }));
    const { p, sleep } = mk(f);
    const err = await p.generateJson(req).catch((e) => e);
    expect(err).toMatchObject({ code: "QUOTA_EXHAUSTED", resetsAt: "2026-12-16T00:00:00.000Z" });
    expect(f).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("the key never appears in an error message, even when the provider echoes it", async () => {
    for (const status of [400, 401, 403, 404, 422, 429, 500]) {
      const f = vi.fn().mockImplementation(async () => json(status, { error: { message: `bad request for key ${KEY} in model` } }));
      const err = await mk(f, { retries: 0 }).p.generateJson(req).catch((e) => e);
      expect(err).toBeInstanceOf(AiError);
      expect(err.message).not.toContain(KEY);
    }
    const plain = vi.fn().mockImplementation(async () => new Response(`<html>key=${KEY}</html>`, { status: 400 }));
    const err = await mk(plain, { retries: 0 }).p.generateJson(req).catch((e) => e);
    expect(err.message).not.toContain(KEY);
  });

  it("extra redacted values (e.g. an account id) are scrubbed too", async () => {
    const f = vi.fn().mockImplementation(async () => json(400, { error: { message: "account abcdef0123456789 cannot do that" } }));
    const err = await mk(f, { retries: 0, redact: ["abcdef0123456789"] }).p.generateJson(req).catch((e) => e);
    expect(err.message).not.toContain("abcdef0123456789");
    expect(err.message).toContain("[redacted]");
  });

  it("network failure and timeout -> NETWORK", async () => {
    const down = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    await expect(mk(down, { retries: 0 }).p.generateJson(req)).rejects.toMatchObject({ code: "NETWORK" });
    const hang = vi.fn((_u: any, init: any) => new Promise((_res, rej) => init.signal.addEventListener("abort", () => rej(init.signal.reason))));
    await expect(mk(hang, { retries: 0, timeoutMs: 20 }).p.generateJson(req)).rejects.toMatchObject({ code: "NETWORK", message: expect.stringMatching(/timed out/) });
  });
});

describe("OpenAiCompatProvider JSON mode", () => {
  it("auto: sends response_format only where the host is known to support it", async () => {
    const f = vi.fn().mockImplementation(async () => ok('{"score": 1}'));
    await mk(f, { baseUrl: "https://api.mistral.ai/v1" }).p.generateJson(req);
    expect(body(f).response_format).toEqual({ type: "json_object" });
    await mk(f, { baseUrl: "https://api.mistral.ai/v1", jsonMode: "off" }).p.generateJson(req);
    expect(body(f, 1).response_format).toBeUndefined();
  });

  it("a 400/422 about response_format is retried once without it and remembered", async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(json(400, { error: { message: "response_format json_object is not supported with images" } }))
      .mockImplementation(async () => ok('{"score": 2}'));
    const { p } = mk(f, { baseUrl: "https://api.groq.com/openai/v1" });
    await expect(p.generateJson(req)).resolves.toEqual({ score: 2 });
    expect(body(f, 0).response_format).toBeDefined();
    expect(body(f, 1).response_format).toBeUndefined();
    await p.generateJson(req);
    expect(body(f, 2).response_format).toBeUndefined();
    expect(f).toHaveBeenCalledTimes(3);
  });

  it("a 422 about json mode is also not fatal", async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(json(422, { detail: "JSON mode unsupported for this model" }))
      .mockImplementation(async () => ok('{"score": 2}'));
    await expect(mk(f, { jsonModeSupported: true }).p.generateJson(req)).resolves.toEqual({ score: 2 });
  });
});
