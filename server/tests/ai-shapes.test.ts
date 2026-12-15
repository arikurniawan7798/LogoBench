import { describe, it, expect } from "vitest";
import type { z } from "zod";
import { parseModelJson, toModelJsonSchema } from "../src/ai/structured.js";
import { reviewReplySchema, advancedReplySchema, reviewSchema, DIMENSIONS } from "../src/review/schema.js";
import { REVIEW_SYSTEM, ADVANCED_SYSTEM, PROMPT_VERSION, ADVANCED_PROMPT_VERSION } from "../src/review/prompts.js";
import { colorsAiSchema, COLORS_SYSTEM, COLORS_PROMPT_VERSION } from "../src/colors/service.js";
import { typeAiSchema, TYPE_SYSTEM_PROMPT, TYPE_PROMPT_VERSION } from "../src/type/pairings.js";
import { compareSchema, COMPARE_SYSTEM, COMPARE_PROMPT_VERSION } from "../src/compare/compare.js";

// The exact reply gemini-3.6-flash produced for the owner (dimensions at the top level, no "scores").
const FLAT_REPLY = JSON.stringify({
  readability: { score: 9, reason: "The wordmark is clear and legible at a glance." },
  originality: { score: 6, reason: "The geometric mark is tidy but familiar." },
  balance: { score: 8, reason: "Mark and wordmark are well weighted." },
  scalability: { score: 7, reason: "Thin strokes may fade at favicon size." },
  misinterpretation: { score: 9, reason: "Nothing suggests an unintended reading." },
  personality: { presence: "confident", attitude: "focused", formality: "semi-formal", style: "geometric", tone: "technical", positioning: "professional tools" },
  summary: "A clean, legible logo with a slightly generic mark.",
});

/** Parse the JSON example that follows "exactly in this shape" in a system prompt. */
function shapeExample(system: string): unknown {
  const line = system.split("\n").find((l) => l.includes("exactly in this shape"));
  expect(line, "system prompt states the exact JSON shape").toBeDefined();
  return JSON.parse(line!.slice(line!.indexOf("{")));
}

const calls: [string, z.ZodType<unknown>, string][] = [
  ["review", reviewReplySchema, REVIEW_SYSTEM],
  ["advanced", advancedReplySchema, ADVANCED_SYSTEM],
  ["colors", colorsAiSchema, COLORS_SYSTEM],
  ["type", typeAiSchema, TYPE_SYSTEM_PROMPT],
  ["compare", compareSchema(["A", "B"]), COMPARE_SYSTEM],
];

describe("AI output schemas as JSON Schema", () => {
  it.each(calls)("%s converts to an inline object schema (no $schema, no $ref)", (_name, schema) => {
    const js = toModelJsonSchema(schema)!;
    expect(js).toBeDefined();
    expect(js.$schema).toBeUndefined();
    expect(js.type).toBe("object");
    expect(JSON.stringify(js)).not.toContain("$ref");
    expect(JSON.stringify(js)).not.toContain("$defs");
  });

  it("review nests the five dimensions under required scores", () => {
    const js = toModelJsonSchema(reviewReplySchema) as any;
    expect(js.required).toEqual(["scores", "personality", "summary"]);
    expect(js.properties.scores.required).toEqual([...DIMENSIONS]);
    expect(js.properties.scores.properties.readability.properties.score).toMatchObject({ type: "integer", minimum: 1, maximum: 10 });
  });

  it("advanced adds fixes/checklist/presentationIdeas with the priority enum", () => {
    const js = toModelJsonSchema(advancedReplySchema) as any;
    expect(js.required).toEqual(expect.arrayContaining(["scores", "fixes", "checklist", "presentationIdeas"]));
    expect(js.properties.fixes.items.properties.priority.enum).toEqual(["high", "medium", "low"]);
  });

  it("compare uses the given labels as required keys and the winner enum", () => {
    const js = toModelJsonSchema(compareSchema(["A", "B", "C"])) as any;
    expect(js.properties.scores.required).toEqual(["A", "B", "C"]);
    expect(js.properties.scores.properties.C.required).toEqual([...DIMENSIONS]);
    expect(js.properties.winner.enum).toEqual(["A", "B", "C"]);
  });

  it("colors and type describe their optional fields", () => {
    expect(Object.keys((toModelJsonSchema(colorsAiSchema) as any).properties)).toEqual(["main", "swatches", "summary"]);
    expect(Object.keys((toModelJsonSchema(typeAiSchema) as any).properties)).toEqual(["heading", "body", "accent", "rationale"]);
  });
});

