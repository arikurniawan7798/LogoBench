import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import type { RequestHandler } from "express";

const TYPES: Record<string, string> = { ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };
/** One file name directly inside assets/ (no slashes, so no way out of the folder). */
const NAME_RE = /^\/([A-Za-z0-9_.-]+\.(?:js|css))$/;

/**
 * Serves the built app's JS and CSS (content-hashed, so they never change) brotli- or gzip-compressed, compressing each
 * file once on first request and keeping the result in memory. Mount it at /assets before express.static; anything it
 * does not handle (other files, clients without br/gzip, missing files) falls through unchanged.
 */
export function compressedAssets(assetsDir: string): RequestHandler {
  const cache = new Map<string, Buffer>();
  return (req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    const m = NAME_RE.exec(req.path);
    if (!m) return next();
    const accept = String(req.headers["accept-encoding"] ?? "");
    const enc = /\bbr\b/.test(accept) ? "br" : /\bgzip\b/.test(accept) ? "gzip" : null;
    if (!enc) return next();
    const file = path.join(assetsDir, m[1]!);
    const key = `${enc}:${file}`;
    let body = cache.get(key);
    if (!body) {
      let raw: Buffer;
      try {
        raw = fs.readFileSync(file);
      } catch {
        return next();
      }
      body =
        enc === "br"
          ? zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } })
          : zlib.gzipSync(raw, { level: 9 });
      cache.set(key, body);
    }
    res.setHeader("Content-Type", TYPES[path.extname(file)]!);
    res.setHeader("Content-Encoding", enc);
    res.setHeader("Vary", "Accept-Encoding");
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    res.setHeader("Content-Length", String(body.length));
    if (req.method === "HEAD") res.end();
    else res.end(body);
  };
}
