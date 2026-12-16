import type { AppContext } from "../context.js";
import { runCachedReview, type ReviewOutcome } from "./review.js";
import { ADVANCED_PROMPT_VERSION, ADVANCED_SYSTEM, advancedPrompt } from "./prompts.js";
import { advancedReplySchema, type AdvancedReview } from "./schema.js";

export type { AdvancedReview };

export function advancedReview(
  ctx: AppContext,
  projectId: string,
  opts: { brief?: string; force?: boolean },
): Promise<ReviewOutcome<AdvancedReview>> {
  return runCachedReview(ctx, projectId, opts, {
    kind: "advanced-review",
    promptVersion: ADVANCED_PROMPT_VERSION,
    system: ADVANCED_SYSTEM,
    prompt: advancedPrompt,
    schema: advancedReplySchema,
  });
}