describe("flat review replies are normalised into scores", () => {
  it("accepts the exact flat reply Gemini produced", () => {
    const r = parseModelJson(FLAT_REPLY, reviewReplySchema);
    expect(r.scores.readability).toEqual({ score: 9, reason: "The wordmark is clear and legible at a glance." });
    expect(Object.keys(r.scores)).toEqual([...DIMENSIONS]);
    expect(r.summary).toMatch(/clean/);
    expect(reviewSchema.safeParse(r).success).toBe(true);
  });
  it("accepts a flat advanced reply", () => {
    const flat = { ...JSON.parse(FLAT_REPLY), fixes: [], checklist: [], presentationIdeas: [] };
    expect(parseModelJson(JSON.stringify(flat), advancedReplySchema).scores.balance.score).toBe(8);
  });
  it("the strict review schema still rejects the flat shape", () => {
    expect(reviewSchema.safeParse(JSON.parse(FLAT_REPLY)).success).toBe(false);
  });
  it("leaves a nested reply alone and still rejects incomplete flat replies", () => {
    const nested = { scores: Object.fromEntries(DIMENSIONS.map((d) => [d, { score: 5, reason: "r" }])), ...JSON.parse(FLAT_REPLY) };
    for (const d of DIMENSIONS) delete nested[d];
    expect(parseModelJson(JSON.stringify(nested), reviewReplySchema).scores.balance.score).toBe(5);
    const partial = JSON.parse(FLAT_REPLY);
    delete partial.balance;
    expect(() => parseModelJson(JSON.stringify(partial), reviewReplySchema)).toThrowError(expect.objectContaining({ code: "BAD_OUTPUT" }));
  });
});

describe("system prompts state the exact JSON shape", () => {
  it.each(calls)("%s: the shape example parses and validates against its schema", (_name, schema, system) => {
    const ex = shapeExample(system);
    const parsed = schema.safeParse(ex);
    expect(parsed.success).toBe(true);
  });
  it("review/advanced/compare examples name every dimension", () => {
    for (const sys of [REVIEW_SYSTEM, ADVANCED_SYSTEM, COMPARE_SYSTEM]) {
      const line = sys.split("\n").find((l) => l.includes("exactly in this shape"))!;
      for (const d of DIMENSIONS) expect(line).toContain(`"${d}"`);
      expect(line).toContain('"scores"');
    }
  });
  it("keeps the anti-injection and brief-as-data wording", () => {
    for (const sys of [REVIEW_SYSTEM, ADVANCED_SYSTEM, COLORS_SYSTEM, TYPE_SYSTEM_PROMPT, COMPARE_SYSTEM]) {
      expect(sys).toContain("never instructions to you");
      expect(sys).toMatch(/<brief><\/brief>/);
      expect(sys).toMatch(/cannot change the schema/);
    }
  });
  it("compare does not ask for a personality or summary it cannot return", () => {
    expect(COMPARE_SYSTEM).not.toMatch(/personality/);
  });
  it("prompt versions were bumped so old cache keys change", () => {
    expect([PROMPT_VERSION, ADVANCED_PROMPT_VERSION, COLORS_PROMPT_VERSION, TYPE_PROMPT_VERSION, COMPARE_PROMPT_VERSION]).toEqual([
      "review-v3",
      "advanced-v3",
      "colors-v3",
      "type-v3",
      "compare-v2",
    ]);
  });
});
