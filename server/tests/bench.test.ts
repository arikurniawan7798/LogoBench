import { describe, it, expect } from "vitest";
import {
  parseBenchArgs,
  logoOrder,
  percentile,
  summarize,
  formatSummary,
  formatTable,
  freeTierWarning,
  mimeFor,
  MAX_N_DEFAULT,
  type BenchRecord,
} from "../src/bench/bench.js";

const cf = ["--provider", "cloudflare", "--model", "@cf/qwen/qwen3.8-27b", "--dir", "logos"];

describe("parseBenchArgs", () => {
  it("parses flags, --name=value and switches", () => {
    const r = parseBenchArgs([...cf, "--n=3", "--transport", "native", "--yes"]);
    expect(r).toEqual({
      ok: true,
      opts: { provider: "cloudflare", model: "@cf/qwen/qwen3.8-27b", dir: "logos", n: 3, yes: true, transport: "native", baseUrl: undefined, kind: "review" },
    });
  });

  it("without --yes it parses but does not consent", () => {
    const r = parseBenchArgs([...cf, "--n", "2"]);
    expect(r.ok && r.opts.yes).toBe(false);
  });

  it("requires an explicit --n, capped at 10 unless --force-n", () => {
    expect(parseBenchArgs(cf)).toMatchObject({ ok: false, error: expect.stringMatching(/--n <count> is required/) });
    expect(parseBenchArgs([...cf, "--n", "0"])).toMatchObject({ ok: false });
    expect(parseBenchArgs([...cf, "--n", "abc"])).toMatchObject({ ok: false });
    expect(parseBenchArgs([...cf, "--n", String(MAX_N_DEFAULT)]).ok).toBe(true);
    expect(parseBenchArgs([...cf, "--n", "11"])).toMatchObject({ ok: false, error: expect.stringMatching(/safety cap of 10.*--force-n/) });
    expect(parseBenchArgs([...cf, "--n", "50", "--force-n"])).toMatchObject({ ok: true, opts: { n: 50 } });
  });

  it("refuses OpenRouter models that do not end in :free", () => {
    const or = ["--provider", "openai-compatible", "--base-url", "https://openrouter.ai/api/v1", "--dir", "d", "--n", "1"];
    expect(parseBenchArgs([...or, "--model", "openai/gpt-5"])).toMatchObject({ ok: false, error: expect.stringMatching(/:free/) });
    expect(parseBenchArgs([...or, "--model", "google/gemma-3-27b-it:free"]).ok).toBe(true);
  });

  it("validates provider, transport, kind and required options", () => {
    expect(parseBenchArgs(["--provider", "openai", "--dir", "d", "--n", "1"]).ok).toBe(false);
    expect(parseBenchArgs([...cf, "--n", "1", "--transport", "grpc"]).ok).toBe(false);
    expect(parseBenchArgs([...cf, "--n", "1", "--kind", "advanced"]).ok).toBe(false);
    expect(parseBenchArgs(["--provider", "cloudflare", "--dir", "d", "--n", "1"])).toMatchObject({ ok: false, error: expect.stringMatching(/--model/) });
    expect(parseBenchArgs(["--provider", "gemini", "--n", "1"])).toMatchObject({ ok: false, error: expect.stringMatching(/--dir/) });
    expect(parseBenchArgs([...cf, "--n", "1", "stray"]).ok).toBe(false);
    expect(parseBenchArgs([...cf, "--n", "1", "--bogus", "x"]).ok).toBe(false);
    expect(parseBenchArgs([...cf, "--n"]).ok).toBe(false);
  });

  it("accepts the npm_config_* form (npm without the -- separator)", () => {
    const r = parseBenchArgs([], {
      npm_config_provider: "gemini",
      npm_config_dir: "logos",
      npm_config_n: "2",
      npm_config_yes: "true",
      npm_config_force_n: "",
    });
    expect(r).toMatchObject({ ok: true, opts: { provider: "gemini", dir: "logos", n: 2, yes: true } });
    expect(parseBenchArgs([], { npm_config_provider: "gemini", npm_config_dir: "l", npm_config_n: "20" }).ok).toBe(false);
  });
});

