import { AiError, type AnsweredBy, type CallStats, type GenerateRequest, type Provider } from "./provider.js";
import { generateValidated, withBackoff, withHint } from "./structured.js";
import { classifyHttpError, nextUtcMidnight, parseRetryAfter, untilText, type ErrorFacts, type ErrorKind } from "./classify.js";
import { freeModelProblem, isOpenRouter, jsonModeKnown, validateBaseUrl } from "./baseurl.js";
import { openRouterCatalog, OR_PAID_MESSAGE, OR_RATE_LIMITED, type OpenRouterCatalog } from "./openrouter.js";
import { isLoopbackHost, OPENAI_COMPAT_TIMEOUT_MS } from "../config.js";

/** Explicit output budget: some servers default to very few tokens (Cloudflare: 256), which truncates the JSON. */
export const MAX_OUTPUT_TOKENS = 4096;
/** Budget for the single retry after a reply was cut off (reasoning models spend completion tokens thinking). */
export const MAX_OUTPUT_TOKENS_RETRY = 8192;

/** Our own wording for a reply that ended before the JSON did; never built from the model's text. */
export const TRUNCATED_MESSAGE =
  "The model's reply was cut off before the JSON finished (it spent its token budget thinking). Try again or pick a model that does not use extended reasoning.";
const TEMPERATURE = 0.2;

export type OpenAiCompatOpts = {
  /** e.g. https://openrouter.ai/api/v1; requests go to `${baseUrl}/chat/completions`. */
  baseUrl: string;
  apiKey?: string;
  model: string;
  /** Provider name used for cache keys and attribution. Default: "openai-compatible (<host>)". */
  name?: string;
  /** Human name used in error messages. Default: the host name. */
  label?: string;
  /** Extra request headers (never secrets: the key always goes in Authorization). */
  headers?: Record<string, string>;
  /** "auto": send response_format {type:"json_object"} only where jsonModeSupported says so; "off": never. */
  jsonMode?: "off" | "auto";
  /** Default: known from the base URL's host (see baseurl.ts). */
  jsonModeSupported?: boolean;
  /** Full request URL override (Cloudflare's native /ai/run/<model>). When set, the model is not sent in the body. */
  endpoint?: string;
  /** Values scrubbed from every error message besides the key (Cloudflare: the account id). */
  redact?: string[];
  /** Whether a QUOTA_EXHAUSTED answer means "resets at 00:00 UTC" (Cloudflare documents a daily reset). */
  dailyReset?: boolean;
  /** Message for "needs a paid plan / credits" answers (always BAD_MODEL: never retried, never sent to the backup). */
  paidMessage?: string;
  /** Checked before any network activity; an AiError (NO_KEY, BAD_MODEL...) stops the call. Default: generic checks. */
  ready?: () => AiError | undefined | Promise<AiError | undefined>;
  /** OpenRouter free-model catalogue (default: the process-wide one). Only consulted for an OpenRouter base URL. */
  openRouterCatalog?: OpenRouterCatalog;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  retries?: number;
  timeoutMs?: number;
  baseMs?: number;
};

/** A model with a different input schema (not chat messages with an image): a configuration problem. */
export const UNSUPPORTED_REQUEST_MESSAGE = "This model does not accept chat/image requests like this. Pick another model.";

export const GENERIC_PAID_MESSAGE =
  "This model or plan needs paid credits. LogoBench only uses free models: pick another model (or a free plan) in Settings.";

const hostOf = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
};

/**
 * Generic OpenAI-compatible chat-completions adapter (OpenRouter, Mistral, Groq, local LM Studio / llama.cpp, Cloudflare
 * Workers AI's /ai/v1 endpoint...). The logo goes in as an image_url data URL; the reply is parsed by the shared
 * fence/prose-tolerant extractor + zod with a single corrective retry. JSON mode is only a hint: a provider refusing
 * response_format gets the request again without it (remembered for this instance).
 */
export class OpenAiCompatProvider implements Provider {
  readonly name: string;
  readonly model: string;
  /** Measurements of the last generateJson call (bench script, attribution). */
  lastCall?: CallStats;
  private readonly label: string;
  private readonly baseUrl: string;
  /** The base URL is OpenRouter: catalogue guard, its own messages, an X-Title header. */
  private readonly openRouter: boolean;
  private formatRejected = false;
  private answered?: AnsweredBy;
  /** The current call's previous reply was cut off: the retry gets a larger output budget. */
  private truncated = false;

