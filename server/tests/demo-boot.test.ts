import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ensureDemoData } from "../src/demo/boot.js";
import { configureDemoImageSafety, resetImageSafety } from "../src/image/raster.js";
import { BRANDS } from "../src/demo/content.js";

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "logobench-boot-"));
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await fs.rm(root, { recursive: true, force: true });
});

describe("ensureDemoData", () => {
  it("seeds a missing data dir without network, logging progress, and leaves no temp folder behind", async () => {
    const fetchSpy = vi.fn(async () => {
      throw new Error("network access during boot seeding");
    });
    vi.stubGlobal("fetch", fetchSpy);
    const target = path.join(root, "logobench-demo");
    const lines: string[] = [];
    const started = Date.now();
    expect(await ensureDemoData(target, (l) => lines.push(l))).toBe("seeded");
    expect(Date.now() - started).toBeLessThan(20_000);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((await fs.readdir(path.join(target, "projects"))).length).toBe(BRANDS.length);
    expect(lines.join("\n")).toMatch(/seeding/i);
    expect(lines.join("\n")).toMatch(/ready/i);
    expect(await fs.readdir(root)).toEqual(["logobench-demo"]);
  }, 60_000);

  it("seeds an existing empty dir", async () => {
    const target = path.join(root, "empty");
    await fs.mkdir(target);
    expect(await ensureDemoData(target, () => {})).toBe("seeded");
    expect((await fs.readdir(path.join(target, "projects"))).length).toBe(BRANDS.length);
  }, 60_000);

  it("the seeded logos pass the strict demo image profile", async () => {
    configureDemoImageSafety();
    try {
      expect(await ensureDemoData(path.join(root, "strict"), () => {})).toBe("seeded");
    } finally {
      resetImageSafety();
    }
  }, 60_000);

  it("keeps a non-empty dir as it is", async () => {
    const target = path.join(root, "full");
    await fs.mkdir(path.join(target, "projects"), { recursive: true });
    expect(await ensureDemoData(target, () => {})).toBe("existing");
    expect(await fs.readdir(path.join(target, "projects"))).toEqual([]);
  });
});
