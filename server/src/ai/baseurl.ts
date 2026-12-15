import { isLoopbackHost } from "../config.js";

const MAX_URL = 500;

/**
 * Validates a user-configured OpenAI-compatible base URL. https only (http only for loopback hosts such as a local
 * LM Studio or llama.cpp server); no embedded credentials, query string or fragment (tokens belong in .env, not in a
 * URL that is stored in settings.json and shown on the Settings page). Trailing slashes are trimmed.
 * Error messages are fixed text: they never echo the value.
 */
export function validateBaseUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  const v = raw.trim();
  if (!v) return { ok: false, error: "base URL is empty" };
  if (v.length > MAX_URL) return { ok: false, error: `base URL is longer than ${MAX_URL} characters` };
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return { ok: false, error: "base URL is not a valid URL" };
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return { ok: false, error: "base URL must start with https://" };
  if (u.protocol === "http:" && !isLoopbackHost(u.hostname)) {
    return { ok: false, error: "base URL must use https:// (plain http:// is only allowed for localhost / 127.0.0.1 / [::1])" };
  }
  if (u.username || u.password) return { ok: false, error: "base URL must not contain a user name or password; put API keys in .env" };
  if (u.search || v.includes("?")) return { ok: false, error: "base URL must not contain a query string; put API keys in .env" };
  if (u.hash || v.includes("#")) return { ok: false, error: "base URL must not contain a #fragment" };
  return { ok: true, url: `${u.origin}${u.pathname.replace(/\/+$/, "")}` };
}

/** True when the base URL points at OpenRouter (where only ":free" model variants are allowed). */
export function isOpenRouter(baseUrl: string): boolean {
  try {
    const h = new URL(baseUrl).hostname.toLowerCase();
    return h === "openrouter.ai" || h.endsWith(".openrouter.ai");
  } catch {
    return false;
  }
}

export const OPENROUTER_FREE_ONLY = "Only OpenRouter models ending in :free are allowed (LogoBench only uses free models).";

/** Free-only guard for hosts where it can be checked: OpenRouter model ids must end in ":free". Null when fine. */
export function freeModelProblem(baseUrl: string, model: string): string | null {
  if (isOpenRouter(baseUrl) && !model.trim().endsWith(":free")) return OPENROUTER_FREE_ONLY;
  return null;
}

/** Hosts whose OpenAI-compatible API is known to accept response_format {type:"json_object"} (also used with images
 * only as a hint: a 400/422 about it is retried without it, see openai-compat.ts). */
const JSON_MODE_HOSTS = ["api.mistral.ai", "api.groq.com", "openrouter.ai"];
export function jsonModeKnown(baseUrl: string): boolean {
  try {
    return JSON_MODE_HOSTS.includes(new URL(baseUrl).hostname.toLowerCase());
  } catch {
    return false;
  }
}
