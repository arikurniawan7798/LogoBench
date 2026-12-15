import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decodeImage, MAX_INPUT_PIXELS, SHARP_TIMEOUT_SECONDS } from "../src/image/raster.js";

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src");

describe("decoding untrusted images", () => {
  it("decodeImage sets a processing timeout and keeps the input pixel limit", () => {
    const img = decodeImage(Buffer.from("x"), { density: 192 }) as unknown as { options: { timeoutSeconds: number; input: { limitInputPixels: number } } };
    expect(SHARP_TIMEOUT_SECONDS).toBe(5);
    expect(img.options.timeoutSeconds).toBe(SHARP_TIMEOUT_SECONDS);
    expect(img.options.input.limitInputPixels).toBe(MAX_INPUT_PIXELS);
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
