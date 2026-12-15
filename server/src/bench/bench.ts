/**
 * Pure parts of the provider benchmark (scripts/bench-provider.ts): argument parsing, logo ordering, aggregation and
 * formatting. No I/O here, so it is unit-tested without any network or real provider.
 */
import { PROVIDER_IDS, type ProviderId } from "../ai/provider.js";
import { CLOUDFLARE_TRANSPORTS, type CloudflareTransport } from "../ai/cloudflare.js";
import { freeModelProblem } from "../ai/baseurl.js";

/** Default hard cap on --n: a benchmark spends the provider's free allowance. --force-n lifts it. */
export const MAX_N_DEFAULT = 10;
export const LOGO_EXTS = [".svg", ".png", ".jpg", ".jpeg", ".webp"] as const;
export const DAILY_NEURONS = 10_000;

export type BenchOptions = {
  provider: ProviderId;
  model?: string;
  dir: string;
  n: number;
  yes: boolean;
  transport?: CloudflareTransport;
  baseUrl?: string;
  kind: "review";
};

export const USAGE = [
  "Usage: npm run bench:provider -- --provider <gemini|ollama|openai-compatible|cloudflare> --dir <logos folder> --n <count> [--model <id>]",
  "       [--transport openai|native] [--base-url <https://...>] [--kind review] [--force-n] --yes",
  `--n is required and capped at ${MAX_N_DEFAULT} unless --force-n is given. Nothing runs without --yes.`,
].join("\n");

const FLAGS = ["provider", "model", "dir", "n", "transport", "base-url", "kind"] as const;
const SWITCHES = ["yes", "force-n"] as const;

/**
 * Parses `--name value` / `--name=value` arguments. With npm on Windows PowerShell the `--` separator may be swallowed,
 * so npm turns the flags into npm_config_<name> variables: those are read as a fallback.
 */
export function parseBenchArgs(argv: string[], env: Record<string, string | undefined> = {}): { ok: true; opts: BenchOptions } | { ok: false; error: string } {
  const got: Record<string, string> = {};
  const on = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith("--")) return { ok: false, error: `unexpected argument: ${a}` };
    const [rawName, inline] = a.slice(2).split(/=(.*)/s, 2) as [string, string | undefined];
    if ((SWITCHES as readonly string[]).includes(rawName)) {
      on.add(rawName);
      continue;
    }
    if (!(FLAGS as readonly string[]).includes(rawName)) return { ok: false, error: `unknown option --${rawName}` };
    const v = inline ?? argv[++i];
    if (v === undefined || v.startsWith("--")) return { ok: false, error: `--${rawName} needs a value` };
    got[rawName] = v;
  }
  for (const f of FLAGS) {
    const v = env[`npm_config_${f.replace(/-/g, "_")}`];
    if (got[f] === undefined && v) got[f] = v;
  }
  for (const s of SWITCHES) if (env[`npm_config_${s.replace(/-/g, "_")}`] === "true") on.add(s);

  const provider = got.provider as ProviderId | undefined;
  if (!provider || !(PROVIDER_IDS as readonly string[]).includes(provider)) return { ok: false, error: "--provider must be one of " + PROVIDER_IDS.join(", ") };
  if (!got.dir) return { ok: false, error: "--dir <logos folder> is required" };
  if (got.n === undefined) return { ok: false, error: "--n <count> is required (an explicit cap on how many calls to make)" };
  if (!/^\d+$/.test(got.n) || Number(got.n) < 1) return { ok: false, error: "--n must be a whole number of at least 1" };
  const n = Number(got.n);
  if (n > MAX_N_DEFAULT && !on.has("force-n")) {
    return { ok: false, error: `--n ${n} is above the safety cap of ${MAX_N_DEFAULT}; add --force-n if you really mean it` };
  }
  if (got.transport && !(CLOUDFLARE_TRANSPORTS as readonly string[]).includes(got.transport)) return { ok: false, error: "--transport must be openai or native" };
  if ((got.kind ?? "review") !== "review") return { ok: false, error: "--kind: only review is supported" };
  if (provider === "openai-compatible") {
    if (!got["base-url"]) return { ok: false, error: "--base-url is required for openai-compatible" };
    if (!got.model) return { ok: false, error: "--model is required for openai-compatible" };
    const paid = freeModelProblem(got["base-url"], got.model);
    if (paid) return { ok: false, error: paid };
  }
  if (provider === "cloudflare" && !got.model) return { ok: false, error: "--model is required for cloudflare (an @cf/... id)" };
  return {
    ok: true,
    opts: {
      provider,
      model: got.model,
      dir: got.dir,
      n,
      yes: on.has("yes"),
      transport: got.transport as CloudflareTransport | undefined,
      baseUrl: got["base-url"],
      kind: "review",
    },
  };
}

/** Logo files in a deterministic order (by name, case-insensitive then exact), repeated to reach n. */
export function logoOrder(files: string[], n: number): string[] {
  const logos = files
    .filter((f) => LOGO_EXTS.some((e) => f.toLowerCase().endsWith(e)))
    .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase(), "en") || (a < b ? -1 : a > b ? 1 : 0));
  if (logos.length === 0) return [];
  return Array.from({ length: n }, (_, i) => logos[i % logos.length]!);
}

