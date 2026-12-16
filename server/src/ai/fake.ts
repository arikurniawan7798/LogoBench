import { AiError, type GenerateRequest, type Provider } from "./provider.js";

/** Test helper: returns queued responses (validated through the request schema) and records calls. */
export class FakeProvider implements Provider {
  readonly name: string;
  readonly model: string;
  readonly calls: GenerateRequest<unknown>[] = [];
  private queue: unknown[];
  constructor(responses: unknown[] = [], id: { name?: string; model?: string } = {}) {
    this.queue = [...responses];
    this.name = id.name ?? "fake";
    this.model = id.model ?? "fake-model";
  }
  get callCount(): number {
    return this.calls.length;
  }
  enqueue(...responses: unknown[]): void {
    this.queue.push(...responses);
  }
  async generateJson<T>(req: GenerateRequest<T>): Promise<T> {
    this.calls.push(req as GenerateRequest<unknown>);
    if (this.queue.length === 0) throw new Error("FakeProvider: no queued response");
    const parsed = req.schema.safeParse(this.queue.shift());
    if (!parsed.success) throw new AiError("BAD_OUTPUT", `FakeProvider response failed validation: ${parsed.error.issues[0]?.message}`);
    return parsed.data;
  }
}