  constructor(private opts: OpenAiCompatOpts) {
    this.model = (opts.model ?? "").trim();
    const checked = validateBaseUrl(opts.baseUrl ?? "");
    this.baseUrl = checked.ok ? checked.url : "";
    const host = hostOf(this.baseUrl);
    this.name = opts.name ?? (host ? `openai-compatible (${host})` : "openai-compatible");
    this.label = opts.label ?? (host || "The OpenAI-compatible provider");
    this.openRouter = Boolean(this.baseUrl) && !opts.endpoint && isOpenRouter(this.baseUrl);
  }

  answeredBy(): AnsweredBy | undefined {
    return this.answered;
  }

  /** Generic readiness: a valid base URL, a model, a key for remote hosts, and the OpenRouter ":free" rule. */
  private async defaultReady(): Promise<AiError | undefined> {
    const checked = validateBaseUrl(this.opts.baseUrl ?? "");
    if (!checked.ok) {
      return new AiError("NO_KEY", `The OpenAI-compatible provider needs a valid base URL in Settings (${checked.error}).`);
    }
    if (!this.model) return new AiError("BAD_MODEL", "Choose a model for the OpenAI-compatible provider in Settings.");
    const paid = freeModelProblem(checked.url, this.model);
    if (paid) return new AiError("BAD_MODEL", paid);
    // Local servers (LM Studio, llama.cpp) usually need no key; hosted ones always do.
    if (!this.opts.apiKey && !isLoopbackHost(new URL(checked.url).hostname)) {
      return new AiError("NO_KEY", "The OpenAI-compatible provider needs OPENAI_COMPAT_API_KEY in .env (then restart the server).");
    }
    if (this.openRouter) {
      return (this.opts.openRouterCatalog ?? openRouterCatalog).check({
        model: this.model,
        fetch: this.opts.fetch ?? globalThis.fetch,
        now: () => this.now(),
      });
    }
    return undefined;
  }

  async generateJson<T>(req: GenerateRequest<T>): Promise<T> {
    this.answered = undefined;
    this.truncated = false;
    const notReady = this.opts.ready ? await this.opts.ready() : await this.defaultReady();
    if (notReady) throw notReady;
    const stats: CallStats = { attempts: 0, retries: 0, latencyMs: 0, firstReplyInvalid: false };
    this.lastCall = stats;
    const started = performance.now();
    try {
      const out = await generateValidated((hint) => {
        if (hint) stats.firstReplyInvalid = true;
        return withBackoff(() => this.callOnce(req, hint, stats), {
          retries: this.opts.retries ?? 2,
          baseMs: this.opts.baseMs ?? 2000,
          sleep: this.opts.sleep,
        });
      }, req.schema);
      this.answered = {
        name: this.name,
        model: this.model,
        ...(stats.reportedModel ? { reportedModel: stats.reportedModel } : {}),
        ...(stats.upstreamProvider ? { via: stats.upstreamProvider } : {}),
      };
      return out;
    } finally {
      stats.retries = Math.max(0, stats.attempts - 1);
      stats.latencyMs = Math.round(performance.now() - started);
    }
  }

  private now(): Date {
    return this.opts.now?.() ?? new Date();
  }

  private scrub(s: string): string {
    let out = s;
    for (const secret of [this.opts.apiKey, ...(this.opts.redact ?? [])]) {
      if (secret && secret.length >= 4) out = out.split(secret).join("[redacted]");
    }
    return out;
  }

  private async callOnce<T>(req: GenerateRequest<T>, hint: string | undefined, stats: CallStats): Promise<string> {
    const supported = this.opts.jsonModeSupported ?? jsonModeKnown(this.baseUrl);
    const jsonObject = (this.opts.jsonMode ?? "auto") === "auto" && supported && !this.formatRejected;
    try {
      return await this.request(req, hint, jsonObject, stats);
    } catch (e) {
      if (!(e instanceof FormatRejected)) throw e;
      // The provider refused response_format: never fail a request for that. Retry once without it and remember.
      this.formatRejected = true;
      return this.request(req, hint, false, stats);
    }
  }

  private url(): string {
    return this.opts.endpoint ?? `${this.baseUrl}/chat/completions`;
  }

