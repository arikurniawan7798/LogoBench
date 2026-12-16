import { AiError, type AnsweredBy, type GenerateRequest, type Provider } from "./provider.js";

/**
 * Codes that move a request to the backup provider: transient trouble (RATE_LIMIT and NETWORK, after the member's own
 * backoff is exhausted or the fail-fast rule fired) and QUOTA_EXHAUSTED (immediately: the daily allowance will not come
 * back within the request). Configuration problems (NO_KEY, BAD_KEY, BAD_MODEL, including "needs a paid plan") and
 * BAD_OUTPUT are reported as they are: silently answering from another provider would hide them.
 */
const SWITCH_ON = new Set(["RATE_LIMIT", "NETWORK", "QUOTA_EXHAUSTED"]);

export const shouldFallBack = (e: unknown): boolean => e instanceof AiError && SWITCH_ON.has(e.code);

/** An ordered chain [primary, backup]: the backup only answers when the primary fails with a switchable error. */
export class FallbackProvider implements Provider {
  readonly name: string;
  readonly model: string;
  readonly chain: readonly { name: string; model: string }[];
  private answered?: AnsweredBy;

  constructor(private members: readonly Provider[]) {
    if (members.length === 0) throw new Error("FallbackProvider needs at least one provider");
    this.name = members[0]!.name;
    this.model = members[0]!.model;
    this.chain = members.map((m) => ({ name: m.name, model: m.model }));
  }

  answeredBy(): AnsweredBy | undefined {
    return this.answered;
  }

  async generateJson<T>(req: GenerateRequest<T>): Promise<T> {
    this.answered = undefined;
    const [primary, ...rest] = this.members;
    let first: unknown;
    try {
      return this.done(primary!, await primary!.generateJson(req));
    } catch (e) {
      if (!shouldFallBack(e) || rest.length === 0) throw e;
      first = e;
    }
    const backup = rest[0]!;
    try {
      return this.done(backup, await backup.generateJson(req));
    } catch (e2) {
      throw annotate(first as AiError, backup, e2);
    }
  }

  private done<T>(p: Provider, out: T): T {
    this.answered = p.answeredBy?.() ?? { name: p.name, model: p.model };
    return out;
  }
}

/** The primary's error, with what the backup answered appended (only our own text or adapters' scrubbed messages). */
function annotate(primary: AiError, backup: Provider, e2: unknown): AiError {
  const why = e2 instanceof AiError ? e2.message : "an unexpected error";
  return new AiError(primary.code, `${primary.message} The backup provider (${backup.name}) also failed: ${why}`, {
    retryAfterSec: primary.retryAfterSec,
    resetsAt: primary.resetsAt,
  });
}
