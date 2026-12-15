import { defineConfig } from "vitest/config";

// Several tests render PNGs, zips and PDFs with sharp/pdfkit. They take 1-3 s alone, but with every test file running in
// parallel on a busy machine a few went past vitest's 5 s default (seen before and after the demo-mode work), so allow
// more time per test. A genuinely hung test still fails.
export default defineConfig({
  test: { testTimeout: 20_000 },
});
