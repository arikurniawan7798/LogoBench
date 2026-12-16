import { AiError, type AnsweredBy, type CallStats, type GenerateRequest, type Provider } from "./provider.js";
import { OpenAiCompatProvider } from "./openai-compat.js";

/**
 * Cloudflare Workers AI. Credentials come from the server environment only (CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN).
 * Two transports behind one class:
 *  - "openai": the OpenAI-compatible endpoint  .../accounts/<id>/ai/v1/chat/completions (model in the body);
 *  - "native": the Workers AI REST endpoint    .../accounts/<id>/ai/run/<@cf/model>  (same messages shape).
 * Free-only guard: before the first request for an (account, model) pair, the model is looked up in the account's model
 * catalog (no neurons spent); a model flagged require_workers_paid, missing from the catalog, or a failed lookup is
 * refused (fail closed). The guard relies on Cloudflare's catalog flag; it cannot see which plan the account is on.
 */
export type CloudflareTransport = "openai" | "native";
export const CLOUDFLARE_TRANSPORTS = ["openai", "native"] as const;
/** The transport used when settings do not choose one (one constant: switch it after live probing). */
export const DEFAULT_CLOUDFLARE_TRANSPORT: CloudflareTransport = "openai";

const API = "https://api.cloudflare.com/client/v4/accounts";
/** "@cf/<vendor>/<model>" (also "@hf/..."): plain path-safe segments only, so the id can go into the URL path unencoded. */
export const CLOUDFLARE_MODEL_RE = /^@(cf|hf)\/[A-Za-z0-9_][A-Za-z0-9._-]*(\/[A-Za-z0-9_][A-Za-z0-9._-]*)+$/;
const ACCOUNT_RE = /^[A-Za-z0-9]{8,64}$/;
export const MAX_CLOUDFLARE_MODEL = 200;

export const CLOUDFLARE_PAID_MESSAGE =
  "This model needs a paid Cloudflare plan. LogoBench only uses free models: pick another model in Settings.";
export const CATALOG_NOT_FOUND = "Model not found in your Cloudflare catalog. Check the model id in Settings (it starts with @cf/).";
export const CATALOG_FAILED =
  "Could not confirm this model is free (catalog lookup failed). LogoBench will not use a model it cannot confirm as free.";

export const isCloudflareModelId = (m: string): boolean => m.length <= MAX_CLOUDFLARE_MODEL && CLOUDFLARE_MODEL_RE.test(m);

type CatalogVerdict = "free" | "paid" | "missing";

/** In-memory catalog verdicts per (account, model), kept for `ttlMs` (default 1 h). Failed lookups are never cached. */
export class CloudflareCatalog {
  private cache = new Map<string, { verdict: CatalogVerdict; at: number }>();
  constructor(private ttlMs = 60 * 60 * 1000) {}

  clear(): void {
    this.cache.clear();
  }

  /** Undefined when the model is confirmed free; otherwise the AiError (BAD_MODEL) to refuse the call with. */
  async check(o: { accountId: string; token: string; model: string; fetch: typeof fetch; now: () => Date }): Promise<AiError | undefined> {
    const key = `${o.accountId}|${o.model}`;
    const t = o.now().getTime();
    let hit = this.cache.get(key);
    if (!hit || t - hit.at >= this.ttlMs) {
      const verdict = await lookup(o);
      if (verdict instanceof AiError) return verdict;
      hit = { verdict, at: t };
      this.cache.set(key, hit);
    }
    if (hit.verdict === "paid") return new AiError("BAD_MODEL", CLOUDFLARE_PAID_MESSAGE);
    if (hit.verdict === "missing") return new AiError("BAD_MODEL", CATALOG_NOT_FOUND);
    return undefined;
  }
}

/** Shared by every CloudflareProvider in this process (providers are rebuilt per request from settings). */
export const cloudflareCatalog = new CloudflareCatalog();