export function mimeFor(file: string): string {
  const f = file.toLowerCase();
  if (f.endsWith(".svg")) return "image/svg+xml";
  if (f.endsWith(".png")) return "image/png";
  if (f.endsWith(".webp")) return "image/webp";
  return "image/jpeg";
}

export type BenchRecord = {
  file: string;
  ok: boolean;
  /** AiError code on failure. */
  error?: string;
  /** The first reply failed JSON/zod validation (the corrective retry was used). Undefined when not measurable. */
  firstReplyInvalid?: boolean;
  retries?: number;
  latencyMs: number;
  promptTokens?: number;
  completionTokens?: number;
  neurons?: number;
  reportedModel?: string;
};

export type BenchSummary = {
  calls: number;
  successes: number;
  successRate: number;
  firstReplyInvalid: number;
  badOutputFailures: number;
  retries: number;
  p50Ms: number;
  p95Ms: number;
  neuronsMean?: number;
  neuronsMax?: number;
  reviewsPerDailyAllowance?: number;
};

/** Nearest-rank percentile (p in 0..100) of the values; 0 for an empty list. */
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[Math.min(rank, sorted.length) - 1]!;
}

export function summarize(records: BenchRecord[]): BenchSummary {
  const ok = records.filter((r) => r.ok);
  const neurons = ok.map((r) => r.neurons).filter((v): v is number => typeof v === "number");
  const latency = records.map((r) => r.latencyMs);
  const mean = neurons.length ? neurons.reduce((a, b) => a + b, 0) / neurons.length : undefined;
  return {
    calls: records.length,
    successes: ok.length,
    successRate: records.length ? ok.length / records.length : 0,
    firstReplyInvalid: records.filter((r) => r.firstReplyInvalid).length,
    badOutputFailures: records.filter((r) => !r.ok && r.error === "BAD_OUTPUT").length,
    retries: records.reduce((a, r) => a + (r.retries ?? 0), 0),
    p50Ms: percentile(latency, 50),
    p95Ms: percentile(latency, 95),
    ...(mean !== undefined
      ? { neuronsMean: mean, neuronsMax: Math.max(...neurons), reviewsPerDailyAllowance: mean > 0 ? Math.floor(DAILY_NEURONS / mean) : undefined }
      : {}),
  };
}

const pad = (s: string, w: number) => (s.length >= w ? s : s + " ".repeat(w - s.length));
const fmt = (v: number | undefined, digits = 0) => (v === undefined ? "-" : v.toFixed(digits));

export function formatTable(records: BenchRecord[]): string {
  const head = ["#", "logo", "result", "1st valid", "retries", "ms", "in tok", "out tok", "neurons", "model"];
  const rows = records.map((r, i) => [
    String(i + 1),
    r.file,
    r.ok ? "ok" : (r.error ?? "error"),
    r.firstReplyInvalid === undefined ? "-" : r.firstReplyInvalid ? "no" : "yes",
    fmt(r.retries),
    String(r.latencyMs),
    fmt(r.promptTokens),
    fmt(r.completionTokens),
    fmt(r.neurons, 1),
    r.reportedModel ?? "-",
  ]);
  const widths = head.map((h, c) => Math.max(h.length, ...rows.map((row) => row[c]!.length)));
  const line = (cells: string[]) => cells.map((c, i) => pad(c, widths[i]!)).join("  ").trimEnd();
  return [line(head), line(widths.map((w) => "-".repeat(w))), ...rows.map(line)].join("\n");
}

export function formatSummary(s: BenchSummary): string {
  const lines = [
    `Calls: ${s.calls}   success: ${s.successes} (${(s.successRate * 100).toFixed(0)}%)`,
    `First replies failing JSON/zod validation: ${s.firstReplyInvalid}   BAD_OUTPUT failures: ${s.badOutputFailures}   retries: ${s.retries}`,
    `Latency p50: ${s.p50Ms} ms   p95: ${s.p95Ms} ms`,
  ];
  if (s.neuronsMean !== undefined) {
    lines.push(`Neurons per review: mean ${s.neuronsMean.toFixed(1)}   max ${fmt(s.neuronsMax, 1)}`);
    if (s.reviewsPerDailyAllowance !== undefined) {
      lines.push(`≈ ${s.reviewsPerDailyAllowance} reviews per ${DAILY_NEURONS.toLocaleString("en-US")} neurons/day`);
    }
  } else {
    lines.push("Neurons: not reported by this provider");
  }
  return lines.join("\n");
}

export function freeTierWarning(o: BenchOptions): string {
  return [
    "WARNING: this benchmark makes REAL requests to the provider and spends its free allowance.",
    o.provider === "cloudflare"
      ? `Cloudflare Workers AI: the documented free allowance is ${DAILY_NEURONS.toLocaleString("en-US")} neurons/day, resetting at 00:00 UTC (verify current terms). Keep the account on the Free plan: on Workers Paid, usage above the allowance can be billed.`
      : "Free tiers have daily/minute limits; LogoBench cannot tell whether a model or plan is free. Use only models and plans you have confirmed are free.",
    `Planned: ${o.n} ${o.kind} call(s) via ${o.provider}${o.model ? ` (${o.model})` : ""}${o.transport ? `, transport ${o.transport}` : ""} on logos from ${o.dir}.`,
  ].join("\n");
}
