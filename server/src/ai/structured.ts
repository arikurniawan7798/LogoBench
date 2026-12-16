import { z } from "zod";
import { AiError } from "./provider.js";

/** Corrective hints for BAD_OUTPUT errors raised by our own parsing/validation (built only from our own text).
 * A side table rather than an AiError subclass: provider.ts -> gemini.ts -> structured.ts is an import cycle. */
const shapeHints = new WeakMap<AiError, string>();
function shapeError(message: string, hint: string): AiError {
  const e = new AiError("BAD_OUTPUT", message);
  shapeHints.set(e, hint);
  return e;
}

const RETRY_TAIL = "Reply again with ONLY the JSON object in the exact shape described.";

/** Plain description of a validation issue. Only schema-known path segments and our own wording: never model text. */
function describeIssue(issue: z.core.$ZodIssue): string {
  const path = issue.path
    .map((p) => (typeof p === "number" ? String(p) : typeof p === "string" && /^[A-Za-z0-9_]{1,40}$/.test(p) ? p : "?"))
    .join(".");
  const what: Record<string, string> = {
    invalid_type: `expected ${"expected" in issue ? String(issue.expected) : "another type"}`,
    unrecognized_keys: "unexpected extra keys",
    too_big: "value too large or too long",
    too_small: "value too small, too short or empty",
    invalid_value: "value not one of the allowed options",
    invalid_format: "value in the wrong format",
  };
  return `at ${path || "(root)"}: ${what[issue.code] ?? "invalid value"}`;
}

/** Find the first balanced top-level JSON object in text (string-aware). */
function extractObject(text: string): string | null {
  const start = text.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return text.slice(start, i + 1);
  }
  return null;
}

export function parseModelJson<T>(raw: string, schema: z.ZodType<T>): T {
  const text = raw.replace(/```(?:json)?/gi, "");
  const obj = extractObject(text);
  const notJson = `Your previous reply was not a single valid JSON object. ${RETRY_TAIL}`;
  if (!obj) throw shapeError("Model reply contained no JSON object", notJson);
  let value: unknown;
  try {
    value = JSON.parse(obj);
  } catch {
    throw shapeError("Model reply was not valid JSON", notJson);
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw shapeError(
      `Model JSON failed validation at ${issue.path.join(".") || "(root)"}: ${issue.message}`,
      `Your previous reply did not match the required JSON shape: ${describeIssue(issue)}. ${RETRY_TAIL}`,
    );
  }
  return parsed.data;
}

/**
 * Call the model, validate; on BAD_OUTPUT retry exactly once. When our own validation failed, the retry gets a
 * corrective hint (`call(hint)`) for the provider to append to the user prompt; the first call gets none.
 */
export async function generateValidated<T>(call: (hint?: string) => Promise<string>, schema: z.ZodType<T>): Promise<T> {
  let hint: string | undefined;
  try {
    return parseModelJson(await call(), schema);
  } catch (e) {
    if (!(e instanceof AiError) || e.code !== "BAD_OUTPUT") throw e;
    hint = shapeHints.get(e);
  }
  return parseModelJson(await call(hint), schema);
}

/** User prompt plus an optional corrective hint (our own text only). */
export function withHint(prompt: string, hint?: string): string {
  return hint ? `${prompt}\n\n${hint}` : prompt;
}

const jsonSchemaCache = new WeakMap<object, Record<string, unknown> | null>();

/**
 * JSON Schema for a provider's native structured output (Gemini responseJsonSchema, Ollama format), describing the
 * schema's OUTPUT type, fully inlined (no $ref/$defs) and without $schema. Undefined when the schema cannot be
 * represented (transforms, dates, ...): callers then fall back to plain JSON mode. Zod validation of the reply stays
 * the source of truth either way.
 */
export function toModelJsonSchema(schema: z.ZodType): Record<string, unknown> | undefined {
  const hit = jsonSchemaCache.get(schema);
  if (hit !== undefined) return hit ?? undefined;
  let out: Record<string, unknown> | null = null;
  try {
    const js = z.toJSONSchema(schema, { target: "draft-2020-12", io: "output", reused: "inline", cycles: "throw", unrepresentable: "throw" }) as Record<
      string,
      unknown
    >;
    delete js.$schema;
    const text = JSON.stringify(js);
    if (js.type === "object" && !text.includes('"$ref"') && !text.includes('"$defs"')) out = js;
  } catch {
    out = null;
  }
  jsonSchemaCache.set(schema, out);
  return out ?? undefined;
}

export type BackoffOpts = { retries: number; baseMs: number; sleep?: (ms: number) => Promise<void> };

/** Longest server retry hint we will wait out in-request (seconds). */
export const MAX_RETRY_AFTER_SEC = 20;
const MAX_SLEEP_MS = MAX_RETRY_AFTER_SEC * 1000;

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function withBackoff<T>(fn: () => Promise<T>, opts: BackoffOpts): Promise<T> {
  const sleep = opts.sleep ?? defaultSleep;
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      const retryable = e instanceof AiError && (e.code === "RATE_LIMIT" || e.code === "NETWORK");
      if (!retryable || attempt >= opts.retries) throw e;
      // Fail fast on long server hints so the UI can show the wait instead of holding the request.
      if (e.retryAfterSec && e.retryAfterSec > MAX_RETRY_AFTER_SEC) throw e;
      const exp = opts.baseMs * 2 ** attempt;
      await sleep(Math.min(MAX_SLEEP_MS, e.retryAfterSec ? Math.max(e.retryAfterSec * 1000, exp) : exp));
    }
  }
}
