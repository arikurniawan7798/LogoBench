import express from "express";
import fs from "node:fs";
import path from "node:path";
import { Store } from "./storage.js";
import { loadConfig } from "./config.js";
import { createProvider, type Provider } from "./ai/provider.js";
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
import { inlineScriptHashes, securityHeaders, spaContentSecurityPolicy } from "./security.js";

export function createApp(
  deps: {
    dataDir?: string;
    provider?: Provider;
    limits?: { uploadBytes?: number; jsonBytes?: number };
    fontFetcher?: FontFetcher;
    webDir?: string;
    /** Host/Origin guard (see hostcheck.ts). Default: strict on the configured port. `false` only in tests. */
    hostCheck?: HostCheckOptions | false;
  } = {},
) {
  const store = new Store(deps.dataDir ?? loadConfig().dataDir);
  const ctx: AppContext = {
    store,
    // Settings are re-read on every call so changes apply without a restart; an injected provider wins (tests).
    // With no key the Gemini adapter throws AiError NO_KEY before any network call.
    getProvider: async () => deps.provider ?? createProvider(await loadSettings(store)),
    projects: projectService,
    limits: { uploadBytes: deps.limits?.uploadBytes ?? MAX_UPLOAD_BYTES, jsonBytes: deps.limits?.jsonBytes ?? MAX_JSON_BYTES },
    fontFetcher: deps.fontFetcher, // undefined: downloadFont uses global fetch
  };
  const app = express();
  app.disable("x-powered-by");
  app.use(securityHeaders());
  if (deps.hostCheck !== false) app.use(hostGuard(deps.hostCheck ?? { port: loadConfig().port }));
  app.use(express.json({ limit: ctx.limits.jsonBytes }));
  app.locals.ctx = ctx;
  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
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
  app.use("/api/settings", settingsRouter(ctx));
  if (deps.webDir) {
    // Production: serve the built web app. Unknown /api paths keep their JSON 404; other GETs fall back to the SPA.
    const webDir = path.resolve(deps.webDir);
    const indexFile = path.join(webDir, "index.html");
    // The CSP allows exactly the inline scripts of the built page (the pre-paint theme script), hashed at startup.
    const csp = spaContentSecurityPolicy(inlineScriptHashes(fs.readFileSync(indexFile, "utf8")));
    app.use(
      express.static(webDir, {
        index: "index.html",
        dotfiles: "ignore",
        setHeaders: (res, file) => {
          if (file.endsWith(".html")) res.setHeader("Content-Security-Policy", csp);
        },
      }),
    );
    app.get(/^\/(?!api(\/|$)).*/, (_req, res) => {
      res.setHeader("Content-Security-Policy", csp);
      res.sendFile(indexFile);
    });
  }
  app.use(errorHandler);
  return app;
}
