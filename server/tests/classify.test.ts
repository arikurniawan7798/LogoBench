import { describe, it, expect } from "vitest";
import { classifyHttpError, nextUtcMidnight, parseRetryAfter, untilText, type ErrorKind } from "../src/ai/classify.js";
import { validateBaseUrl, freeModelProblem, OPENROUTER_FREE_ONLY, jsonModeKnown } from "../src/ai/baseurl.js";

describe("classifyHttpError (heuristic table: adjust when real error bodies are seen)", () => {
  const table: [string, number, number | string | undefined, string, ErrorKind][] = [
    // daily free allowance used up
    ["Cloudflare 4006", 429, 4006, "you have used up your daily free allocation of 10,000 neurons, please upgrade to Cloudflare's Workers Paid plan", "QUOTA_EXHAUSTED"],
    ["4006 code alone", 400, 4006, "limit", "QUOTA_EXHAUSTED"],
    ["4006 as string", 403, "4006", "limit", "QUOTA_EXHAUSTED"],
    ["neurons wording on a 400", 400, undefined, "Neuron limit: daily neurons exceeded", "QUOTA_EXHAUSTED"],
    ["free allocation wording", 403, undefined, "Your free allocation has been used", "QUOTA_EXHAUSTED"],
    ["OpenRouter per-day", 429, undefined, "Rate limit exceeded: free-models-per-day. Add 10 credits to unlock 1000 free model requests per day", "QUOTA_EXHAUSTED"],
    ["bare quota 429", 429, undefined, "Quota exceeded for this model", "QUOTA_EXHAUSTED"],
    // ordinary rate limit
    ["plain 429", 429, undefined, "Too many requests", "RATE_LIMIT"],
    ["429 capacity", 429, 3040, "Capacity temporarily exceeded, please try again", "RATE_LIMIT"],
    // paid plan / billing / credits: config error, never transient
    ["402", 402, undefined, "Payment required", "PAID_MODEL"],
    ["requires Workers Paid", 400, 5018, "This model requires Workers Paid", "PAID_MODEL"],
    ["upgrade to Workers Paid without daily words", 403, undefined, "Please upgrade to Workers Paid to use this model", "PAID_MODEL"],
    ["not available on free", 400, undefined, "Model not available on the free plan", "PAID_MODEL"],
    ["billing", 429, undefined, "You exceeded your current quota, please check your plan and billing details", "PAID_MODEL"],
    ["prepaid credits", 400, undefined, "This model requires prepaid credits", "PAID_MODEL"],
    ["subscription", 403, undefined, "An active subscription is required", "PAID_MODEL"],
    ["insufficient credits", 400, undefined, "Insufficient credits", "PAID_MODEL"],
    // keys
    ["401", 401, undefined, "Unauthorized", "BAD_KEY"],
    ["403 token", 403, undefined, "Invalid API token", "BAD_KEY"],
    ["Cloudflare auth code 10000", 400, 10000, "Authentication error", "BAD_KEY"],
    // models
    ["404", 404, undefined, "Not Found", "BAD_MODEL"],
    ["403 other", 403, undefined, "Access to this resource is denied in your region", "BAD_MODEL"],
    ["no such model", 400, 5007, "No such model @cf/x/y or task", "BAD_MODEL"],
    ["model does not exist", 400, undefined, "The model `foo` does not exist", "BAD_MODEL"],
    // JSON mode / images
    ["response_format", 400, undefined, "response_format is not supported", "RESPONSE_FORMAT"],
    ["json mode 422", 422, undefined, "JSON mode is not available", "RESPONSE_FORMAT"],
    ["image unsupported", 400, undefined, "This model does not support image input", "IMAGE_UNSUPPORTED"],
    ["image_url", 422, undefined, "image_url content part not allowed", "IMAGE_UNSUPPORTED"],
    // a model with another input schema (seen live on Cloudflare's clef models): not quota, not key
    ["clef-style 5006 required properties", 400, 5006, "Bad input: required properties at / are model,state,questions", "UNSUPPORTED_REQUEST"],
    ["required properties on a 422", 422, undefined, "required property 'prompt' missing", "UNSUPPORTED_REQUEST"],
    // server side
    ["500", 500, undefined, "internal", "NETWORK"],
    ["503", 503, undefined, "overloaded", "NETWORK"],
    // anything else
    ["400 other", 400, 5006, "Bad input: messages too long", "BAD_OUTPUT"],
  ];
  it.each(table)("%s", (_label, status, code, message, kind) => {
    expect(classifyHttpError({ status, code, message })).toBe(kind);
  });
});

