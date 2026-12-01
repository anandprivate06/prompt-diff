import { describe, expect, it } from "vitest";
import { CaseError, parseAssertion, parseCasesFile } from "../src/cases.js";

describe("parseAssertion", () => {
  it("accepts the short form", () => {
    expect(parseAssertion({ contains: "x" }, "w")).toEqual({ type: "contains", value: "x", ignoreCase: undefined });
    expect(parseAssertion({ "max-length": 10 }, "w")).toEqual({ type: "max-length", value: 10 });
    expect(parseAssertion({ "llm-judge": "be polite" }, "w")).toMatchObject({ type: "llm-judge", rubric: "be polite" });
    expect(parseAssertion({ "llm-judge": { rubric: "r", threshold: 0.7 } }, "w")).toMatchObject({
      type: "llm-judge",
      rubric: "r",
      threshold: 0.7,
    });
  });

  it("accepts the long form with options", () => {
    expect(parseAssertion({ type: "regex", value: "^a", flags: "i" }, "w")).toEqual({ type: "regex", value: "^a", flags: "i" });
    expect(parseAssertion({ contains: "X", ignoreCase: true }, "w")).toEqual({ type: "contains", value: "X", ignoreCase: true });
  });

  it("rejects bad assertions with a location", () => {
    expect(() => parseAssertion({ nope: 1 }, "f.yaml cases[0]")).toThrow(/f\.yaml cases\[0\]/);
    expect(() => parseAssertion({ contains: "a", regex: "b" }, "w")).toThrow(CaseError);
    expect(() => parseAssertion({ regex: "(" }, "w")).toThrow(/invalid regex/);
    expect(() => parseAssertion({ "max-length": -1 }, "w")).toThrow(/non-negative/);
    expect(() => parseAssertion({ "json-schema": "x" }, "w")).toThrow(/schema/);
    expect(() => parseAssertion({ "llm-judge": { rubric: "r", threshold: 2 } }, "w")).toThrow(/threshold/);
    expect(() => parseAssertion({ type: "contains", value: 3 }, "w")).toThrow(/string value/);
  });
});

describe("parseCasesFile", () => {
  it("merges defaults into every case", () => {
    const cases = parseCasesFile(
      "cases/a.yaml",
      `prompt: summarize
defaults:
  vars: { tone: neutral, n: 3 }
  assert: [{ max-length: 100 }]
cases:
  - name: one
    vars: { text: hello, tone: angry }
    assert: [{ contains: hello }]
  - inputs: { text: bye, obj: { a: 1 } }
`,
    );
    expect(cases).toHaveLength(2);
    expect(cases[0]).toMatchObject({ name: "one", prompt: "summarize", vars: { tone: "angry", n: "3", text: "hello" } });
    expect(cases[0]?.assert.map((a) => a.type)).toEqual(["max-length", "contains"]);
    expect(cases[1]?.name).toBe("case-2");
    expect(cases[1]?.vars.obj).toBe('{"a":1}');
  });

  it("rejects duplicate names, missing prompt and empty cases", () => {
    expect(() => parseCasesFile("f", "prompt: p\ncases:\n  - name: a\n  - name: a\n")).toThrow(/duplicate/);
    expect(() => parseCasesFile("f", "cases: [{}]")).toThrow(/prompt/);
    expect(() => parseCasesFile("f", "prompt: p\ncases: []")).toThrow(/non-empty/);
    expect(() => parseCasesFile("f", "prompt: [")).toThrow(/invalid YAML/);
  });
});
