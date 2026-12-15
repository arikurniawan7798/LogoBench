import crypto from "node:crypto";
import type { Request, Response, NextFunction, RequestHandler } from "express";

/**
 * Response hardening, sent in every mode (it changes nothing a same-origin browser session relies on):
 * no MIME sniffing, no referrer, no framing, no camera/microphone/geolocation, and an isolated browsing context.
 * Routes that serve user files (the uploaded logo) still set their own stricter Content-Security-Policy.
 */
export function securityHeaders(): RequestHandler {
  return (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    next();
  };
}

/**
 * CSP hash sources ('sha256-…') for every inline <script> (one without a src attribute) in an HTML document.
 * Computed from the built index.html when the server starts, so the policy cannot drift from the page
 * (web/index.html applies the saved theme before first paint with a small inline script).
 */
export function inlineScriptHashes(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (/\bsrc\s*=/i.test(m[1]!)) continue;
    out.push(`'sha256-${crypto.createHash("sha256").update(m[2]!, "utf8").digest("base64")}'`);
  }
  return out;
}

/** Content-Security-Policy for the single-page app: everything from this origin, inline styles (React style props). */
export function spaContentSecurityPolicy(scriptHashes: string[]): string {
  return [
    "default-src 'self'",
    ["script-src 'self'", ...scriptHashes].join(" "),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}
