import { Router } from "express";
import type { AppContext } from "../context.js";
import { DEFAULT_GEMINI_MODEL, DEFAULT_OLLAMA_MODEL } from "../config.js";
import { loadSettings, saveSettings, publicSettings } from "../settings.js";

/** What the read-only demo reports: fixed defaults, no key. Neither settings.json nor the environment is read. */
const DEMO_SETTINGS = {
  provider: "gemini" as const,
  geminiModel: DEFAULT_GEMINI_MODEL,
  ollamaModel: DEFAULT_OLLAMA_MODEL,
  ollamaUrl: "http://127.0.0.1:11434",
  hasGeminiKey: false,
  demo: true,
};

export function settingsRouter(ctx: AppContext, opts: { demo?: boolean } = {}): Router {
  const r = Router();
  r.get("/", async (_req, res, next) => {
    if (opts.demo) {
      res.json(DEMO_SETTINGS);
      return;
    }
    try {
      res.json(publicSettings(await loadSettings(ctx.store)));
    } catch (e) {
      next(e);
    }
  });
  r.put("/", async (req, res, next) => {
    try {
      await saveSettings(ctx.store, req.body);
      res.json(publicSettings(await loadSettings(ctx.store)));
    } catch (e) {
      next(e);
    }
  });
  return r;
}