describe("Cloudflare 400 / 5006 is never read as quota or key", () => {
  it.each([
    "Bad input: required properties at / are model,state,questions",
    "Bad input: messages too long",
    "Bad input: oneOf at '/' not all valid",
  ])("%s", (message) => {
    const kind = classifyHttpError({ status: 400, code: 5006, message });
    expect(kind).not.toBe("QUOTA_EXHAUSTED");
    expect(kind).not.toBe("BAD_KEY");
    expect(kind).not.toBe("RATE_LIMIT");
  });
});

describe("nextUtcMidnight", () => {
  it.each([
    ["2026-12-15T10:00:00Z", "2026-12-16T00:00:00.000Z"],
    ["2026-12-15T23:59:59.999Z", "2026-12-16T00:00:00.000Z"],
    ["2026-12-16T00:00:00.000Z", "2026-12-17T00:00:00.000Z"],
    ["2026-12-16T00:00:00.001Z", "2026-12-17T00:00:00.000Z"],
    ["2026-12-31T22:00:00Z", "2027-01-01T00:00:00.000Z"],
    ["2028-02-28T12:00:00Z", "2028-02-29T00:00:00.000Z"],
  ])("%s -> %s", (now, next) => {
    expect(nextUtcMidnight(new Date(now)).toISOString()).toBe(next);
  });
  it("untilText", () => {
    expect(untilText(new Date("2026-12-16T00:00:00Z"), new Date("2026-12-15T20:40:00Z"))).toBe("about 3 h 20 min");
    expect(untilText(new Date("2026-12-16T00:00:00Z"), new Date("2026-12-15T23:59:59Z"))).toBe("about 1 min");
  });
});

describe("parseRetryAfter", () => {
  const now = new Date("2026-12-15T10:00:00Z");
  it.each([
    ["5", 5],
    ["2.2", 3],
    ["0", undefined],
    ["", undefined],
    [null, undefined],
    ["soon", undefined],
    ["Tue, 15 Dec 2026 10:00:30 GMT", 30],
    ["Tue, 15 Dec 2026 09:00:00 GMT", undefined],
  ])("%s -> %s", (v, s) => {
    expect(parseRetryAfter(v as string | null, now)).toBe(s);
  });
});

describe("validateBaseUrl", () => {
  it.each([
    ["https://openrouter.ai/api/v1", "https://openrouter.ai/api/v1"],
    ["https://api.mistral.ai/v1///", "https://api.mistral.ai/v1"],
    ["  https://api.groq.com/openai/v1/ ", "https://api.groq.com/openai/v1"],
    ["http://localhost:1234/v1", "http://localhost:1234/v1"],
    ["http://127.0.0.1:8080/v1", "http://127.0.0.1:8080/v1"],
    ["http://127.5.6.7/v1", "http://127.5.6.7/v1"],
    ["http://[::1]:8080/v1", "http://[::1]:8080/v1"],
  ])("accepts %s", (raw, url) => {
    expect(validateBaseUrl(raw)).toEqual({ ok: true, url });
  });
  it.each([
    ["", /empty/],
    ["not a url", /not a valid URL/],
    ["ftp://example.com/v1", /https/],
    ["file:///etc/passwd", /https/],
    ["javascript:alert(1)", /https/],
    ["http://example.com/v1", /https/],
    ["http://192.168.1.5/v1", /https/],
    ["https://user:PW-SECRETTOKEN@example.com/v1", /user name or password/],
    ["https://SECRETTOKEN@example.com/v1", /user name or password/],
    ["https://example.com/v1?key=SECRETTOKEN", /query string/],
    ["https://example.com/v1?", /query string/],
    ["https://example.com/v1#frag", /fragment/],
    [`https://example.com/${"a".repeat(600)}`, /longer/],
  ])("rejects %s", (raw, why) => {
    const r = validateBaseUrl(raw);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toMatch(why);
      expect(r.error).not.toContain("SECRETTOKEN");
    }
  });
  it("OpenRouter models must end in :free; other hosts are not checked", () => {
    expect(freeModelProblem("https://openrouter.ai/api/v1", "meta-llama/llama-4-scout")).toBe(OPENROUTER_FREE_ONLY);
    expect(freeModelProblem("https://openrouter.ai/api/v1", "meta-llama/llama-4-scout:free")).toBeNull();
    expect(freeModelProblem("https://api.mistral.ai/v1", "mistral-small-latest")).toBeNull();
  });
  it("JSON mode hints by host", () => {
    expect(jsonModeKnown("https://api.mistral.ai/v1")).toBe(true);
    expect(jsonModeKnown("https://example.com/v1")).toBe(false);
  });
});
