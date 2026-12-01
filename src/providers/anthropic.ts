import type { CompletionRequest, CompletionResult, Provider } from "../types.js";
import { type HttpOptions, ProviderError, postJson, requireEnv } from "./http.js";

export interface AnthropicConfig {
  /** Default `https://api.anthropic.com`. */
  baseUrl?: string;
  /** Default `ANTHROPIC_API_KEY`. */
  apiKeyEnv?: string;
  /** Default `2023-06-01`. */
  version?: string;
  headers?: Record<string, string>;
}

/** Anthropic Messages API. `max_tokens` defaults to 1024 when the prompt does not set it. */
export class AnthropicProvider implements Provider {
  constructor(
    readonly name: string,
    private readonly cfg: AnthropicConfig,
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly http: HttpOptions = {},
  ) {}

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const key = requireEnv(this.cfg.apiKeyEnv ?? "ANTHROPIC_API_KEY", this.name, this.env);
    const base = (this.cfg.baseUrl ?? "https://api.anthropic.com").replace(/\/+$/, "");
    const system = req.messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n");
    const messages = req.messages.filter((m) => m.role !== "system");
    const body: Record<string, unknown> = { max_tokens: 1024, ...req.params, model: req.model, messages, stream: false };
    if (system) body.system = system;
    const json = (await postJson(
      `${base}/v1/messages`,
      {
        ...(this.cfg.headers ?? {}),
        "x-api-key": key,
        "anthropic-version": this.cfg.version ?? "2023-06-01",
      },
      body,
      this.http,
    )) as {
      model?: string;
      content?: { type: string; text?: string }[];
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    if (!Array.isArray(json.content)) throw new ProviderError(`${this.name}: response has no content array`);
    const text = json.content
      .filter((b) => b.type === "text" && typeof b.text === "string")
      .map((b) => b.text)
      .join("");
    return {
      text,
      model: json.model ?? req.model,
      usage: { inputTokens: json.usage?.input_tokens ?? 0, outputTokens: json.usage?.output_tokens ?? 0 },
    };
  }
}
