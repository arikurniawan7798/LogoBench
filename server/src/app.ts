import express from "express";
import fs from "node:fs";
import path from "node:path";
import { Store } from "./storage.js";
import { loadConfig } from "./config.js";
import { createProvider, type Provider, type ProviderDeps } from "./ai/provider.js";
import type { AppContext } from "./context.js";
import { projectService } from "./projects.js";
import { projectsRouter } from "./routes/projects.js";
import { reviewRouter } from "./routes/review.js";
import { advancedRouter } from "./routes/advanced.js";
import { formsRouter, projectBriefRouter } from "./routes/forms.js";
import { colorsRouter } from "./routes/colors.js";
import { typeRouter } from "./routes/type.js";
import { exportRouter } from "./routes/export.js";
import { mockupsRouter } from "./routes/mockups.js";
import { compareRouter } from "./routes/compare.js";
import { settingsRouter } from "./routes/settings.js";
import { identityRouter } from "./routes/identity.js";
import type { FontFetcher } from "./identity/fonts.js";
import { loadSettings } from "./settings.js";
import { errorHandler } from "./errors.js";
import { MAX_UPLOAD_BYTES, MAX_JSON_BYTES } from "./limits.js";
import { hostGuard, type HostCheckOptions } from "./hostcheck.js";
import { createRateLimits, DEMO_RATE_LIMITS, heavyPassThrough, type RateLimitOptions } from "./ratelimit.js";
import { DemoDisabledProvider, demoReadOnly } from "./demo/guard.js";
import { compressedAssets } from "./compress.js";
import { inlineScriptHashes, securityHeaders, spaContentSecurityPolicy } from "./security.js";

