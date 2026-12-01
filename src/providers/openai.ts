import type { CompletionRequest, CompletionResult, Provider } from "../types.js";
import { type HttpOptions, ProviderError, postJson, requireEnv } from "./http.js";

export interface OpenAICompatibleConfig {
  /** Default `https://api.openai.com/v1`. Point at any OpenAI-compatible endpoint. */
  baseUrl?: string;
  /** Env var holding the API key. Default `OPENAI_API_KEY`. Set to "" for keyless local servers. */
  apiKeyEnv?: string;
  /** Extra headers (non-secret). */
  headers?: Record<string, string>;
}

/** Chat Completions over HTTP; works with OpenAI and the many vendors/servers that implement the same API. */
export class OpenAICompatibleProvider implements Provider {
  constructor(
    readonly name: string,
    private readonly cfg: OpenAICompatibleConfig,
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly http: HttpOptions = {},
  ) {}

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const keyEnv = this.cfg.apiKeyEnv ?? "OPENAI_API_KEY";
    const headers: Record<string, string> = { ...(this.cfg.headers ?? {}) };
    if (keyEnv) headers.authorization = `Bearer ${requireEnv(keyEnv, this.name, this.env)}`;
    const base = (this.cfg.baseUrl ?? "https://api.openai.com/v1").replace(/\/+$/, "");
    const json = (await postJson(
      `${base}/chat/completions`,
      headers,
      { ...req.params, model: req.model, messages: req.messages, stream: false },
      this.http,
    )) as {
      model?: string;
      choices?: { message?: { content?: string | null } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const content = json.choices?.[0]?.message?.content;
    if (typeof content !== "string") throw new ProviderError(`${this.name}: response has no choices[0].message.content`);
    return {
      text: content,
      model: json.model ?? req.model,
      usage: {
        inputTokens: json.usage?.prompt_tokens ?? 0,
        outputTokens: json.usage?.completion_tokens ?? 0,
      },
    };
  }
}
