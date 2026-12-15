/**
 * Pure helpers shared by the OpenAI-compatible and Cloudflare adapters: HTTP error classification, Retry-After parsing
 * and the daily-reset time. Detection of "daily free allowance used up" and "needs a paid plan" is heuristic (the exact
 * error bodies are not documented), so it lives in one small table-tested function that is easy to adjust.
 */

export type ErrorKind =
  | "QUOTA_EXHAUSTED"
  | "PAID_MODEL"
  | "RATE_LIMIT"
  | "BAD_KEY"
  | "BAD_MODEL"
  | "IMAGE_UNSUPPORTED"
  | "UNSUPPORTED_REQUEST"
  | "RESPONSE_FORMAT"
  | "NETWORK"
  | "BAD_OUTPUT";

export type ErrorFacts = {
  status: number;
  /** Provider error code when the body carries one (Cloudflare: errors[0].code, e.g. 4006). */
  code?: number | string;
  /** The provider's error message (already scrubbed of secrets). */
  message: string;
};

/** Words that clearly mean the daily free allowance is used up (not a short burst limit). A bare "quota" is weaker: it
 * only counts after the paid/billing check (OpenAI-style "exceeded your quota, check your plan and billing" is billing). */
const DAILY_RE = /daily|free allocation|neurons|per[- ]day/i;
/** A paid plan, billing or credits is required: a configuration problem, never retried or sent to the backup. */
const PAID_RE =
  /workers paid|billing|payment|subscription|credits?\b|not available on (the )?free|paid (plan|tier|account)|requires? (a )?paid|insufficient[_ ]?(funds|balance|credit)/i;
const KEY_RE = /api[ _-]?key|token|auth|unauthori[sz]ed|forbidden|permission|credential|invalid[_ ]?key/i;
const MODEL_RE = /model.{0,40}(not found|does not exist|unknown|invalid|not supported|unavailable)|no such model|unknown model|invalid model|no endpoints found/i;
const FORMAT_RE = /response_format|json_object|json[_ ]mode|json_schema/i;
const IMAGE_RE = /image|vision|multimodal|image_url|modalit|content part|content type/i;
/** The model expects a different input schema altogether (seen live: Cloudflare's clef models answer 400, code 5006,
 * "Bad input: required properties at / are model,state,questions"): not a chat model, so not usable here. */
const WRONG_API_RE = /required propert/i;

/**
 * Classifies a non-2xx answer. Order matters:
 *  1. daily allowance used up (Cloudflare 4006, or daily/neurons/free-allocation words) -> QUOTA_EXHAUSTED (even when
 *     the text also says "upgrade to Workers Paid": the free plan answers with an error, it does not bill);
 *  2. 402, or a paid-plan/billing/credits message -> PAID_MODEL (a config problem: "upgrade to Workers Paid" without
 *     daily/neurons words lands here); then a bare "quota" -> QUOTA_EXHAUSTED;
 *  3. 5xx -> NETWORK; 429 -> RATE_LIMIT; 401 / key-ish 403 -> BAD_KEY; other 403 / 404 / "model not found" -> BAD_MODEL;
 *  4. 400/422 "required properties" (a non-chat input schema) -> UNSUPPORTED_REQUEST; about response_format ->
 *     RESPONSE_FORMAT (the caller retries without it); about images -> IMAGE_UNSUPPORTED;
 *  5. anything else -> BAD_OUTPUT.
 */
export function classifyHttpError(f: ErrorFacts): ErrorKind {
  const { status, message } = f;
  const code = f.code === undefined ? undefined : String(f.code);
  const is4xx = status >= 400 && status < 500;
  if (is4xx && (code === "4006" || DAILY_RE.test(message))) return "QUOTA_EXHAUSTED";
  if (status === 402 || (is4xx && PAID_RE.test(message))) return "PAID_MODEL";
  if (is4xx && /quota/i.test(message)) return "QUOTA_EXHAUSTED";
  if (status >= 500) return "NETWORK";
  if (status === 429) return "RATE_LIMIT";
  if (status === 401 || (status === 403 && KEY_RE.test(message)) || code === "10000") return "BAD_KEY";
  if (status === 403 || status === 404 || (is4xx && MODEL_RE.test(message))) return "BAD_MODEL";
  if ((status === 400 || status === 422) && WRONG_API_RE.test(message)) return "UNSUPPORTED_REQUEST";
  if ((status === 400 || status === 422) && FORMAT_RE.test(message)) return "RESPONSE_FORMAT";
  if ((status === 400 || status === 413 || status === 415 || status === 422) && IMAGE_RE.test(message)) return "IMAGE_UNSUPPORTED";
  return "BAD_OUTPUT";
}

/** The next 00:00 UTC strictly after `now` (Cloudflare's documented daily reset). */
export function nextUtcMidnight(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
}

/** Retry-After as whole seconds: delta-seconds or an HTTP-date (relative to `now`); undefined when absent/invalid/past. */
export function parseRetryAfter(value: string | null | undefined, now: Date): number | undefined {
  const v = (value ?? "").trim();
  if (!v) return undefined;
  if (/^\d+(\.\d+)?$/.test(v)) {
    const s = Number(v);
    return s > 0 ? Math.ceil(s) : undefined;
  }
  const t = Date.parse(v);
  if (!Number.isFinite(t)) return undefined;
  const s = (t - now.getTime()) / 1000;
  return s > 0 ? Math.ceil(s) : undefined;
}

/** Hours and minutes until `resetsAt`, e.g. "about 3 h 20 min" (for server-side messages; the UI shows local time). */
export function untilText(resetsAt: Date, now: Date): string {
  const min = Math.max(1, Math.round((resetsAt.getTime() - now.getTime()) / 60_000));
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? `about ${h} h${m ? ` ${m} min` : ""}` : `about ${m} min`;
}
