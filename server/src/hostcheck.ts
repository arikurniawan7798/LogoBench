import type { Request, Response, NextFunction, RequestHandler } from "express";

/**
 * DNS-rebinding and cross-site request guard for a server that is only meant to be reached on loopback.
 *
 * - Host must be 127.0.0.1, localhost or [::1] on the server's port. A rebinding page (evil.com resolving to
 *   127.0.0.1) still sends `Host: evil.com:<port>`, so it is refused before any router runs.
 * - State-changing methods (anything but GET/HEAD/OPTIONS) that carry an Origin must come from one of those
 *   hosts (or an explicitly allowed origin, e.g. the Vite dev server). Browsers always send Origin on
 *   cross-site POST/PUT/DELETE, including "simple" multipart/text-plain ones; non-browser clients (curl,
 *   scripts) send none and are allowed.
 * - `publicHosts` (only passed by the read-only demo, from ALLOWED_HOSTS) adds public names behind a reverse proxy:
 *   exact names or one leading wildcard (`*.onrender.com`), see matchPublicHost. A write from such a host must carry
 *   no Origin or an Origin for that very host.
 */
export type HostCheckOptions = { port: number; extraOrigins?: string[]; publicHosts?: string[] };

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const LOOPBACK_NAMES = ["127.0.0.1", "localhost", "[::1]"];
/** hostname[:port] where hostname is dot-separated DNS labels (no trailing dot, no userinfo, nothing else). */
const HOST_HEADER_RE = /^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*)(?::(\d{1,5}))?$/;

/** Splits a Host header value into a lower-cased hostname, or null when it is not a plain DNS name with an 80/443 port. */
function publicHostname(hostHeader: string): string | null {
  const m = HOST_HEADER_RE.exec(hostHeader.toLowerCase());
  if (!m) return null;
  // The public proxy listens on 80/443; browsers omit those, some clients send them. Any other port is not our proxy.
  if (m[2] !== undefined && m[2] !== "80" && m[2] !== "443") return null;
  return m[1]!;
}

/**
 * True when `hostHeader` names one of the public `patterns` (already lower-cased, validated by config.ts): an exact
 * name, or `*.suffix` matching exactly one extra label on a label boundary (`a.onrender.com`, not `evilonrender.com`
 * nor `a.b.onrender.com`). Compared case-insensitively; an optional :80 or :443 is ignored.
 */
export function matchPublicHost(hostHeader: string, patterns: readonly string[]): boolean {
  const name = publicHostname(hostHeader);
  if (!name) return false;
  for (const p of patterns) {
    if (p.startsWith("*.")) {
      const suffix = p.slice(1); // ".onrender.com"
      if (name.endsWith(suffix)) {
        const label = name.slice(0, -suffix.length);
        if (label && !label.includes(".")) return true;
      }
    } else if (name === p) {
      return true;
    }
  }
  return false;
}

/** A browser Origin for `hostname` itself: canonical `http(s)://hostname`, no port other than 80/443, nothing else. */
function isSameHostOrigin(origin: string, hostname: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false; // includes "null"
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  if (url.origin !== origin.toLowerCase()) return false; // trailing slash, path, userinfo, trailing junk
  if (url.port !== "" && url.port !== "80" && url.port !== "443") return false;
  return url.hostname === hostname;
}

export function hostGuard(opts: HostCheckOptions): RequestHandler {
  const hosts = new Set<string>();
  for (const name of LOOPBACK_NAMES) {
    hosts.add(`${name}:${opts.port}`);
    if (opts.port === 80) hosts.add(name); // browsers omit the default port
  }
  const origins = new Set<string>([...hosts].map((h) => `http://${h}`));
  for (const o of opts.extraOrigins ?? []) origins.add(o.toLowerCase().replace(/\/+$/, ""));
  const publicHosts = opts.publicHosts ?? [];

  return (req: Request, res: Response, next: NextFunction) => {
    // Node keeps the first of several Host headers; a proxy in front may have routed on another one. Refuse them all.
    let hostHeaders = 0;
    for (let i = 0; i < req.rawHeaders.length; i += 2) if (req.rawHeaders[i]!.toLowerCase() === "host") hostHeaders++;
    const host = hostHeaders === 1 ? (req.headers.host ?? "").toLowerCase() : "";
    const loopback = hosts.has(host);
    const isPublic = !loopback && publicHosts.length > 0 && matchPublicHost(host, publicHosts);
    if (!loopback && !isPublic) {
      res.status(403).json({
        error: publicHosts.length
          ? "Forbidden: unexpected Host header."
          : `Forbidden: unexpected Host header. Open LogoBench at http://127.0.0.1:${opts.port}.`,
      });
      return;
    }
    if (!SAFE_METHODS.has(req.method)) {
      const origin = req.headers.origin;
      const ok = origin === undefined || (loopback ? origins.has(origin.toLowerCase()) : isSameHostOrigin(origin, publicHostname(host)!));
      if (!ok) {
        res.status(403).json({ error: "Forbidden: cross-origin request refused." });
        return;
      }
    }
    next();
  };
}
