import type { ApiError } from "../api";
import { href } from "../router";

const SETTINGS_CODES = new Set(["NO_KEY", "BAD_KEY", "BAD_MODEL"]);

export function titleFor(code: string): string {
  switch (code) {
    case "RATE_LIMIT":
      return "Rate limit reached";
    case "QUOTA_EXHAUSTED":
      return "Daily free limit reached";
    case "NO_KEY":
      return "No API key configured";
    case "BAD_KEY":
      return "API key rejected";
    case "BAD_MODEL":
      return "Model not available";
    case "BAD_OUTPUT":
      return "The model's answer could not be used";
    case "NETWORK":
      return "Could not reach the AI provider";
    case "OFFLINE":
      return "Server unreachable";
    case "UNSUPPORTED_MEDIA":
      return "Unsupported file";
    case "TOO_LARGE":
      return "File too large";
    case "NOT_FOUND":
      return "Not found";
    case "DEMO_MODE":
      return "Read-only demo";
    case "TOO_MANY_REQUESTS":
      return "Too many requests";
    case "SERVER_BUSY":
      return "Server busy";
    default:
      return "Something went wrong";
  }
}

/** The retry hint for a RATE_LIMIT error, or null for any other code. */
export function retryNote(error: ApiError): string | null {
  if (error.code !== "RATE_LIMIT" && error.code !== "TOO_MANY_REQUESTS" && error.code !== "SERVER_BUSY") return null;
  const retry = error.retryAfterSec ? Math.ceil(error.retryAfterSec) : null;
  if (retry === null) return "Wait a moment before trying again.";
  if (error.code !== "RATE_LIMIT") return `You can try again in about ${retry} ${retry === 1 ? "second" : "seconds"}.`;
  return `The provider asked us to wait. You can try again in about ${retry} ${retry === 1 ? "second" : "seconds"}.`;
}

export const needsSettings = (error: ApiError) => SETTINGS_CODES.has(error.code);

/** For QUOTA_EXHAUSTED: when the free allowance resets, in the viewer's local time zone; null when unknown. */
export function quotaResetNote(error: ApiError): string | null {
  if (error.code !== "QUOTA_EXHAUSTED" || !error.resetsAt) return null;
  const d = new Date(error.resetsAt);
  if (Number.isNaN(d.getTime())) return null;
  const when = d.toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  return `The free allowance resets at ${when} (your local time).`;
}

/**
 * Title, message, retry hint and Settings link for a normalized error. Shared by the inline ErrorBanner and the error
 * toast so the copy lives in one place. All text is rendered as plain React text.
 */
export function ErrorDetails({ error, title, onNavigate }: { error: ApiError; title?: string; onNavigate?: () => void }) {
  const retry = retryNote(error);
  const reset = quotaResetNote(error);
  return (
    <>
      <p className="font-semibold text-fg">{title ?? titleFor(error.code)}</p>
      <p className="break-words text-fg-muted">{error.message}</p>
      {retry && <p className="font-medium text-fg">{retry}</p>}
      {reset && <p className="font-medium text-fg">{reset}</p>}
      {error.code === "QUOTA_EXHAUSTED" &&
        (/backup provider/i.test(error.message) ? (
          // The server's message already suggests a backup: just link to it.
          <p>
            <a href={href.settings()} onClick={onNavigate}>
              Open Settings
            </a>
          </p>
        ) : (
          <p>
            <a href={href.settings()} onClick={onNavigate}>
              Set up a backup provider in Settings
            </a>{" "}
            to keep working until then.
          </p>
        ))}
      {needsSettings(error) && (
        <p>
          <a href={href.settings()} onClick={onNavigate}>
            Open Settings for setup steps
          </a>
        </p>
      )}
    </>
  );
}
