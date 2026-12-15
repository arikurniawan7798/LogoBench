import { AiError, type GenerateRequest, type Provider } from "./provider.js";
import { generateValidated, toModelJsonSchema, withBackoff, withHint } from "./structured.js";
import { DEFAULT_GEMINI_MODEL, GEMINI_TIMEOUT_MS } from "../config.js";

const BASE = "https://generativelanguage.googleapis.com/v1beta";

export type GeminiOpts = {
  model?: string;
  apiKey?: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  retries?: number;
  timeoutMs?: number;
  baseMs?: number;
};

export class GeminiProvider implements Provider {
  readonly name = "gemini";
  readonly model: string;
  /** Set once Gemini rejects a responseJsonSchema: later calls on this instance use plain JSON mode. */
  private schemaRejected = false;
  constructor(private opts: GeminiOpts = {}) {
    this.model = opts.model || DEFAULT_GEMINI_MODEL;
  }

  async generateJson<T>(req: GenerateRequest<T>): Promise<T> {
    // Checked before any network activity.
    if (!this.opts.apiKey) throw new AiError("NO_KEY", "No Gemini API key configured");
    return generateValidated(
      (hint) =>
        withBackoff(() => this.callOnce(req, hint), {
          // Gemini 503 "high demand" spikes usually clear within seconds: wait 2s, 4s, 8s before giving up.
          retries: this.opts.retries ?? 3,
          baseMs: this.opts.baseMs ?? 2000,
          sleep: this.opts.sleep,
        }),
      req.schema,
    );
  }

  private scrub(s: string): string {
    const key = this.opts.apiKey;
    return key ? s.split(key).join("[redacted]") : s;
  }

  private async callOnce<T>(req: GenerateRequest<T>, hint?: string): Promise<string> {
    const schema = this.schemaRejected ? undefined : toModelJsonSchema(req.schema);
    try {
      return await this.request(req, hint, schema);
    } catch (e) {
      if (!(e instanceof SchemaRejected)) throw e;
      // Gemini refused the schema itself (unsupported keyword, too complex): retry once in plain JSON mode and remember.
      this.schemaRejected = true;
      return this.request(req, hint, undefined);
    }
  }

  private async request<T>(req: GenerateRequest<T>, hint: string | undefined, schema: Record<string, unknown> | undefined): Promise<string> {
    const doFetch = this.opts.fetch ?? globalThis.fetch;
    const body = {
      systemInstruction: { parts: [{ text: req.system }] },
      contents: [
        {
          role: "user",
          parts: [
            { text: withHint(req.prompt, hint) },
            ...req.images.map((i) => ({ inlineData: { mimeType: i.mime, data: i.bytes.toString("base64") } })),
          ],
        },
      ],
      generationConfig: { responseMimeType: "application/json", ...(schema ? { responseJsonSchema: schema } : {}) },
    };
    let res: Response;
    try {
      res = await doFetch(`${BASE}/models/${encodeURIComponent(this.model)}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": this.opts.apiKey! },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? GEMINI_TIMEOUT_MS),
      });
    } catch (e) {
      if (e instanceof Error && e.name === "TimeoutError") throw new AiError("NETWORK", "The Gemini API request timed out");
      throw new AiError("NETWORK", "Could not reach the Gemini API");
    }
    if (!res.ok) {
      const { detail, msg } = await this.readError(res);
      const error = this.httpError(res, detail, msg);
      if (schema && res.status === 400 && SCHEMA_ERROR_RE.test(msg)) throw new SchemaRejected(error);
      throw error;
    }
    let data: any;
    try {
      data = await res.json();
    } catch {
      throw new AiError("BAD_OUTPUT", "Gemini returned a non-JSON response");
    }
    const text = data?.candidates?.[0]?.content?.parts?.map((p: any) => p?.text ?? "").join("");
    if (!text) throw new AiError("BAD_OUTPUT", "Gemini returned no content");
    return text;
  }

  /** The error body's detail and its message with the key scrubbed out. */
  private async readError(res: Response): Promise<{ detail: any; msg: string }> {
    let detail: any;
    try {
      detail = (await res.json())?.error;
    } catch {
      detail = undefined;
    }
    return { detail, msg: this.scrub(String(detail?.message ?? res.statusText ?? "request failed")) };
  }

  private httpError(res: Response, detail: any, msg: string): AiError {
    if (res.status === 429) {
      return new AiError("RATE_LIMIT", "Gemini rate limit or quota reached", { retryAfterSec: retryAfter(res, detail) });
    }
    const keyProblem = /api[ _]key|API_KEY/i.test(msg);
    if (res.status === 401 || ((res.status === 400 || res.status === 403) && keyProblem)) {
      return new AiError("BAD_KEY", "Gemini rejected the API key");
    }
    if (res.status === 404) {
      return new AiError("BAD_MODEL", `Gemini model "${this.model}" was not found; change the model name in Settings`);
    }
    if (res.status === 403) {
      // Not a key problem: usually no access to this model/region. Not retried.
      return new AiError("BAD_MODEL", `Gemini denied access to model "${this.model}" (${msg}); check the model name in Settings`);
    }
    if (res.status === 503) {
      return new AiError("NETWORK", "Gemini server error (503): the model is overloaded right now. This usually clears within a minute, so try again, or pick another model in Settings");
    }
    if (res.status >= 500) return new AiError("NETWORK", `Gemini server error (${res.status})`);
    return new AiError("BAD_OUTPUT", `Gemini request failed (${res.status}): ${msg}`);
  }
}

/** A 400 about the response schema (field name or content) rather than the image, prompt or key. */
const SCHEMA_ERROR_RE = /schema|generation_?config|response_?json|responseJsonSchema/i;

class SchemaRejected extends Error {
  constructor(readonly error: AiError) {
    super(error.message);
  }
}

function retryAfter(res: Response, detail: any): number | undefined {
  const h = Number(res.headers.get("retry-after"));
  if (Number.isFinite(h) && h > 0) return Math.ceil(h);
  const info = (detail?.details ?? []).find((d: any) => String(d?.["@type"] ?? "").endsWith("RetryInfo"));
  const s = parseFloat(info?.retryDelay ?? "");
  return Number.isFinite(s) && s > 0 ? Math.ceil(s) : undefined;
}