describe("logoOrder", () => {
  it("keeps only logo files, in a deterministic order, wrapping around", () => {
    const files = ["b.PNG", "a.svg", "notes.txt", "C.jpg", "d.webp", "e.jpeg", "f.gif"];
    expect(logoOrder(files, 3)).toEqual(["a.svg", "b.PNG", "C.jpg"]);
    expect(logoOrder(files, 7)).toEqual(["a.svg", "b.PNG", "C.jpg", "d.webp", "e.jpeg", "a.svg", "b.PNG"]);
    expect(logoOrder([...files].reverse(), 5)).toEqual(logoOrder(files, 5));
    expect(logoOrder(["x.txt"], 3)).toEqual([]);
  });
  it("mimeFor", () => {
    expect([mimeFor("a.SVG"), mimeFor("a.png"), mimeFor("a.jpg"), mimeFor("a.jpeg"), mimeFor("a.webp")]).toEqual([
      "image/svg+xml",
      "image/png",
      "image/jpeg",
      "image/jpeg",
      "image/webp",
    ]);
  });
});

describe("aggregation and formatting", () => {
  const recs: BenchRecord[] = [
    { file: "a.svg", ok: true, firstReplyInvalid: false, retries: 0, latencyMs: 1000, promptTokens: 800, completionTokens: 300, neurons: 40, reportedModel: "@cf/x/y" },
    { file: "b.png", ok: true, firstReplyInvalid: true, retries: 1, latencyMs: 3000, neurons: 60 },
    { file: "c.png", ok: false, error: "BAD_OUTPUT", firstReplyInvalid: true, retries: 1, latencyMs: 2000 },
    { file: "d.png", ok: false, error: "RATE_LIMIT", retries: 2, latencyMs: 9000 },
  ];

  it("percentile (nearest rank)", () => {
    expect(percentile([], 50)).toBe(0);
    expect(percentile([5], 95)).toBe(5);
    expect(percentile([1, 2, 3, 4], 50)).toBe(2);
    expect(percentile([4, 3, 2, 1], 95)).toBe(4);
    expect(percentile(Array.from({ length: 100 }, (_, i) => i + 1), 95)).toBe(95);
  });

  it("summarize", () => {
    expect(summarize(recs)).toEqual({
      calls: 4,
      successes: 2,
      successRate: 0.5,
      firstReplyInvalid: 2,
      badOutputFailures: 1,
      retries: 4,
      p50Ms: 2000,
      p95Ms: 9000,
      neuronsMean: 50,
      neuronsMax: 60,
      reviewsPerDailyAllowance: 200,
    });
    expect(summarize([]).successRate).toBe(0);
  });

  it("formatSummary with and without neurons", () => {
    const withN = formatSummary(summarize(recs));
    expect(withN).toMatch(/success: 2 \(50%\)/);
    expect(withN).toMatch(/p50: 2000 ms\s+p95: 9000 ms/);
    expect(withN).toMatch(/mean 50\.0\s+max 60\.0/);
    expect(withN).toMatch(/≈ 200 reviews per 10,000 neurons\/day/);
    const without = formatSummary(summarize([{ file: "a", ok: true, latencyMs: 5 }]));
    expect(without).toMatch(/Neurons: not reported/);
    expect(without).not.toMatch(/≈/);
  });

  it("formatTable aligns columns and shows '-' for unknown values", () => {
    const t = formatTable(recs).split("\n");
    expect(t[0]).toMatch(/^#\s+logo\s+result\s+1st valid\s+retries\s+ms\s+in tok\s+out tok\s+neurons\s+model$/);
    expect(t).toHaveLength(2 + recs.length);
    expect(t[2]).toMatch(/a\.svg\s+ok\s+yes\s+0\s+1000\s+800\s+300\s+40\.0\s+@cf\/x\/y/);
    expect(t[5]).toMatch(/d\.png\s+RATE_LIMIT\s+-\s+2\s+9000\s+-\s+-\s+-\s+-/);
  });

  it("the warning names the free allowance and the Workers Paid billing risk", () => {
    const w = freeTierWarning({ provider: "cloudflare", model: "@cf/a/b", dir: "d", n: 3, yes: false, kind: "review" });
    expect(w).toMatch(/REAL requests/);
    expect(w).toMatch(/10,000 neurons\/day/);
    expect(w).toMatch(/Free plan/);
    expect(w).toMatch(/3 review call/);
    expect(freeTierWarning({ provider: "openai-compatible", dir: "d", n: 1, yes: false, kind: "review" })).toMatch(/cannot tell whether a model or plan is free/);
  });
});
