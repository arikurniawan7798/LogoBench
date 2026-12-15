import type { Request, Response, NextFunction, RequestHandler } from "express";
import type { GenerateRequest, Provider } from "../ai/provider.js";

/** Shown by the API (403) and the web app whenever the read-only demo refuses something. */
export const DEMO_MESSAGE =
  "This is a read-only demo with sample data. Run LogoBench locally to use your own logos and API key.";

/**
 * The only non-GET requests the demo serves: the stateless Tools endpoints. They take an uploaded image, return
 * generated files and store nothing (server/src/routes/export.ts); uploads are capped at DEMO_UPLOAD_BYTES.
 * Compared against the exact request path: any other spelling (case, trailing slash, encoding) is refused.
 */
export const DEMO_ALLOWED_WRITES: readonly string[] = ["POST /api/tools/favicons", "POST /api/tools/background"];
export const DEMO_UPLOAD_BYTES = 2 * 1024 * 1024;
export const DEMO_JSON_BYTES = 16 * 1024;

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Thrown for anything the read-only demo refuses; the error handler answers 403 with code DEMO_MODE. */
export class DemoModeError extends Error {
  readonly code = "DEMO_MODE";
  constructor(message = DEMO_MESSAGE) {
    super(message);
    this.name = "DemoModeError";
  }
}

/** Allow-list write protection: reads everywhere, plus DEMO_ALLOWED_WRITES; everything else is 403 DEMO_MODE. */
export function demoReadOnly(): RequestHandler {
  const allowed = new Set(DEMO_ALLOWED_WRITES);
  return (req: Request, res: Response, next: NextFunction) => {
    if (READ_METHODS.has(req.method) || allowed.has(`${req.method} ${req.path}`)) return next();
    res.status(403).json({ error: { code: "DEMO_MODE", message: DEMO_MESSAGE } });
  };
}

/** The demo's provider: never contacts a model, whatever the environment or settings say (defense in depth). */
export class DemoDisabledProvider implements Provider {
  readonly name = "demo";
  readonly model = "none";
  async generateJson<T>(_req: GenerateRequest<T>): Promise<T> {
    throw new DemoModeError("AI actions are disabled in the read-only demo. Run LogoBench locally with your own API key.");
  }
}
