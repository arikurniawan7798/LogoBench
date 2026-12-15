import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import {
  configureDemoImageSafety,
  decodeImage,
  DEMO_TIMEOUT_SECONDS,
  LOCAL_TIMEOUT_SECONDS,
  MAX_INPUT_PIXELS,
  resetImageSafety,
} from "../src/image/raster.js";
import { activeSvgLimits, SVG_LIMITS_DEMO, SVG_LIMITS_LOCAL } from "../src/svg.js";

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src");

describe("decoding untrusted images", () => {
  it("decodeImage keeps the input pixel limit and a processing timeout: 60 s locally, 5 s in the demo", () => {
    type Opts = { options: { timeoutSeconds: number; input: { limitInputPixels: number } } };
    const local = decodeImage(Buffer.from("x"), { density: 192 }) as unknown as Opts;
    expect(LOCAL_TIMEOUT_SECONDS).toBe(60);
    expect(local.options.timeoutSeconds).toBe(LOCAL_TIMEOUT_SECONDS);
    expect(local.options.input.limitInputPixels).toBe(MAX_INPUT_PIXELS);
    try {
      configureDemoImageSafety();
      const demo = decodeImage(Buffer.from("x")) as unknown as Opts;
      expect(DEMO_TIMEOUT_SECONDS).toBe(5);
      expect(demo.options.timeoutSeconds).toBe(DEMO_TIMEOUT_SECONDS);
      expect(activeSvgLimits()).toBe(SVG_LIMITS_DEMO);
      expect(sharp.concurrency()).toBe(1);
    } finally {
      resetImageSafety();
    }
    expect(activeSvgLimits()).toBe(SVG_LIMITS_LOCAL);
    expect((decodeImage(Buffer.from("x")) as unknown as Opts).options.timeoutSeconds).toBe(LOCAL_TIMEOUT_SECONDS);
  });

  /**
   * Fail-safe: every sharp(...) call in the server either goes through decodeImage (uploads, stored logos), creates a
   * blank canvas, or re-reads a PNG this code produced itself (already decoded once, under the limits above).
   */
  it("no other code path hands raw bytes to sharp", () => {
    const allowed: Record<string, RegExp[]> = {
      "image/raster.ts": [/sharp\(input, \{/],
      "export/background.ts": [/sharp\(\{ create:/],
      "colors/extract.ts": [/sharp\(await rasterizeToPng\(/],
      "export/package.ts": [/sharp\(await rasterizeToPng\(/],
      "mockups/logo.ts": [/sharp\(png\)/, /sharp\(out, \{ raw:/],
      "report/pdf.ts": [/sharp\(png\)/],
    };
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (e.name.endsWith(".ts")) {
          const rel = path.relative(SRC, full).replace(/\\/g, "/");
          fs.readFileSync(full, "utf8").split("\n").forEach((line, i) => {
            if (!/\bsharp\(/.test(line)) return;
            if (!(allowed[rel] ?? []).some((re) => re.test(line))) offenders.push(`${rel}:${i + 1}: ${line.trim()}`);
          });
        }
      }
    };
    walk(SRC);
    expect(offenders).toEqual([]);
  });
});
