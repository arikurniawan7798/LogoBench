import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** DEMO_MODE=1 or DEMO_MODE=true (case-insensitive, surrounding spaces ignored). */
export const isDemoValue = (v: string | undefined): boolean => /^(1|true)$/i.test((v ?? "").trim());

// The read-only public demo never reads .env (it must never pick up a GEMINI_API_KEY from a file next to the code).
if (!isDemoValue(process.env.DEMO_MODE)) dotenv.config({ path: path.join(repoRoot, ".env"), quiet: true });

/** Current free-tier Gemini vision "flash" model; override via settings. */
export const DEFAULT_GEMINI_MODEL = "gemini-3.6-flash";
/** Request timeouts (ms); vision models can be slow to load locally. */
export const GEMINI_TIMEOUT_MS = 60_000;
export const OLLAMA_TIMEOUT_MS = 180_000;
/** OpenAI-compatible endpoints and Cloudflare Workers AI (hosted vision models can take a while on a cold start). */
export const OPENAI_COMPAT_TIMEOUT_MS = 120_000;
export const DEFAULT_OLLAMA_MODEL = "llama3.2-vision";
export const DEFAULT_OLLAMA_URL = "http://localhost:11434";
/** Linked from the demo banner ("Get the source on GitHub"); override with DEMO_REPO_URL. */
export const DEFAULT_REPO_URL = "https://github.com/arikurniawan7798/LogoBench";

/** A configuration value that makes the server refuse to start. Messages never echo values (they may come from .env). */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export type Config = {
  port: number;
  dataDir: string;
  /** Never set in demo mode. */
  geminiKey?: string;
  /** OPENAI_COMPAT_API_KEY: the key for the configured OpenAI-compatible endpoint. Never set in demo mode. */
  openaiKey?: string;
  /** CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN for Workers AI. Never set in demo mode. */
  cloudflareAccountId?: string;
  cloudflareToken?: string;
  /** Read-only public demo (DEMO_MODE). */
  demo: boolean;
  /** Address to listen on (HOST, default 127.0.0.1). Non-loopback addresses are only allowed in demo mode. */
  host: string;
  /** Extra public host names for the Host/Origin guard (ALLOWED_HOSTS plus a platform-announced host name); always empty outside demo mode. */
  allowedHosts: string[];
  /** Number of reverse-proxy hops to trust for the client IP (TRUST_PROXY), or false. */
  trustProxy: number | false;
  /** Source link shown by the demo banner (DEMO_REPO_URL). */
  repoUrl: string;
};

const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
/** An exact DNS name (two or more labels), or "*." plus a name of two or more labels. No port, no trailing dot. */
const HOST_PATTERN_RE = new RegExp(`^(?:\\*\\.)?${LABEL}(?:\\.${LABEL})+$`);

function parseAllowedHosts(raw: string | undefined): string[] {
  const out: string[] = [];
  for (const part of (raw ?? "").split(",")) {
    const name = part.trim().toLowerCase();
    if (!name) continue;
    if (!HOST_PATTERN_RE.test(name)) {
      throw new ConfigError(
        `ALLOWED_HOSTS: entry ${out.length + 1} is not a host name. Use exact names like demo.example.com or one leading wildcard like *.onrender.com (no scheme, port or trailing dot).`,
      );
    }
    out.push(name);
  }
  return out;
}

/**
 * Public host names that hosting platforms announce to the container: Render sets RENDER_EXTERNAL_HOSTNAME
 * (<name>.onrender.com), Hugging Face Spaces set SPACE_HOST (<owner>-<space>.hf.space). Malformed values are skipped.
 */
function platformHosts(env: NodeJS.ProcessEnv): string[] {
  // SPACE_HOST may list a custom domain after the hf.space name, comma-separated.
  return [env.RENDER_EXTERNAL_HOSTNAME, env.SPACE_HOST]
    .flatMap((v) => (v ?? "").split(","))
    .map((v) => v.trim().toLowerCase())
    .filter((v) => v && !v.startsWith("*") && HOST_PATTERN_RE.test(v));
}

function parseTrustProxy(raw: string | undefined): number | false {
  const v = (raw ?? "").trim();
  if (!v) return false;
  if (!/^\d{1,2}$/.test(v) || Number(v) > 10) throw new ConfigError("TRUST_PROXY must be a number of proxy hops between 0 and 10.");
  return Number(v) || false;
}

function parseRepoUrl(raw: string | undefined): string {
  const v = (raw ?? "").trim();
  if (!v) return DEFAULT_REPO_URL;
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    throw new ConfigError("DEMO_REPO_URL must be an https:// URL.");
  }
  if (url.protocol !== "https:") throw new ConfigError("DEMO_REPO_URL must be an https:// URL.");
  return url.href;
}

/** Reads the server configuration from the environment (process.env by default). Throws ConfigError on invalid values. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const demo = isDemoValue(env.DEMO_MODE);
  // A relative DATA_DIR is resolved from the repository root (npm workspace scripts run with cwd server/).
  // The demo writes its seeded sample data to an ephemeral folder unless DATA_DIR says otherwise.
  const dataDir = env.DATA_DIR
    ? path.resolve(repoRoot, env.DATA_DIR)
    : demo
      ? path.join(os.tmpdir(), "logobench-demo")
      : path.join(repoRoot, "data");
  return {
    port: Number(env.PORT) || 3001,
    dataDir,
    // The demo never reads any key or account id.
    geminiKey: demo ? undefined : env.GEMINI_API_KEY || undefined,
    openaiKey: demo ? undefined : env.OPENAI_COMPAT_API_KEY?.trim() || undefined,
    cloudflareAccountId: demo ? undefined : env.CLOUDFLARE_ACCOUNT_ID?.trim() || undefined,
    cloudflareToken: demo ? undefined : env.CLOUDFLARE_API_TOKEN?.trim() || undefined,
    demo,
    host: (env.HOST ?? "").trim() || "127.0.0.1",
    allowedHosts: demo ? [...new Set([...parseAllowedHosts(env.ALLOWED_HOSTS), ...platformHosts(env)])] : [],
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    repoUrl: demo ? parseRepoUrl(env.DEMO_REPO_URL) : DEFAULT_REPO_URL,
  };
}

/** True for addresses that only accept connections from this machine. */
export function isLoopbackHost(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return h === "localhost" || h === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

/** LogoBench has no accounts: listening on a public interface is only allowed for the read-only demo. */
export function assertBindAllowed(config: Pick<Config, "host" | "demo">): void {
  if (!config.demo && !isLoopbackHost(config.host)) {
    throw new ConfigError(
      "Binding to a non-loopback address is only allowed in DEMO_MODE: LogoBench has no login. Unset HOST to listen on 127.0.0.1.",
    );
  }
}
