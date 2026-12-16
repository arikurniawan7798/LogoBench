import { AiError } from "./provider.js";

/**
 * Free-only guard for OpenRouter. Besides the ":free" id rule (baseurl.ts), the first request for a model in this
 * process looks it up in OpenRouter's public model catalogue (no key is ever sent there) and refuses it unless every
 * listed price is zero and it accepts image input. A failed lookup refuses too (fail closed) and is not cached.
 */
export const OPENROUTER_CATALOG_URL = "https://openrouter.ai/api/v1/models";

export const OR_NOT_FOUND = "Model not found in OpenRouter's catalogue.";
export const OR_NOT_FREE = "This model is not free on OpenRouter. LogoBench only uses free models: pick another model in Settings.";
export const OR_NO_IMAGE = "This model does not accept images. Pick a model with image input.";
export const OR_CATALOG_FAILED =
  "Could not confirm this model is free (catalogue lookup failed). LogoBench will not use a model it cannot confirm as free.";
export const OR_PAID_MESSAGE = "This request would need paid credits. LogoBench only uses free models: pick another model.";
export const OR_RATE_LIMITED = "This free model is rate-limited right now. Try again shortly or pick another free model.";

/** A price string/number that is exactly zero ("0", "0.0", "0.000", 0). Anything else, including missing, is not. */
const isZero = (v: unknown): boolean => {
  if (typeof v === "number") return v === 0;
  if (typeof v !== "string" || !/^\s*[+-]?\d+(\.\d+)?\s*$/.test(v)) return false;
  return Number(v) === 0;
};

export type CatalogEntry = { id?: unknown; pricing?: unknown; architecture?: { input_modalities?: unknown } };

/** Why `entry` may not be used, or null when it is free (prompt and completion 0, every other listed price 0) with image input. */
export function catalogProblem(entry: CatalogEntry | undefined): string | null {
  if (!entry) return OR_NOT_FOUND;
  const p = entry.pricing;
  if (!p || typeof p !== "object" || Array.isArray(p)) return OR_NOT_FREE;
  const prices = p as Record<string, unknown>;
  if (!isZero(prices.prompt) || !isZero(prices.completion)) return OR_NOT_FREE;
  for (const [, v] of Object.entries(prices)) if (v !== undefined && v !== null && !isZero(v)) return OR_NOT_FREE;
  const mods = entry.architecture?.input_modalities;
  if (!Array.isArray(mods) || !mods.includes("image")) return OR_NO_IMAGE;
  return null;
}

/** The catalogue, fetched at most once per `ttlMs` (default 1 h); failed fetches are not cached. */
export class OpenRouterCatalog {
  private cached?: { at: number; byId: Map<string, CatalogEntry> };
  constructor(private ttlMs = 60 * 60 * 1000) {}

  clear(): void {
    this.cached = undefined;
  }

  async check(o: { model: string; fetch: typeof fetch; now: () => Date }): Promise<AiError | undefined> {
    const t = o.now().getTime();
    if (!this.cached || t - this.cached.at >= this.ttlMs) {
      const byId = await load(o.fetch);
      if (!byId) return new AiError("BAD_MODEL", OR_CATALOG_FAILED);
      this.cached = { at: t, byId };
    }
    const problem = catalogProblem(this.cached.byId.get(o.model));
    return problem ? new AiError("BAD_MODEL", problem) : undefined;
  }
}

/** Shared by every provider instance in this process (providers are rebuilt per request from settings). */
export const openRouterCatalog = new OpenRouterCatalog();

async function load(doFetch: typeof fetch): Promise<Map<string, CatalogEntry> | null> {
  try {
    // Public endpoint: deliberately no Authorization header, so the key never goes to the catalogue request.
    const res = await doFetch(OPENROUTER_CATALOG_URL, {
      method: "GET",
      headers: { accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return null;
    const data: any = await res.json();
    if (!data || !Array.isArray(data.data)) return null;
    const byId = new Map<string, CatalogEntry>();
    for (const m of data.data) if (m && typeof m === "object" && typeof m.id === "string") byId.set(m.id, m);
    return byId;
  } catch {
    return null;
  }
}