async function lookup(o: { accountId: string; token: string; model: string; fetch: typeof fetch }): Promise<CatalogVerdict | AiError> {
  // Search by the last id segment (a plain word) and match the full name exactly.
  const term = o.model.split("/").pop() ?? o.model;
  const url = `${API}/${o.accountId}/ai/models/search?search=${encodeURIComponent(term)}&per_page=50`;
  let data: any;
  try {
    const res = await o.fetch(url, {
      method: "GET",
      headers: { authorization: `Bearer ${o.token}` },
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return new AiError("BAD_MODEL", `${CATALOG_FAILED} (HTTP ${res.status})`);
    data = await res.json();
  } catch {
    return new AiError("BAD_MODEL", CATALOG_FAILED);
  }
  if (!data || data.success === false || !Array.isArray(data.result)) return new AiError("BAD_MODEL", CATALOG_FAILED);
  const entry = data.result.find((m: any) => m && typeof m === "object" && m.name === o.model);
  if (!entry) return "missing";
  const props: unknown[] = Array.isArray(entry.properties) ? entry.properties : [];
  const paid = props.some(
    (p: any) => p && p.property_id === "require_workers_paid" && String(p.value).trim().toLowerCase() === "true",
  );
  return paid ? "paid" : "free";
}

export type CloudflareOpts = {
  accountId?: string;
  apiToken?: string;
  model?: string;
  transport?: CloudflareTransport;
  catalog?: CloudflareCatalog;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  retries?: number;
  timeoutMs?: number;
  baseMs?: number;
};

export class CloudflareProvider implements Provider {
  readonly name = "cloudflare";
  readonly model: string;
  readonly transport: CloudflareTransport;
  private inner: OpenAiCompatProvider;

  constructor(private opts: CloudflareOpts = {}) {
    this.model = (opts.model ?? "").trim();
    this.transport = opts.transport ?? DEFAULT_CLOUDFLARE_TRANSPORT;
    const account = opts.accountId ?? "";
    const native = this.transport === "native";
    this.inner = new OpenAiCompatProvider({
      name: "cloudflare",
      label: "Cloudflare Workers AI",
      baseUrl: `${API}/${account}/ai/v1`,
      // Only built from validated parts: ready() refuses any other account id or model before a request is made.
      endpoint: native ? `${API}/${account}/ai/run/${this.model}` : undefined,
      apiKey: opts.apiToken,
      model: this.model,
      // JSON mode is not relied on for vision models here; the prompt states the exact shape and zod validates.
      jsonMode: "off",
      redact: account ? [account] : [],
      dailyReset: true,
      paidMessage: CLOUDFLARE_PAID_MESSAGE,
      ready: () => this.ready(),
      fetch: opts.fetch,
      sleep: opts.sleep,
      now: opts.now,
      retries: opts.retries,
      timeoutMs: opts.timeoutMs,
      baseMs: opts.baseMs,
    });
  }

  get lastCall(): CallStats | undefined {
    return this.inner.lastCall;
  }

  answeredBy(): AnsweredBy | undefined {
    return this.inner.answeredBy();
  }

  generateJson<T>(req: GenerateRequest<T>): Promise<T> {
    return this.inner.generateJson(req);
  }

  private async ready(): Promise<AiError | undefined> {
    const { accountId, apiToken } = this.opts;
    if (!accountId || !apiToken) {
      const missing = [!accountId && "CLOUDFLARE_ACCOUNT_ID", !apiToken && "CLOUDFLARE_API_TOKEN"].filter(Boolean).join(" and ");
      return new AiError(
        "NO_KEY",
        `Cloudflare needs CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in .env (missing: ${missing}). Add them and restart the server.`,
      );
    }
    if (!ACCOUNT_RE.test(accountId)) {
      return new AiError("BAD_KEY", "CLOUDFLARE_ACCOUNT_ID in .env does not look like a Cloudflare account id (letters and digits only).");
    }
    if (!this.model) return new AiError("BAD_MODEL", "Choose a Cloudflare Workers AI model in Settings (an id starting with @cf/).");
    if (!isCloudflareModelId(this.model)) {
      return new AiError("BAD_MODEL", "The Cloudflare model id is not valid: use the exact id from Cloudflare's catalog, e.g. @cf/vendor/model-name.");
    }
    return (this.opts.catalog ?? cloudflareCatalog).check({
      accountId,
      token: apiToken,
      model: this.model,
      fetch: this.opts.fetch ?? globalThis.fetch,
      now: this.opts.now ?? (() => new Date()),
    });
  }
}
