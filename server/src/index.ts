import fs from "node:fs";
import path from "node:path";
import { createApp } from "./app.js";
import { assertBindAllowed, ConfigError, loadConfig, repoRoot, type Config } from "./config.js";
import { ensureDemoData } from "./demo/boot.js";
import { configureDemoImageSafety } from "./image/raster.js";

let config: Config;
try {
  config = loadConfig();
  assertBindAllowed(config);
} catch (e) {
  if (!(e instanceof ConfigError)) throw e;
  console.error(e.message);
  process.exit(1);
}
const { port, host, demo } = config;
if (!demo && process.env.ALLOWED_HOSTS) console.warn("ALLOWED_HOSTS is ignored outside DEMO_MODE.");
if (demo) configureDemoImageSafety();

// `--serve-web` (used by the root `npm start`) serves the built web app from web/dist.
let webDir: string | undefined;
if (process.argv.includes("--serve-web")) {
  webDir = path.join(repoRoot, "web", "dist");
  if (!fs.existsSync(path.join(webDir, "index.html"))) {
    console.error(`No web build found at ${webDir}. Run "npm run build" first (or use "npm start", which builds it).`);
    process.exit(1);
  }
}
// Host/Origin guard: only loopback hosts on this port (plus ALLOWED_HOSTS in demo mode). In dev (no --serve-web) the
// browser talks to the Vite dev server (strictPort 5173, see web/vite.config.ts), whose proxy rewrites Host but
// forwards its Origin.
const devOrigins = webDir ? [] : ["http://localhost:5173", "http://127.0.0.1:5173"];
// The demo is only "ready" (health 200) once its sample data is in place, so a platform does not route traffic early.
let ready = !demo;
const app = createApp({
  webDir,
  demo,
  repoUrl: config.repoUrl,
  trustProxy: config.trustProxy,
  ready: () => ready,
  hostCheck: { port, extraOrigins: devOrigins, publicHosts: config.allowedHosts },
});
app.listen(port, host, () => {
  console.log(`LogoBench listening on http://${host.includes(":") ? `[${host}]` : host}:${port}`);
  if (demo) {
    console.log(
      `Read-only demo mode: AI and writes are disabled. Data: ${config.dataDir}. ` +
        `Public hosts: ${config.allowedHosts.length ? config.allowedHosts.join(", ") : "(none, loopback only)"}.`,
    );
  }
  // Rate limits key on req.ip: with TRUST_PROXY it comes from X-Forwarded-For (only correct behind that many proxies).
  if (demo || config.trustProxy) {
    console.log(
      config.trustProxy
        ? `Trust proxy: ${config.trustProxy} hop(s); client IPs are read from X-Forwarded-For.`
        : "Trust proxy: off; client IPs are the TCP peer (set TRUST_PROXY behind a reverse proxy).",
    );
  }
});

if (demo) {
  ensureDemoData(config.dataDir).then(
    () => {
      ready = true;
    },
    (e) => {
      console.error("Seeding the demo data failed:", e);
      process.exit(1);
    },
  );
}
