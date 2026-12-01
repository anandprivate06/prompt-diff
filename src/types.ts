/** Shared types for prompt-diff. */

export type Params = Record<string, unknown>;

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/** A prompt file after parsing (not yet rendered). */
export interface PromptTemplate {
  /** Prompt id: file name without extension, e.g. `summarize` for `prompts/summarize.md`. */
  name: string;
  /** Repo-relative path, POSIX separators. */
  path: string;
  model: string;
  /** Provider name override for this prompt (defaults to config provider). */
  provider?: string;
  params: Params;
  /** Declared variables with optional defaults. `null` means required with no default. */
  variables: Record<string, string | null>;
  /** Optional system prompt template from front matter `system:`. */
  system?: string;
  /** Body template (the user message). */
  body: string;
  /** sha256 of the raw file contents. */
  hash: string;
}

/** A fully rendered request, ready for a provider. */
export interface RenderedPrompt {
  promptName: string;
  promptHash: string;
  model: string;
  provider: string;
  params: Params;
  messages: ChatMessage[];
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

export interface CompletionRequest {
  model: string;
  params: Params;
  messages: ChatMessage[];
  /** Context for providers that need it (the mock provider matches on these). */
  meta: { promptName: string; caseName: string; side: Side | "judge" };
}

export interface CompletionResult {
  text: string;
  usage: Usage;
  model: string;
}

export interface Provider {
  readonly name: string;
  complete(req: CompletionRequest): Promise<CompletionResult>;
}

export type Side = "base" | "head";

export type Assertion =
  | { type: "contains"; value: string; ignoreCase?: boolean }
  | { type: "not-contains"; value: string; ignoreCase?: boolean }
  | { type: "regex"; value: string; flags?: string }
  | { type: "json-schema"; value: JsonSchema }
  | { type: "max-length"; value: number }
  | { type: "equals"; value: string; trim?: boolean }
  | { type: "llm-judge"; rubric: string; model?: string; provider?: string; threshold?: number };

export interface AssertionResult {
  type: Assertion["type"];
  /** Short human-readable description, e.g. `contains "refund"`. */
  label: string;
  pass: boolean;
  message?: string;
}

export interface TestCase {
  /** Unique within a prompt. */
  name: string;
  prompt: string;
  vars: Record<string, string>;
  assert: Assertion[];
  /** Source file (repo-relative). */
  file: string;
}

/** Subset of JSON Schema supported by the built-in validator. */
export interface JsonSchema {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean | JsonSchema;
  items?: JsonSchema;
  enum?: unknown[];
  const?: unknown;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  allOf?: JsonSchema[];
  [key: string]: unknown;
}
