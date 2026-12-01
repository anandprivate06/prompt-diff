import { parse as parseYaml } from "yaml";
import type { Assertion, JsonSchema, TestCase } from "./types.js";

export class CaseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CaseError";
  }
}

const ASSERTION_TYPES = new Set([
  "contains",
  "not-contains",
  "regex",
  "json-schema",
  "max-length",
  "equals",
  "llm-judge",
]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Parse one assertion. Accepts both the short form (`- contains: refund`) and
 * the long form (`- type: contains\n  value: refund`).
 */
export function parseAssertion(raw: unknown, where: string): Assertion {
  if (!isRecord(raw)) throw new CaseError(`${where}: assertion must be a mapping`);
  let type: string;
  let body: Record<string, unknown>;
  if (typeof raw.type === "string") {
    type = raw.type;
    body = raw;
  } else {
    const keys = Object.keys(raw).filter((k) => ASSERTION_TYPES.has(k));
    if (keys.length !== 1) {
      throw new CaseError(`${where}: assertion must have exactly one of ${[...ASSERTION_TYPES].join(", ")}`);
    }
    type = keys[0] as string;
    const v = raw[type];
    body = { ...raw, value: v };
    if (type === "llm-judge") {
      body = isRecord(v) ? { ...raw, ...v } : { ...raw, rubric: v };
    }
  }
  const opt = <T>(k: string, check: (x: unknown) => boolean, desc: string): T | undefined => {
    const x = body[k];
    if (x === undefined) return undefined;
    if (!check(x)) throw new CaseError(`${where}: ${type}.${k} must be ${desc}`);
    return x as T;
  };
  const isStr = (x: unknown) => typeof x === "string";
  const isBool = (x: unknown) => typeof x === "boolean";
  const isNum = (x: unknown) => typeof x === "number" && Number.isFinite(x);
  const reqStr = (k: string): string => {
    const x = body[k];
    if (typeof x !== "string") throw new CaseError(`${where}: ${type} requires a string ${k}`);
    return x;
  };

  switch (type) {
    case "contains":
    case "not-contains":
      return { type, value: reqStr("value"), ignoreCase: opt<boolean>("ignoreCase", isBool, "a boolean") };
    case "regex": {
      const value = reqStr("value");
      const flags = opt<string>("flags", isStr, "a string");
      try {
        new RegExp(value, flags);
      } catch (err) {
        throw new CaseError(`${where}: invalid regex: ${(err as Error).message}`);
      }
      return { type, value, flags };
    }
    case "equals":
      return { type, value: reqStr("value"), trim: opt<boolean>("trim", isBool, "a boolean") };
    case "max-length": {
      const value = body.value;
      if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
        throw new CaseError(`${where}: max-length requires a non-negative integer`);
      }
      return { type, value };
    }
    case "json-schema": {
      if (!isRecord(body.value)) throw new CaseError(`${where}: json-schema requires a schema mapping`);
      return { type, value: body.value as JsonSchema };
    }
    case "llm-judge": {
      const threshold = opt<number>("threshold", isNum, "a number");
      if (threshold !== undefined && (threshold < 0 || threshold > 1)) {
        throw new CaseError(`${where}: llm-judge.threshold must be between 0 and 1`);
      }
      return {
        type,
        rubric: reqStr("rubric"),
        model: opt<string>("model", isStr, "a string"),
        provider: opt<string>("provider", isStr, "a string"),
        threshold,
      };
    }
    default:
      throw new CaseError(`${where}: unknown assertion type "${type}"`);
  }
}

/**
 * Parse a cases file:
 *
 * ```yaml
 * prompt: summarize          # prompt name (file name without extension)
 * defaults:                  # optional; merged into every case
 *   vars: { tone: neutral }
 *   assert: [{ max-length: 500 }]
 * cases:
 *   - name: refund
 *     vars: { email: "..." }
 *     assert:
 *       - contains: refund
 * ```
 */
export function parseCasesFile(file: string, source: string): TestCase[] {
  let doc: unknown;
  try {
    doc = parseYaml(source);
  } catch (err) {
    throw new CaseError(`${file}: invalid YAML: ${(err as Error).message}`);
  }
  if (!isRecord(doc)) throw new CaseError(`${file}: top level must be a mapping`);
  const prompt = doc.prompt;
  if (typeof prompt !== "string" || !prompt) throw new CaseError(`${file}: "prompt" must be a prompt name`);
  const defaults = doc.defaults === undefined ? {} : doc.defaults;
  if (!isRecord(defaults)) throw new CaseError(`${file}: "defaults" must be a mapping`);
  const defaultVars = parseVars(defaults.vars, `${file} defaults`);
  const defaultAsserts = parseAssertList(defaults.assert, `${file} defaults`);
  if (!Array.isArray(doc.cases) || doc.cases.length === 0) {
    throw new CaseError(`${file}: "cases" must be a non-empty list`);
  }
  const seen = new Set<string>();
  return doc.cases.map((c: unknown, i: number) => {
    const where = `${file} cases[${i}]`;
    if (!isRecord(c)) throw new CaseError(`${where}: case must be a mapping`);
    const name = c.name ?? `case-${i + 1}`;
    if (typeof name !== "string") throw new CaseError(`${where}: name must be a string`);
    if (seen.has(name)) throw new CaseError(`${where}: duplicate case name "${name}"`);
    seen.add(name);
    const vars = { ...defaultVars, ...parseVars(c.vars ?? c.inputs, where) };
    const assert = [...defaultAsserts, ...parseAssertList(c.assert, where)];
    return { name, prompt, vars, assert, file };
  });
}

function parseVars(raw: unknown, where: string): Record<string, string> {
  if (raw === undefined || raw === null) return {};
  if (!isRecord(raw)) throw new CaseError(`${where}: vars must be a mapping`);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v === null || v === undefined) out[k] = "";
    else if (typeof v === "string") out[k] = v;
    else if (typeof v === "number" || typeof v === "boolean") out[k] = String(v);
    else out[k] = JSON.stringify(v);
  }
  return out;
}

function parseAssertList(raw: unknown, where: string): Assertion[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new CaseError(`${where}: assert must be a list`);
  return raw.map((a, j) => parseAssertion(a, `${where} assert[${j}]`));
}
