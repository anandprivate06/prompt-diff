import { createHash } from "node:crypto";
import { parse as parseYaml } from "yaml";
import type { ChatMessage, Params, PromptTemplate, RenderedPrompt } from "./types.js";

export class PromptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PromptError";
  }
}

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/** Split a Markdown file into YAML front matter and body. */
export function splitFrontMatter(source: string): { data: Record<string, unknown>; body: string } {
  const text = source.replace(/^\uFEFF/, "");
  const m = FRONT_MATTER.exec(text);
  if (!m) return { data: {}, body: text };
  const parsed: unknown = parseYaml(m[1] ?? "");
  if (parsed !== null && parsed !== undefined && (typeof parsed !== "object" || Array.isArray(parsed))) {
    throw new PromptError("front matter must be a YAML mapping");
  }
  return { data: (parsed as Record<string, unknown> | null) ?? {}, body: text.slice(m[0].length) };
}

function promptNameFromPath(path: string): string {
  const file = path.split("/").pop() ?? path;
  return file.replace(/\.(md|markdown|txt)$/i, "");
}

/**
 * Parse a prompt file. Front matter keys:
 * - `model` (string, required unless `defaultModel` is given)
 * - `provider` (string, optional)
 * - `params` (mapping, optional) e.g. temperature, max_tokens
 * - `variables` (list of names, or mapping name -> default)
 * - `system` (string, optional system prompt template)
 */
export function parsePrompt(path: string, source: string, defaultModel?: string): PromptTemplate {
  let split: ReturnType<typeof splitFrontMatter>;
  try {
    split = splitFrontMatter(source);
  } catch (err) {
    throw new PromptError(`${path}: invalid front matter: ${(err as Error).message}`);
  }
  const { data, body } = split;
  const model = data.model ?? defaultModel;
  if (typeof model !== "string" || model.length === 0) {
    throw new PromptError(`${path}: front matter must set "model" (or set defaultModel in config)`);
  }
  if (data.provider !== undefined && typeof data.provider !== "string") {
    throw new PromptError(`${path}: "provider" must be a string`);
  }
  const params = data.params ?? {};
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    throw new PromptError(`${path}: "params" must be a mapping`);
  }
  if (data.system !== undefined && typeof data.system !== "string") {
    throw new PromptError(`${path}: "system" must be a string`);
  }
  return {
    name: promptNameFromPath(path),
    path,
    model,
    provider: data.provider as string | undefined,
    params: params as Params,
    variables: normaliseVariables(path, data.variables),
    system: data.system as string | undefined,
    body: body.replace(/^\s*\n/, ""),
    hash: sha256(source),
  };
}

function normaliseVariables(path: string, raw: unknown): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  if (raw === undefined || raw === null) return out;
  if (Array.isArray(raw)) {
    for (const v of raw) {
      if (typeof v !== "string") throw new PromptError(`${path}: variables list must contain strings`);
      out[v] = null;
    }
    return out;
  }
  if (typeof raw === "object") {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (v === null || v === undefined) out[k] = null;
      else if (typeof v === "object" && !Array.isArray(v) && "default" in (v as object)) {
        const d = (v as { default: unknown }).default;
        out[k] = d === null || d === undefined ? null : String(d);
      } else out[k] = String(v);
    }
    return out;
  }
  throw new PromptError(`${path}: "variables" must be a list or a mapping`);
}

const PLACEHOLDER = /\{\{\s*([A-Za-z_][\w.-]*)\s*\}\}/g;

/** Substitute `{{name}}` placeholders. Unknown placeholders throw so typos are caught. */
export function renderTemplate(template: string, vars: Record<string, string>, where: string): string {
  return template.replace(PLACEHOLDER, (_m, key: string) => {
    if (!Object.prototype.hasOwnProperty.call(vars, key)) {
      throw new PromptError(`${where}: missing value for variable "${key}"`);
    }
    return vars[key] ?? "";
  });
}

export function renderPrompt(
  prompt: PromptTemplate,
  inputs: Record<string, string>,
  providerName: string,
): RenderedPrompt {
  const vars: Record<string, string> = {};
  for (const [k, def] of Object.entries(prompt.variables)) {
    if (def !== null) vars[k] = def;
  }
  Object.assign(vars, inputs);
  for (const [k, def] of Object.entries(prompt.variables)) {
    if (def === null && !(k in vars)) {
      throw new PromptError(`${prompt.path}: required variable "${k}" was not provided`);
    }
  }
  const messages: ChatMessage[] = [];
  if (prompt.system) messages.push({ role: "system", content: renderTemplate(prompt.system, vars, prompt.path) });
  messages.push({ role: "user", content: renderTemplate(prompt.body, vars, prompt.path).trimEnd() });
  return {
    promptName: prompt.name,
    promptHash: prompt.hash,
    model: prompt.model,
    provider: prompt.provider ?? providerName,
    params: prompt.params,
    messages,
  };
}
