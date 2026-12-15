import type { Store } from "./storage.js";
import type { Provider } from "./ai/provider.js";
import type { ProjectService } from "./projects.js";
import type { Limits } from "./limits.js";
import type { RequestHandler } from "express";
import type { FontFetcher } from "./identity/fonts.js";

/**
 * fontFetcher: injectable fetch used to download Google Fonts for the identity bundle (tests pass a fake; default is global fetch).
 * heavy: route-level middleware every CPU-heavy route must carry (rate budget + concurrency gate in demo mode, a
 * pass-through otherwise); see ratelimit.ts. Optional so scripts that build a context (the demo seed) need not set it.
 */
export type AppContext = {
  store: Store;
  getProvider: () => Promise<Provider>;
  projects: ProjectService;
  limits: Limits;
  fontFetcher?: FontFetcher;
  heavy?: RequestHandler;
};
