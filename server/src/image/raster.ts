import sharp from "sharp";
import { HttpError } from "../errors.js";

const DEFAULT_MAX = 1024;
/** Decoder caps for untrusted images (uploads and stored logos): pixel count and wall-clock processing time. */
export const MAX_INPUT_PIXELS = 50_000_000;
export const SHARP_TIMEOUT_SECONDS = 5;

/**
 * The one way untrusted image bytes reach sharp: input pixel limit on, and a processing timeout so a pathological file
 * cannot hold a libuv worker indefinitely (SVG complexity is also capped by sanitizeSvg before this point).
 */
export function decodeImage(input: Buffer, opts: { density?: number } = {}): ReturnType<typeof sharp> {
  return sharp(input, { density: opts.density, limitInputPixels: MAX_INPUT_PIXELS }).timeout({ seconds: SHARP_TIMEOUT_SECONDS });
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