  private async request<T>(req: GenerateRequest<T>, hint: string | undefined, jsonObject: boolean, stats: CallStats): Promise<string> {
    const doFetch = this.opts.fetch ?? globalThis.fetch;
    const maxTokens = this.truncated ? Math.min(MAX_OUTPUT_TOKENS_RETRY, MAX_OUTPUT_TOKENS * 2) : MAX_OUTPUT_TOKENS;
    stats.maxTokens = maxTokens;
    const body = {
      ...(this.opts.endpoint ? {} : { model: this.model }),
      messages: [
        { role: "system", content: req.system },
        {
          role: "user",
          content: [
            { type: "text", text: withHint(req.prompt, hint) },
            ...req.images.map((i) => ({ type: "image_url", image_url: { url: `data:${i.mime};base64,${i.bytes.toString("base64")}` } })),
          ],
        },
      ],
      max_tokens: maxTokens,
      temperature: TEMPERATURE,
      ...(jsonObject ? { response_format: { type: "json_object" } } : {}),
    };
    const headers: Record<string, string> = {
      ...(this.opts.headers ?? {}),
      // OpenRouter's optional app attribution (no Referer is sent).
      ...(this.openRouter ? { "x-title": "LogoBench" } : {}),
      "content-type": "application/json",
    };
    if (this.opts.apiKey) headers.authorization = `Bearer ${this.opts.apiKey}`;
    stats.attempts++;
    let res: Response;
    try {
      res = await doFetch(this.url(), {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? OPENAI_COMPAT_TIMEOUT_MS),
      });
    } catch (e) {
      if (e instanceof Error && e.name === "TimeoutError") throw new AiError("NETWORK", `${this.label} timed out`);
      throw new AiError("NETWORK", `Could not reach ${this.label}`);
    }
    const raw = await res.text().catch(() => "");
    let data: any;
    try {
      data = raw ? JSON.parse(raw) : undefined;
    } catch {
      data = undefined;
    }
    if (!res.ok || data?.success === false) {
      const facts = errorFacts(data, raw, res.ok ? 400 : res.status, (s) => this.scrub(s));
      const kind = classifyHttpError(facts);
      if (kind === "RESPONSE_FORMAT" && jsonObject) throw new FormatRejected();
      throw this.toAiError(kind, facts, res);
    }
    if (data === undefined) throw new AiError("BAD_OUTPUT", `${this.label} returned a non-JSON response`);
    const reply = extractReply(data);
    if (reply.usage) stats.usage = reply.usage;
    if (reply.model) stats.reportedModel = reply.model;
    if (reply.provider) stats.upstreamProvider = reply.provider;
    stats.finishReason = reply.finishReason;
    stats.reasoning = reply.reasoning;
    // Cut off by the token limit, or only "thinking" and no answer. The reasoning text is model-internal and is never
    // parsed for JSON. The single retry (generateValidated) then gets a doubled output budget.
    if (reply.finishReason === "length" || (!reply.text && reply.reasoning)) {
      this.truncated = true;
      stats.firstReplyInvalid = true;
      throw new AiError("BAD_OUTPUT", TRUNCATED_MESSAGE);
    }
    if (!reply.text) throw new AiError("BAD_OUTPUT", `${this.label} returned no content`);
    return reply.text;
  }

  private toAiError(kind: ErrorKind, f: ErrorFacts, res: Response): AiError {
    const msg = f.message;
    const status = f.status;
    switch (kind) {
      case "QUOTA_EXHAUSTED": {
        const now = this.now();
        const daily = this.opts.dailyReset || /daily|per[- ]day/i.test(msg);
        const resets = daily ? nextUtcMidnight(now) : undefined;
        const when = resets ? ` It resets at 00:00 UTC (in ${untilText(resets, now)}).` : "";
        return new AiError("QUOTA_EXHAUSTED", `${this.label}: the daily free allowance is used up.${when}`, {
          resetsAt: resets?.toISOString(),
        });
      }
      case "PAID_MODEL":
        return new AiError("BAD_MODEL", this.opts.paidMessage ?? (this.openRouter ? OR_PAID_MESSAGE : GENERIC_PAID_MESSAGE));
      case "RATE_LIMIT":
        return new AiError("RATE_LIMIT", this.openRouter ? OR_RATE_LIMITED : `${this.label} rate limit reached`, {
          retryAfterSec: parseRetryAfter(res.headers.get("retry-after"), this.now()),
        });
      case "BAD_KEY":
        return new AiError("BAD_KEY", `${this.label} rejected the API key or token`);
      case "BAD_MODEL":
        return status === 404
          ? new AiError("BAD_MODEL", `${this.label}: model "${this.model}" was not found; check the model name in Settings.`)
          : new AiError("BAD_MODEL", `${this.label} refused model "${this.model}" (${msg}); check the model name in Settings.`);
      case "UNSUPPORTED_REQUEST":
        return new AiError("BAD_MODEL", UNSUPPORTED_REQUEST_MESSAGE);
      case "IMAGE_UNSUPPORTED":
        return new AiError("BAD_MODEL", `${this.label} could not use the image: this model may not accept images (${msg}). Pick a vision model in Settings.`);
      case "NETWORK":
        return new AiError("NETWORK", `${this.label} server error (${status})`);
      default:
        return new AiError("BAD_OUTPUT", `${this.label} request failed (${status}): ${msg}`);
    }
  }
}

