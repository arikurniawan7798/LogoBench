import fs from "node:fs/promises";
import path from "node:path";
import { seedDemo } from "./seed.js";

/**
 * Demo boot: makes sure `dataDir` holds the sample data. An empty or missing folder is seeded (FakeProvider, no
 * network) into a temporary sibling that is renamed into place when complete, so a crash mid-seed never leaves a
 * half-filled folder that a later boot would mistake for seeded data. A non-empty folder is used as it is.
 */
export async function ensureDemoData(dataDir: string, log: (line: string) => void = console.log): Promise<"seeded" | "existing"> {
  const target = path.resolve(dataDir);
  const entries = await fs.readdir(target).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return [] as string[];
    throw e;
  });
  if (entries.length > 0) {
    log(`Demo data found in ${target}; using it as is.`);
    return "existing";
  }
  const tmp = `${target}.seeding-${process.pid}-${Date.now()}`;
  const started = Date.now();
  log(`Seeding demo data into ${target} ...`);
  try {
    await seedDemo({ dataDir: tmp, log });
    await fs.rm(target, { recursive: true, force: true }); // only ever an empty folder here
    await fs.rename(tmp, target);
  } catch (e) {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
    throw e;
  }
  log(`Demo data ready in ${((Date.now() - started) / 1000).toFixed(1)} s.`);
  return "seeded";
}
