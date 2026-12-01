import { describe, expect, it } from "vitest";
import { PromptError, parsePrompt, renderPrompt, renderTemplate, splitFrontMatter } from "../src/prompt.js";

const SRC = `---
model: m-1
params:
  temperature: 0.2
variables:
  name:
  tone: friendly
system: You are {{tone}}.
---

Hello {{ name }}, be {{tone}}.
`;

describe("front matter", () => {
  it("splits YAML front matter from the body", () => {
    const { data, body } = splitFrontMatter(SRC);
    expect(data.model).toBe("m-1");
    expect(body.trim()).toBe("Hello {{ name }}, be {{tone}}.");
  });

  it("treats files without front matter as body only", () => {
    expect(splitFrontMatter("just text")).toEqual({ data: {}, body: "just text" });
  });

  it("rejects non-mapping front matter", () => {
    expect(() => parsePrompt("p.md", "---\n- a\n---\nx")).toThrow(PromptError);
  });
});

describe("parsePrompt", () => {
  it("parses model, params, variables and system", () => {
    const p = parsePrompt("prompts/greet.md", SRC);
    expect(p.name).toBe("greet");
    expect(p.model).toBe("m-1");
    expect(p.params).toEqual({ temperature: 0.2 });
    expect(p.variables).toEqual({ name: null, tone: "friendly" });
    expect(p.system).toBe("You are {{tone}}.");
    expect(p.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("accepts a variables list", () => {
    const p = parsePrompt("a.md", "---\nmodel: x\nvariables: [a, b]\n---\n{{a}}{{b}}");
    expect(p.variables).toEqual({ a: null, b: null });
  });

  it("uses defaultModel when model is missing", () => {
    expect(parsePrompt("a.md", "hi", "fallback").model).toBe("fallback");
    expect(() => parsePrompt("a.md", "hi")).toThrow(/model/);
  });

  it("validates params type", () => {
    expect(() => parsePrompt("a.md", "---\nmodel: x\nparams: [1]\n---\nhi")).toThrow(/params/);
  });
});

describe("rendering", () => {
  it("renders system and user messages with defaults and inputs", () => {
    const p = parsePrompt("prompts/greet.md", SRC);
    const r = renderPrompt(p, { name: "Ada" }, "mock");
    expect(r.messages).toEqual([
      { role: "system", content: "You are friendly." },
      { role: "user", content: "Hello Ada, be friendly." },
    ]);
    expect(r.provider).toBe("mock");
    expect(renderPrompt(p, { name: "Ada", tone: "terse" }, "mock").messages[1]?.content).toBe("Hello Ada, be terse.");
  });

  it("errors on missing required variables", () => {
    const p = parsePrompt("prompts/greet.md", SRC);
    expect(() => renderPrompt(p, {}, "mock")).toThrow(/required variable "name"/);
  });

  it("errors on unknown placeholders (catches typos)", () => {
    expect(() => renderTemplate("{{nmae}}", { name: "x" }, "t")).toThrow(/nmae/);
  });

  it("does not re-expand placeholders inside values", () => {
    expect(renderTemplate("{{a}}", { a: "{{b}}" }, "t")).toBe("{{b}}");
  });

  it("prompt-level provider overrides the default", () => {
    const p = parsePrompt("a.md", "---\nmodel: x\nprovider: anthropic\n---\nhi");
    expect(renderPrompt(p, {}, "openai").provider).toBe("anthropic");
  });
});
