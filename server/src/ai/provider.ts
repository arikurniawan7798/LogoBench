import type { z } from "zod";
import { GeminiProvider } from "./gemini.js";
import { OllamaProvider } from "./ollama.js";
import { OpenAiCompatProvider } from "./openai-compat.js";
import { CloudflareProvider, type CloudflareTransport } from "./cloudflare.js";
import { FallbackProvider } from "./fallback.js";

export type AiErrorCode = "NO_KEY" | "BAD_KEY" | "RATE_LIMIT" | "BAD_OUTPUT" | "NETWORK" | "BAD_MODEL" | "QUOTA_EXHAUSTED";

export class AiError extends Error {
  readonly code: AiErrorCode;
  readonly retryAfterSec?: number;
  /** QUOTA_EXHAUSTED only: when the daily free allowance resets (ISO 8601, UTC), if known. */
  readonly resetsAt?: string;
  constructor(code: AiErrorCode, message: string, opts: { retryAfterSec?: number; resetsAt?: string } = {}) {
    super(message);
    this.name = "AiError";
    this.code = code;
    this.retryAfterSec = opts.retryAfterSec;
    this.resetsAt = opts.resetsAt;
  }
}

export type GenerateRequest<T> = {
  system: string;
  prompt: string;
  images: { mime: string; bytes: Buffer }[];
  schema: z.ZodType<T>;
};

/** Which provider (and configured model) answered a call; reportedModel is the model name the server itself reported. */
export type AnsweredBy = { name: string; model: string; reportedModel?: string; via?: string };

/** Per-call measurements (OpenAI-compatible and Cloudflare adapters): used by the bench script and attribution. */
export type CallStats = {
  /** HTTP requests made for the call (backoff retries, the corrective retry and the response_format retry included). */
  attempts: number;
  retries: number;
  latencyMs: number;
  /** True when the first reply failed JSON/zod validation and the corrective retry was used. */
  firstReplyInvalid: boolean;
  usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number; neurons?: number };
  reportedModel?: string;
  /** finish_reason of the last reply ("stop", "length", ...), when the server reports one. */
  finishReason?: string;
  /** The last reply carried a reasoning field (a "thinking" model); its text is never used. */
  reasoning?: boolean;
  /** max_tokens sent with the last request. */
  maxTokens?: number;
  /** The upstream that served the reply, when a router reports it (OpenRouter's top-level `provider`, e.g. "Meta"). */
  upstreamProvider?: string;
};

export interface Provider {
  readonly name: string;
  readonly model: string;
  generateJson<T>(req: GenerateRequest<T>): Promise<T>;
  /** Who answered the last successful call (the fallback chain sets this; others may report the server's model name). */
  answeredBy?(): AnsweredBy | undefined;
  /** Every configured provider, primary first (cache lookups accept a result from any of them). */
  readonly chain?: readonly { name: string; model: string }[];
}

/** Who answered `provider`'s last successful call: its own answeredBy, else its name and model. */
export function answeredByOf(provider: Provider): AnsweredBy {
  return provider.answeredBy?.() ?? { name: provider.name, model: provider.model };
}

/** The `answeredBy` field of colors/type/compare responses: provider name and the model to show. */
export type Attribution = { provider: string; model: string };
export function attributionOf(provider: Provider): Attribution {
  const by = answeredByOf(provider);
  return { provider: by.name, model: shownModel(by) };
}

/** The model name to show for an answer: what the server reported when known, else the configured one. */
export const shownModel = (a: AnsweredBy): string => `${a.reportedModel || a.model}${a.via ? ` via ${a.via}` : ""}`;

export const PROVIDER_IDS = ["gemini", "ollama", "openai-compatible", "cloudflare"] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export type ProviderSettings = {
  provider: ProviderId;
  /** Optional backup used when the primary is rate limited, unreachable or out of its daily free allowance. */
  backupProvider: ProviderId | null;
  geminiModel: string;
  ollamaModel: string;
  ollamaUrl: string;
  /** OpenAI-compatible endpoint, e.g. https://openrouter.ai/api/v1 ("" = not configured). */
  openaiBaseUrl: string;
  openaiModel: string;
  /** Cloudflare Workers AI model id, e.g. @cf/... ("" = not chosen yet). */
  cloudflareModel: string;
  cloudflareTransport: CloudflareTransport;
  /** Secrets: from the server environment (.env) only, never accepted by or returned from the settings API. */
  geminiKey?: string;
  openaiKey?: string;
  cloudflareAccountId?: string;
  cloudflareToken?: string;
};

/** createProvider's input: the fields added with the extra providers may be omitted (defaults: none configured). */
export type ProviderInput = Omit<ProviderSettings, "backupProvider" | "openaiBaseUrl" | "openaiModel" | "cloudflareModel" | "cloudflareTransport"> &
  Partial<Pick<ProviderSettings, "backupProvider" | "openaiBaseUrl" | "openaiModel" | "cloudflareModel" | "cloudflareTransport">>;

/** Injectables for tests and the bench script. */
export type ProviderDeps = {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
};

function single(id: ProviderId, s: ProviderInput, deps: ProviderDeps): Provider {
  switch (id) {
    case "ollama":
      return new OllamaProvider({ model: s.ollamaModel, url: s.ollamaUrl, fetch: deps.fetch, sleep: deps.sleep });
    case "openai-compatible":
      return new OpenAiCompatProvider({ baseUrl: s.openaiBaseUrl ?? "", model: s.openaiModel ?? "", apiKey: s.openaiKey, ...deps });
    case "cloudflare":
      return new CloudflareProvider({
        accountId: s.cloudflareAccountId,
        apiToken: s.cloudflareToken,
        model: s.cloudflareModel ?? "",
        transport: s.cloudflareTransport,
        ...deps,
      });
    default:
      return new GeminiProvider({ model: s.geminiModel, apiKey: s.geminiKey, fetch: deps.fetch, sleep: deps.sleep });
  }
}

/**
 * The configured provider, wrapped in a FallbackProvider when a backup is set. Never throws: missing credentials are
 * reported lazily by each member (AiError NO_KEY naming the missing environment variable) on its first call.
 */
export function createProvider(settings: ProviderInput, deps: ProviderDeps = {}): Provider {
  const primary = single(settings.provider, settings, deps);
  const backupId = settings.backupProvider;
  if (!backupId || backupId === settings.provider) return primary;
  return new FallbackProvider([primary, single(backupId, settings, deps)]);
}
