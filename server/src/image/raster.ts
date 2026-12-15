import sharp from "sharp";
import { HttpError } from "../errors.js";
import { setSvgLimits, SVG_LIMITS_DEMO, SVG_LIMITS_LOCAL } from "../svg.js";

const DEFAULT_MAX = 1024;
/** Decoder caps for untrusted images (uploads and stored logos): pixel count and processing time. */
export const MAX_INPUT_PIXELS = 50_000_000;
/** Local: long enough for a big real-world file. Demo: short (it only ever decodes its own seeded logos). */
export const LOCAL_TIMEOUT_SECONDS = 60;
export const DEMO_TIMEOUT_SECONDS = 5;
let timeoutSeconds = LOCAL_TIMEOUT_SECONDS;

/**
 * The one way untrusted image bytes reach sharp: input pixel limit on, and a processing timeout. Note that the timeout
 * is checked between libvips work units; it does not interrupt librsvg while it renders one SVG, so it does not bound
 * a pathological SVG (see SECURITY.md). SVG reference amplification is capped earlier by sanitizeSvg.
 */
export function decodeImage(input: Buffer, opts: { density?: number } = {}): ReturnType<typeof sharp> {
  return sharp(input, { density: opts.density, limitInputPixels: MAX_INPUT_PIXELS }).timeout({ seconds: timeoutSeconds });
}

const LOCAL_SHARP = { concurrency: sharp.concurrency(), cache: sharp.cache() };

/**
 * Demo mode (called once at startup): strict SVG caps, a short decode timeout, one libvips thread per image and a small
 * cache, so the two render slots leave the libuv threadpool (UV_THREADPOOL_SIZE=8 in the image) free for file and
 * static I/O. Local mode never calls this.
 */
export function configureDemoImageSafety(): void {
  setSvgLimits(SVG_LIMITS_DEMO);
  timeoutSeconds = DEMO_TIMEOUT_SECONDS;
  sharp.concurrency(1);
  sharp.cache({ memory: 32, files: 0, items: 32 });
}

/** Back to the local defaults (tests). */
export function resetImageSafety(): void {
  setSvgLimits(SVG_LIMITS_LOCAL);
  timeoutSeconds = LOCAL_TIMEOUT_SECONDS;
  sharp.concurrency(LOCAL_SHARP.concurrency);
  sharp.cache({ memory: LOCAL_SHARP.cache.memory.max, files: LOCAL_SHARP.cache.files.max, items: LOCAL_SHARP.cache.items.max });
}

/** Normalize any supported logo (SVG/PNG/JPG/WebP) to a PNG that fits inside maxSize x maxSize. Failures become a fixed-message 422. */
export async function rasterizeToPng(bytes: Buffer, mime: string, opts: { maxSize?: number } = {}): Promise<Buffer> {
  const max = Math.max(1, Math.min(opts.maxSize ?? DEFAULT_MAX, 4096));
  try {
    return await decodeImage(bytes, { density: mime === "image/svg+xml" ? 192 : undefined })
      .rotate() // honour EXIF orientation (no-op for SVG/PNG without it)
      .resize({ width: max, height: max, fit: "inside", withoutEnlargement: mime !== "image/svg+xml" })
      .png()
      .toBuffer();
  } catch {
    throw new HttpError(422, "Could not process image");
  }
}

/** The one way images reach a model: PNG, fitted inside 1024x1024 (no upscaling of rasters), EXIF-upright. 422 if undecodable. */
export async function imageForModel(bytes: Buffer, mime: string, opts: { maxSize?: number } = {}): Promise<{ mime: "image/png"; bytes: Buffer }> {
  return { mime: "image/png", bytes: await rasterizeToPng(bytes, mime, opts) };
}
