import { parse as parseYaml } from "yaml";
import type { CompletionRequest, CompletionResult, Provider, Usage } from "../types.js";
import { ProviderError } from "./http.js";

/**
 * Fixture file for the mock provider:
 *
 * ```yaml
 * responses:
 *   - match: { prompt: summarize, case: refund, side: head }   # all keys optional
 *     output: "Summary: ..."
 *     usage: { inputTokens: 120, outputTokens: 30 }           # optional
 *   - match: { contains: "in three bullet points" }            # substring of the rendered messages
 *     output: "- a\n- b\n- c"
 *   - match: { regex: "translate .* to French" }
 *     output: "Bonjour"
 * default: echo     # "echo" (return the last user message), "error" (default), or any literal text
 * ```
 *
 * The first matching entry wins. Usage, when not given, is estimated as ceil(chars / 4).
 */
export interface MockFixtures {
  responses: MockResponse[];
  default?: string;
}

export interface MockResponse {
  match?: {
    prompt?: string;
    case?: string;
    side?: "base" | "head" | "judge";
    model?: string;
    contains?: string;
    regex?: string;
  };
  output: string;
  usage?: Partial<Usage>;
}

export function parseMockFixtures(source: string, where = "mock fixtures"): MockFixtures {
  const doc = parseYaml(source) as unknown;
  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) {
    throw new ProviderError(`${where}: must be a mapping with a "responses" list`);
  }
  const d = doc as Record<string, unknown>;
  const responses = d.responses ?? [];
  if (!Array.isArray(responses)) throw new ProviderError(`${where}: "responses" must be a list`);
  for (const [i, r] of responses.entries()) {
    if (typeof r !== "object" || r === null || typeof (r as MockResponse).output !== "string") {
      throw new ProviderError(`${where}: responses[${i}] needs a string "output"`);
    }
  }
  if (d.default !== undefined && typeof d.default !== "string") {
    throw new ProviderError(`${where}: "default" must be a string`);
  }
  return { responses: responses as MockResponse[], default: d.default as string | undefined };
}

export const estimateTokens = (text: string): number => Math.ceil(text.length / 4);

export class MockProvider implements Provider {
  /** Every request seen, in order. Useful in tests. */
  readonly calls: CompletionRequest[] = [];

  constructor(
    readonly name: string,
    private readonly fixtures: MockFixtures,
  ) {}

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    this.calls.push(req);
    const haystack = req.messages.map((m) => m.content).join("\n");
    const hit = this.fixtures.responses.find((r) => {
      const m = r.match ?? {};
      if (m.prompt !== undefined && m.prompt !== req.meta.promptName) return false;
      if (m.case !== undefined && m.case !== req.meta.caseName) return false;
      if (m.side !== undefined && m.side !== req.meta.side) return false;
      if (m.model !== undefined && m.model !== req.model) return false;
      if (m.contains !== undefined && !haystack.includes(m.contains)) return false;
      if (m.regex !== undefined && !new RegExp(m.regex).test(haystack)) return false;
      return true;
    });
    let text: string;
    let usage: Partial<Usage> | undefined;
    if (hit) {
      text = hit.output;
      usage = hit.usage;
    } else if (this.fixtures.default === "echo") {
      text = [...req.messages].reverse().find((m) => m.role === "user")?.content ?? "";
    } else if (this.fixtures.default !== undefined && this.fixtures.default !== "error") {
      text = this.fixtures.default;
    } else {
      throw new ProviderError(
        `${this.name}: no fixture matches prompt="${req.meta.promptName}" case="${req.meta.caseName}" side=${req.meta.side}`,
      );
    }
    return {
      text,
      model: req.model,
      usage: {
        inputTokens: usage?.inputTokens ?? estimateTokens(haystack),
        outputTokens: usage?.outputTokens ?? estimateTokens(text),
      },
    };
  }
}