class FormatRejected extends Error {}

/** Status, provider error code and a scrubbed, length-capped message from an error body of any common shape. */
function errorFacts(data: any, raw: string, status: number, scrub: (s: string) => string): ErrorFacts {
  let message: unknown;
  let code: unknown;
  const e = data?.error;
  if (typeof e === "string") message = e;
  else if (e && typeof e === "object") {
    message = e.message;
    code = e.code;
  }
  if (!message && Array.isArray(data?.errors) && data.errors[0]) {
    message = data.errors[0].message;
    code = data.errors[0].code;
  }
  if (!message && typeof data?.message === "string") message = data.message;
  if (!message && typeof data?.detail === "string") message = data.detail;
  if (!message && !data) message = raw;
  const text = String(message ?? "request failed").replace(/\s+/g, " ").trim().slice(0, 300) || "request failed";
  return {
    status,
    code: typeof code === "number" || typeof code === "string" ? code : undefined,
    message: scrub(text),
  };
}

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/**
 * Reply text, usage and reported model from an OpenAI-style answer or Cloudflare's native envelope
 * ({result: {response | choices[0].text | choices[0].message.content, usage, model}, success}). Text may also be an
 * array of text parts, or (Cloudflare JSON mode) an already-parsed object.
 */
export function extractReply(data: any): {
  text?: string;
  usage?: CallStats["usage"];
  model?: string;
  finishReason?: string;
  reasoning: boolean;
  provider?: string;
} {
  const r = data?.result && typeof data.result === "object" ? data.result : data;
  const choice = (r?.choices ?? data?.choices)?.[0];
  let content: unknown = choice?.message?.content ?? choice?.text;
  if (Array.isArray(content)) {
    content = content.map((p: any) => (typeof p === "string" ? p : typeof p?.text === "string" ? p.text : "")).join("");
  }
  if (content === undefined || content === null || content === "") content = r?.response ?? data?.response;
  if (content && typeof content === "object") content = JSON.stringify(content);
  const u = r?.usage ?? data?.usage;
  const usage = u && typeof u === "object"
    ? {
        promptTokens: num(u.prompt_tokens),
        completionTokens: num(u.completion_tokens),
        totalTokens: num(u.total_tokens),
        neurons: num(u.neurons),
      }
    : undefined;
  const model = typeof data?.model === "string" ? data.model : typeof r?.model === "string" ? r.model : undefined;
  const msg = choice?.message;
  const reasoning = [msg?.reasoning, msg?.reasoning_content, msg?.reasoning_details, choice?.reasoning, r?.reasoning].some(
    (v) => (typeof v === "string" && v.trim() !== "") || (Array.isArray(v) && v.length > 0),
  );
  const finish = choice?.finish_reason;
  return {
    text: typeof content === "string" && content.trim() ? content : undefined,
    finishReason: typeof finish === "string" ? finish.slice(0, 40) : undefined,
    reasoning,
    provider: cleanName(data?.provider),
    usage: usage && Object.values(usage).some((v) => v !== undefined) ? stripUndefined(usage) : undefined,
    model: model?.slice(0, 200),
  };
}

/** A short display name from the reply (e.g. OpenRouter's upstream "Meta"), or undefined. Never long or multi-line. */
function cleanName(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return s && s.length <= 60 ? s : undefined;
}

function stripUndefined<T extends Record<string, unknown>>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}
