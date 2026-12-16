/**
 * npm run bench:provider -- --provider cloudflare --model @cf/... --dir <logos folder> --n 5 --yes
 *
 * Measures how a provider handles the REAL review prompt and schema: success rate, first-reply JSON/zod validity,
 * retries, latency, tokens and (when the API reports them) Cloudflare neurons per review. It spends the provider's
 * free allowance, so it never runs without --yes, and --n is capped at 10 unless --force-n is given.
 * Credentials come from .env like the app (GEMINI_API_KEY, OPENAI_COMPAT_API_KEY, CLOUDFLARE_ACCOUNT_ID/_API_TOKEN).
 */
import fs from "node:fs/promises";
import path from "node:path";
import { loadConfig, DEFAULT_GEMINI_MODEL, DEFAULT_OLLAMA_MODEL, DEFAULT_OLLAMA_URL } from "../src/config.js";
import { AiError, createProvider, type CallStats, type Provider } from "../src/ai/provider.js";
import { DEFAULT_CLOUDFLARE_TRANSPORT } from "../src/ai/cloudflare.js";
import { imageForModel } from "../src/image/raster.js";
import { REVIEW_SYSTEM, reviewPrompt } from "../src/review/prompts.js";
import { reviewReplySchema } from "../src/review/schema.js";
import {
  formatSummary,
  formatTable,
  freeTierWarning,
  logoOrder,
  mimeFor,
  parseBenchArgs,
  summarize,
  USAGE,
  type BenchRecord,
} from "../src/bench/bench.js";

const parsed = parseBenchArgs(process.argv.slice(2), process.env);
if (!parsed.ok) {
  console.error(`${parsed.error}\n\n${USAGE}`);
  process.exit(2);
}
const opts = parsed.opts;
console.log(freeTierWarning(opts));
if (!opts.yes) {
  console.log("\nNothing was sent. Re-run with --yes to make these requests.");
  process.exit(1);
}

// --dir is relative to where npm was run (INIT_CWD), not to the server workspace.
const dir = path.resolve(process.env.INIT_CWD ?? process.cwd(), opts.dir);
const files = logoOrder(await fs.readdir(dir), opts.n);
if (files.length === 0) {
  console.error(`No logos (svg, png, jpg, webp) in ${dir}`);
  process.exit(2);
}

const config = loadConfig();
const provider: Provider = createProvider({
  provider: opts.provider,
  backupProvider: null,
  geminiModel: opts.provider === "gemini" ? (opts.model ?? DEFAULT_GEMINI_MODEL) : DEFAULT_GEMINI_MODEL,
  ollamaModel: opts.provider === "ollama" ? (opts.model ?? DEFAULT_OLLAMA_MODEL) : DEFAULT_OLLAMA_MODEL,
  ollamaUrl: opts.provider === "ollama" ? (opts.baseUrl ?? DEFAULT_OLLAMA_URL) : DEFAULT_OLLAMA_URL,
  openaiBaseUrl: opts.baseUrl ?? "",
  openaiModel: opts.provider === "openai-compatible" ? (opts.model ?? "") : "",
  cloudflareModel: opts.provider === "cloudflare" ? (opts.model ?? "") : "",
  cloudflareTransport: opts.transport ?? DEFAULT_CLOUDFLARE_TRANSPORT,
  geminiKey: config.geminiKey,
  openaiKey: config.openaiKey,
  cloudflareAccountId: config.cloudflareAccountId,
  cloudflareToken: config.cloudflareToken,
});

const records: BenchRecord[] = [];
for (const [i, file] of files.entries()) {
  const bytes = await fs.readFile(path.join(dir, file));
  const image = await imageForModel(bytes, mimeFor(file));
  const started = performance.now();
  let ok = false;
  let error: string | undefined;
  try {
    await provider.generateJson({ system: REVIEW_SYSTEM, prompt: reviewPrompt(""), images: [image], schema: reviewReplySchema });
    ok = true;
  } catch (e) {
    error = e instanceof AiError ? e.code : "ERROR";
    console.error(`  ${file}: ${e instanceof AiError ? `${e.code}: ${e.message}` : "unexpected error"}`);
    if (e instanceof AiError && (e.code === "QUOTA_EXHAUSTED" || e.code === "NO_KEY" || e.code === "BAD_KEY" || e.code === "BAD_MODEL")) {
      records.push({ file, ok, error, latencyMs: Math.round(performance.now() - started) });
      console.error("  Stopping: this error will not go away on the next logo.");
      break;
    }
  }
  const stats = (provider as { lastCall?: CallStats }).lastCall;
  records.push({
    file,
    ok,
    error,
    latencyMs: stats?.latencyMs ?? Math.round(performance.now() - started),
    firstReplyInvalid: stats?.firstReplyInvalid,
    retries: stats?.retries,
    promptTokens: stats?.usage?.promptTokens,
    completionTokens: stats?.usage?.completionTokens,
    neurons: stats?.usage?.neurons,
    reportedModel: stats?.reportedModel,
  });
  console.log(`  ${i + 1}/${files.length} ${file}: ${ok ? "ok" : error}`);
}

console.log(`\n${formatTable(records)}\n\n${formatSummary(summarize(records))}`);
