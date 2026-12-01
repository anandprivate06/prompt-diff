import { describe, expect, it } from "vitest";
import { evaluateAll, evaluateAssertion, judgeMessages, parseJudgeVerdict } from "../src/assertions.js";
import { extractJson, validateJsonSchema } from "../src/jsonschema.js";

describe("deterministic assertions", () => {
  it("contains / not-contains, with ignoreCase", async () => {
    expect((await evaluateAssertion({ type: "contains", value: "Refund" }, "refund issued")).pass).toBe(false);
    expect((await evaluateAssertion({ type: "contains", value: "Refund", ignoreCase: true }, "refund issued")).pass).toBe(true);
    const nc = await evaluateAssertion({ type: "not-contains", value: "sorry" }, "so sorry");
    expect(nc).toMatchObject({ pass: false, message: "forbidden substring found" });
  });

  it("regex", async () => {
    expect((await evaluateAssertion({ type: "regex", value: "^Summary:", flags: "m" }, "x\nSummary: y")).pass).toBe(true);
    expect((await evaluateAssertion({ type: "regex", value: "^\\d+$" }, "12a")).pass).toBe(false);
  });

  it("equals trims by default", async () => {
    expect((await evaluateAssertion({ type: "equals", value: "yes" }, " yes\n")).pass).toBe(true);
    expect((await evaluateAssertion({ type: "equals", value: "yes", trim: false }, " yes\n")).pass).toBe(false);
  });

  it("max-length counts code points", async () => {
    expect((await evaluateAssertion({ type: "max-length", value: 2 }, "😀😀")).pass).toBe(true);
    expect((await evaluateAssertion({ type: "max-length", value: 2 }, "abc")).message).toBe("length 3 > 2");
  });

  it("json-schema, including fenced JSON", async () => {
    const schema = { type: "object", required: ["ok"], properties: { ok: { type: "boolean" } }, additionalProperties: false };
    expect((await evaluateAssertion({ type: "json-schema", value: schema }, '```json\n{"ok": true}\n```')).pass).toBe(true);
    const bad = await evaluateAssertion({ type: "json-schema", value: schema }, '{"ok": 1, "x": 2}');
    expect(bad.pass).toBe(false);
    expect(bad.message).toMatch(/expected boolean/);
    expect((await evaluateAssertion({ type: "json-schema", value: schema }, "nope")).message).toMatch(/not valid JSON/);
  });

  it("llm-judge without a judge fails clearly", async () => {
    const r = await evaluateAssertion({ type: "llm-judge", rubric: "r" }, "x");
    expect(r).toMatchObject({ pass: false, message: expect.stringMatching(/no judge/) });
  });

  it("llm-judge delegates and reports judge errors as failures", async () => {
    const results = await evaluateAll([{ type: "llm-judge", rubric: "r" }], "x", async () => {
      throw new Error("boom");
    });
    expect(results[0]).toMatchObject({ pass: false, message: "judge error: boom" });
  });
});

describe("judge helpers", () => {
  it("builds messages that include rubric and output", () => {
    const m = judgeMessages("be kind", "hello");
    expect(m[0]?.role).toBe("system");
    expect(m[1]?.content).toContain("be kind");
    expect(m[1]?.content).toContain("hello");
  });

  it("parses verdicts with fences or surrounding prose", () => {
    expect(parseJudgeVerdict('{"pass": true, "score": 0.9, "reason": "ok"}')).toEqual({ pass: true, score: 0.9, reason: "ok" });
    expect(parseJudgeVerdict('Sure! {"pass": false} hope that helps')).toEqual({ pass: false, score: undefined, reason: undefined });
    expect(() => parseJudgeVerdict("no json")).toThrow();
    expect(() => parseJudgeVerdict('{"score": 1}')).toThrow(/pass/);
  });
});

describe("json schema subset", () => {
  it("supports common keywords", () => {
    const s = {
      type: "object",
      required: ["tags", "n"],
      properties: {
        tags: { type: "array", items: { type: "string", enum: ["a", "b"] }, minItems: 1, maxItems: 2 },
        n: { type: "integer", minimum: 1, maximum: 5 },
        name: { type: "string", minLength: 2, maxLength: 4, pattern: "^[a-z]+$" },
        kind: { oneOf: [{ const: "x" }, { const: "y" }] },
        any: { anyOf: [{ type: "string" }, { type: "null" }] },
      },
    };
    expect(validateJsonSchema({ tags: ["a"], n: 2, name: "ab", kind: "x", any: null }, s)).toEqual([]);
    const errs = validateJsonSchema({ tags: ["c", "a", "b"], n: 9, name: "A", kind: "z", any: 1 }, s);
    expect(errs.join("\n")).toMatch(/not in enum/);
    expect(errs.join("\n")).toMatch(/more than 2/);
    expect(errs.join("\n")).toMatch(/greater than 5/);
    expect(errs.join("\n")).toMatch(/pattern/);
    expect(errs.join("\n")).toMatch(/oneOf/);
    expect(errs.join("\n")).toMatch(/anyOf/);
    expect(validateJsonSchema({ n: 1.5, tags: [] }, s).join("\n")).toMatch(/expected integer/);
    expect(validateJsonSchema({}, s)).toHaveLength(2);
  });

  it("extractJson handles raw and fenced JSON", () => {
    expect(extractJson("[1,2]")).toEqual({ ok: true, value: [1, 2] });
    expect(extractJson("```\n{}\n```")).toEqual({ ok: true, value: {} });
    expect(extractJson("{").ok).toBe(false);
  });
});
