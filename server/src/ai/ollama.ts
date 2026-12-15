import { AiError, type GenerateRequest, type Provider } from "./provider.js";
import { generateValidated, toModelJsonSchema, withBackoff, withHint } from "./structured.js";
import { DEFAULT_OLLAMA_MODEL, DEFAULT_OLLAMA_URL, OLLAMA_TIMEOUT_MS } from "../config.js";

const SCHEMA_REJECTED = Symbol("schema rejected");

export type OllamaOpts = {
  model?: string;
  url?: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  retries?: number;
  timeoutMs?: number;
  baseMs?: number;
};

export class OllamaProvider implements Provider {
  readonly name = "ollama";
  readonly model: string;
  private url: string;
  /** Set once Ollama rejects a JSON-schema format (older servers only take "json"): later calls use plain JSON mode. */
  private schemaRejected = false;
  constructor(private opts: OllamaOpts = {}) {
    this.model = opts.model || DEFAULT_OLLAMA_MODEL;
    this.url = (opts.url || DEFAULT_OLLAMA_URL).replace(/\/+$/, "");
  }

  generateJson<T>(req: GenerateRequest<T>): Promise<T> {
    return generateValidated(
      (hint) =>
        withBackoff(() => this.callOnce(req, hint), {
          retries: this.opts.retries ?? 2,
          baseMs: this.opts.baseMs ?? 1000,
          sleep: this.opts.sleep,
        }),
      req.schema,
    );
  }

  private async callOnce<T>(req: GenerateRequest<T>, hint?: string): Promise<string> {
    const schema = this.schemaRejected ? undefined : toModelJsonSchema(req.schema);
    const first = await this.request(req, hint, schema);
    if (first !== SCHEMA_REJECTED) return first;
    this.schemaRejected = true;
    return (await this.request(req, hint, undefined)) as string;
  }

  private async request<T>(req: GenerateRequest<T>, hint: string | undefined, schema: Record<string, unknown> | undefined): Promise<string | typeof SCHEMA_REJECTED> {
    const doFetch = this.opts.fetch ?? globalThis.fetch;
    const body = {
      model: this.model,
      stream: false,
      format: schema ?? "json",
      messages: [
        { role: "system", content: req.system },
        { role: "user", content: withHint(req.prompt, hint), images: req.images.map((i) => i.bytes.toString("base64")) },
      ],
    };
    let res: Response;
    try {
      res = await doFetch(`${this.url}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? OLLAMA_TIMEOUT_MS),
      });
    } catch (e) {
      if (e instanceof Error && e.name === "TimeoutError") throw new AiError("NETWORK", `Ollama at ${this.url} timed out`);
      throw new AiError("NETWORK", `Could not reach Ollama at ${this.url}`);
    }
    if (!res.ok) {
      if (res.status === 404) {
        throw new AiError("BAD_MODEL", `Ollama model "${this.model}" not found; run: ollama pull ${this.model}`);
      }
      if (res.status >= 500) throw new AiError("NETWORK", `Ollama server error (${res.status})`);
      // A 400 while sending a schema format: most likely an Ollama too old for structured outputs. Caller retries with "json".
      if (schema && res.status === 400) return SCHEMA_REJECTED;
      throw new AiError("BAD_OUTPUT", `Ollama request failed (${res.status}); is model "${this.model}" pulled?`);
    }
    let data: any;
    try {
      data = await res.json();
    } catch {
      throw new AiError("BAD_OUTPUT", "Ollama returned a non-JSON response");
    }
    const text = data?.message?.content;
    if (typeof text !== "string" || !text) throw new AiError("BAD_OUTPUT", "Ollama returned no content");
    return text;
  }
}