export function createApp(
  deps: {
    dataDir?: string;
    provider?: Provider;
    /** Injectables (fetch, sleep, clock) for the providers built from settings. Tests only. */
    providerDeps?: ProviderDeps;
    limits?: { uploadBytes?: number; jsonBytes?: number };
    fontFetcher?: FontFetcher;
    webDir?: string;
    /** Host/Origin guard (see hostcheck.ts). Default: strict on the configured port. `false` only in tests. */
    hostCheck?: HostCheckOptions | false;
    /** Read-only public demo (DEMO_MODE). Default: from the environment. */
    demo?: boolean;
    /** Demo banner source link (DEMO_REPO_URL). Default: from the environment. */
    repoUrl?: string;
    /** Per-client rate limits and the heavy-render concurrency gate. Default: DEMO_RATE_LIMITS in demo mode, off otherwise. */
    rateLimit?: RateLimitOptions | false;
    /** Express "trust proxy" hop count (TRUST_PROXY). Default: off. */
    trustProxy?: number | false;
    /** Health answers 503 {ok:false, seeding:true} until this returns true (the demo seeds its data at boot). */
    ready?: () => boolean;
  } = {},
) {
  const demo = deps.demo ?? loadConfig().demo;
  const store = new Store(deps.dataDir ?? loadConfig().dataDir);
  const uploadBytes = deps.limits?.uploadBytes ?? MAX_UPLOAD_BYTES;
  const jsonBytes = deps.limits?.jsonBytes ?? MAX_JSON_BYTES;
  const ctx: AppContext = {
    store,
    // Demo: never a real model, whatever is injected, configured or in the environment (no settings or key is read).
    // Otherwise settings are re-read on every call so changes apply without a restart; an injected provider wins (tests).
    // With no key the Gemini adapter throws AiError NO_KEY before any network call.
    getProvider: demo
      ? async () => new DemoDisabledProvider()
      : async () => deps.provider ?? createProvider(await loadSettings(store), deps.providerDeps),
    projects: projectService,
    // In demo mode no request body is ever read: the write guard refuses every non-GET request before any parser runs.
    limits: { uploadBytes, jsonBytes },
    fontFetcher: deps.fontFetcher, // undefined: downloadFont uses global fetch
  };
  const limitOpts = deps.rateLimit ?? (demo ? DEMO_RATE_LIMITS : false);
  const limiters = limitOpts ? createRateLimits(limitOpts) : null;
  ctx.heavy = limiters?.heavy ?? heavyPassThrough();
  const ready = deps.ready ?? (() => true);
  const health = (_req: express.Request, res: express.Response) => {
    if (!ready()) res.status(503).json({ ok: false, seeding: true });
    else res.json({ ok: true });
  };

  const app = express();
  app.disable("x-powered-by");
  if (deps.trustProxy) app.set("trust proxy", deps.trustProxy);
  app.use(securityHeaders());
  if (limiters) app.use(limiters.general);
  // Hosting platforms probe the health check on an internal address; it reveals nothing, so the demo answers any Host.
  if (demo) app.get("/api/health", health);
  if (deps.hostCheck !== false) app.use(hostGuard(deps.hostCheck ?? { port: loadConfig().port }));
  // While the demo seeds its data, every API request waits for it (503, like health) instead of seeing a half-filled store.
  app.use("/api", (_req, res, next) => {
    if (ready()) return next();
    res.setHeader("Retry-After", "2");
    res.status(503).json({ ok: false, seeding: true });
  });
  if (demo) app.use(demoReadOnly());
  app.use(express.json({ limit: ctx.limits.jsonBytes }));
  app.locals.ctx = ctx;
  if (!demo) app.get("/api/health", health);
  const repoUrl = deps.repoUrl ?? loadConfig().repoUrl;
  app.get("/api/config", (_req, res) => {
    res.json(demo ? { demo: true, repoUrl } : { demo: false });
  });
  app.use("/api/projects", projectsRouter(ctx));
  app.use("/api/projects/:id/review", reviewRouter(ctx));
  app.use("/api/projects/:id/colors", colorsRouter(ctx));
  app.use("/api/projects/:id/type", typeRouter(ctx));
  app.use("/api/projects/:id", projectBriefRouter(ctx));
  app.use("/api/projects/:id", advancedRouter(ctx));
  app.use("/api", exportRouter(ctx));
  app.use("/api", mockupsRouter(ctx));
  app.use("/api", identityRouter(ctx));
  app.use("/api/forms", formsRouter(ctx));
  app.use("/api/compares", compareRouter(ctx));
  app.use("/api/settings", settingsRouter(ctx, { demo }));
  if (deps.webDir) {
    // Production: serve the built web app. Unknown /api paths keep their JSON 404; other GETs fall back to the SPA.
    const webDir = path.resolve(deps.webDir);
    const indexFile = path.join(webDir, "index.html");
    // The CSP allows exactly the inline scripts of the built page (the pre-paint theme script), hashed at startup.
    const csp = spaContentSecurityPolicy(inlineScriptHashes(fs.readFileSync(indexFile, "utf8")));
    // Vite names everything under assets/ by content hash, so those files never change: cache them for a year. The HTML
    // (which points at the current hashes) is revalidated on every load, so a new build is picked up at once.
    const assetsDir = path.join(webDir, "assets") + path.sep;
    // JS and CSS go out compressed (brotli or gzip, done once per file); everything else as is.
    app.use("/assets", compressedAssets(assetsDir));
    app.use(
      express.static(webDir, {
        index: "index.html",
        dotfiles: "ignore",
        setHeaders: (res, file) => {
          if (file.endsWith(".html")) {
            res.setHeader("Content-Security-Policy", csp);
            res.setHeader("Cache-Control", "no-cache");
          } else if (file.startsWith(assetsDir)) {
            res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
          }
        },
      }),
    );
    app.get(/^\/(?!api(\/|$)).*/, (_req, res) => {
      res.setHeader("Content-Security-Policy", csp);
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(indexFile);
    });
  }
  app.use(errorHandler);
  return app;
}
