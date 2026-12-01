import { extractJson, validateJsonSchema } from "./jsonschema.js";
import type { Assertion, AssertionResult, ChatMessage } from "./types.js";

export type JudgeFn = (
  assertion: Extract<Assertion, { type: "llm-judge" }>,
  output: string,
) => Promise<AssertionResult>;

function short(s: string, n = 40): string {
  const one = s.replace(/\s+/g, " ");
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
}

export function assertionLabel(a: Assertion): string {
  switch (a.type) {
    case "contains":
    case "not-contains":
      return `${a.type} "${short(a.value)}"${a.ignoreCase ? " (i)" : ""}`;
    case "regex":
      return `regex /${short(a.value)}/${a.flags ?? ""}`;
    case "equals":
      return `equals "${short(a.value)}"`;
    case "max-length":
      return `max-length ${a.value}`;
    case "json-schema":
      return "json-schema";
    case "llm-judge":
      return `llm-judge "${short(a.rubric)}"`;
  }
}

/** Evaluate a deterministic assertion. `llm-judge` is delegated to `judge`. */
export async function evaluateAssertion(a: Assertion, output: string, judge?: JudgeFn): Promise<AssertionResult> {
  const label = assertionLabel(a);
  const res = (pass: boolean, message?: string): AssertionResult => ({ type: a.type, label, pass, message });
  switch (a.type) {
    case "contains":
    case "not-contains": {
      const hay = a.ignoreCase ? output.toLowerCase() : output;
      const needle = a.ignoreCase ? a.value.toLowerCase() : a.value;
      const found = hay.includes(needle);
      if (a.type === "contains") return res(found, found ? undefined : "substring not found");
      return res(!found, found ? "forbidden substring found" : undefined);
    }
    case "regex": {
      const ok = new RegExp(a.value, a.flags).test(output);
      return res(ok, ok ? undefined : "pattern did not match");
    }
    case "equals": {
      const actual = a.trim === false ? output : output.trim();
      const expected = a.trim === false ? a.value : a.value.trim();
      return res(actual === expected, actual === expected ? undefined : "output differs from expected value");
    }
    case "max-length": {
      const len = [...output].length;
      return res(len <= a.value, len <= a.value ? undefined : `length ${len} > ${a.value}`);
    }
    case "json-schema": {
      const parsed = extractJson(output);
      if (!parsed.ok) return res(false, parsed.error);
      const errors = validateJsonSchema(parsed.value, a.value);
      return res(errors.length === 0, errors.length ? errors.slice(0, 5).join("; ") : undefined);
    }
    case "llm-judge": {
      if (!judge) return res(false, "llm-judge is not available (no judge configured)");
      try {
        return await judge(a, output);
      } catch (err) {
        return res(false, `judge error: ${(err as Error).message}`);
      }
    }
  }
}

export async function evaluateAll(asserts: Assertion[], output: string, judge?: JudgeFn): Promise<AssertionResult[]> {
  const out: AssertionResult[] = [];
  for (const a of asserts) out.push(await evaluateAssertion(a, output, judge));
  return out;
}

/** Build the messages sent to the judge model. Exported so users can see exactly what is sent. */
export function judgeMessages(rubric: string, output: string): ChatMessage[] {
  return [
    {
      role: "system",
      content:
        "You are a strict evaluator. Grade the OUTPUT against the RUBRIC. " +
        'Respond with JSON only: {"pass": true|false, "score": <number 0..1>, "reason": "<one sentence>"}.',
    },
    {
      role: "user",
      content: `RUBRIC:\n${rubric}\n\nOUTPUT:\n<<<\n${output}\n>>>`,
    },
  ];
}

/** Parse the judge model's verdict. Tolerates code fences and leading prose before the JSON object. */
export function parseJudgeVerdict(text: string): { pass: boolean; score?: number; reason?: string } {
  let parsed = extractJson(text);
  if (!parsed.ok) {
    const m = /\{[\s\S]*\}/.exec(text);
    if (m) parsed = extractJson(m[0]);
  }
  if (!parsed.ok || typeof parsed.value !== "object" || parsed.value === null) {
    throw new Error("judge did not return a JSON verdict");
  }
  const v = parsed.value as Record<string, unknown>;
  if (typeof v.pass !== "boolean") throw new Error('judge verdict is missing boolean "pass"');
  const score = typeof v.score === "number" ? v.score : undefined;
  const reason = typeof v.reason === "string" ? v.reason : undefined;
  return { pass: v.pass, score, reason };
}
