import type { z } from "zod";
import { imageForModel } from "../image/raster.js";
import type { AppContext } from "../context.js";
import { attribution, cacheKey, readReview, writeReview, type ReviewKind } from "./cache.js";
import { answeredByOf, shownModel } from "../ai/provider.js";
import { PROMPT_VERSION, REVIEW_SYSTEM, reviewPrompt } from "./prompts.js";
import { reviewReplySchema, type ReviewResult } from "./schema.js";

export { PROMPT_VERSION };
import { combinedBrief } from "../forms.js";

/** MAX_BRIEF_CHARS caps the free-text brief field; MAX_COMBINED_BRIEF_CHARS (forms.ts) caps text + forms. */
export { MAX_BRIEF_CHARS, MAX_COMBINED_BRIEF_CHARS } from "../forms.js";

const inflight = new Map<string, Promise<unknown>>();
export type { ReviewResult };

/** Explicit brief if given, else the project's saved combined brief (free text + filled forms), '' if none. Always fenced as data by the prompt builders. */
export async function resolveBrief(ctx: AppContext, projectId: string, explicit?: string): Promise<string> {
  return explicit ?? (await combinedBrief(ctx, projectId));
}

export type ReviewConfig<T> = {
  kind: ReviewKind;
  promptVersion: string;
  system: string;
  prompt: (brief: string) => string;
  schema: z.ZodType<T>;
};

export type ReviewOutcome<T> = { result: T; cached: boolean; provider?: string; model?: string };

/**
 * Shared engine for basic and advanced reviews: cache (zod-validated on read), in-flight dedupe, SVG rasterization.
 * With a fallback chain, a stored review counts as a hit when its key matches ANY configured provider (primary first);
 * a fresh answer is stored under the key of the provider that actually answered, with its name and model.
 */
export async function runCachedReview<T>(
  ctx: AppContext,
  projectId: string,
  opts: { brief?: string; force?: boolean },
  cfg: ReviewConfig<T>,
): Promise<ReviewOutcome<T>> {
  const { meta, bytes } = await ctx.projects.latestVersion(ctx, projectId);
  const brief = await resolveBrief(ctx, projectId, opts.brief);
  const provider = await ctx.getProvider();
  const chain = provider.chain?.length ? provider.chain : [{ name: provider.name, model: provider.model }];
  const keys = chain.map((c) => cacheKey(bytes, cfg.promptVersion, c.name, c.model, brief));

  if (!opts.force) {
    const hit = await readReview<unknown>(ctx, projectId, cfg.kind);
    if (hit && keys.includes(hit.key)) {
      const ok = cfg.schema.safeParse(hit.result);
      if (ok.success) return { result: ok.data, cached: true, ...attribution(hit) };
    }
  }

  // Simultaneous identical requests share one provider call; the entry is always cleaned up.
  const flightKey = `${cfg.kind}|${projectId}|${keys.join("||")}`;
  const running = inflight.get(flightKey) as Promise<ReviewOutcome<T>> | undefined;
  if (running) return { ...(await running), cached: false };
  const p = (async (): Promise<ReviewOutcome<T>> => {
    // Models get a normalized, downscaled PNG (SVG rasterized, EXIF applied); the cache key still uses the original bytes.
    const image = await imageForModel(bytes, meta.mime);
    const result = await provider.generateJson({ system: cfg.system, prompt: cfg.prompt(brief), images: [image], schema: cfg.schema });
    const by = answeredByOf(provider);
    const key = cacheKey(bytes, cfg.promptVersion, by.name, by.model, brief);
    const who = { provider: by.name, model: shownModel(by) };
    await writeReview(ctx, projectId, { key, result, createdAt: new Date().toISOString(), ...who }, cfg.kind);
    return { result, cached: false, ...who };
  })();
  inflight.set(flightKey, p);
  try {
    return await p;
  } finally {
    inflight.delete(flightKey);
  }
}

export function reviewLogo(
  ctx: AppContext,
  projectId: string,
  opts: { brief?: string; force?: boolean },
): Promise<ReviewOutcome<ReviewResult>> {
  return runCachedReview(ctx, projectId, opts, {
    kind: "review",
    promptVersion: PROMPT_VERSION,
    system: REVIEW_SYSTEM,
    prompt: reviewPrompt,
    schema: reviewReplySchema,
  });
}
