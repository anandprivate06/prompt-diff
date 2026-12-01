import { readFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { parse as parseYaml } from "yaml";
import { AnthropicProvider, type AnthropicConfig } from "./providers/anthropic.js";
import type { HttpOptions } from "./providers/http.js";
import { MockProvider, parseMockFixtures } from "./providers/mock.js";
import { OpenAICompatibleProvider, type OpenAICompatibleConfig } from "./providers/openai.js";
import type { Provider } from "./types.js";

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export type ProviderConfig =
  | ({ type: "openai" } & OpenAICompatibleConfig)
  | ({ type: "anthropic" } & AnthropicConfig)
  | { type: "mock"; fixtures?: string };

export interface Config {
  /** Directory with prompt files, relative to repo root. Default `prompts`. */
  promptsDir: string;
  /** Directory with case files, relative to repo root. Default `cases`. */
  casesDir: string;
  /** Default provider name. Default `openai`. */
  provider: string;
  /** Model used when a prompt omits `model`. */
  defaultModel?: string;
  providers: Record<string, ProviderConfig>;
  judge?: { provider?: string; model?: string };
  /** Path to a pricing YAML/JSON file (see README). Optional. */
  pricing?: string;
  cache: { enabled: boolean; dir: string };
  concurrency: number;
  timeoutMs: number;
}

export const CONFIG_FILES = ["prompt-diff.config.yaml", "prompt-diff.config.yml", "prompt-diff.config.json"];

export const BUILTIN_PROVIDERS: Record<string, ProviderConfig> = {
  openai: { type: "openai" },
  anthropic: { type: "anthropic" },
  mock: { type: "mock", fixtures: "prompt-diff.fixtures.yaml" },
};

export function defaultConfig(): Config {
  return {
    promptsDir: "prompts",
    casesDir: "cases",
    provider: "openai",
    providers: { ...BUILTIN_PROVIDERS },
    cache: { enabled: true, dir: ".prompt-diff/cache" },
    concurrency: 4,
    timeoutMs: 120_000,
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Reject absolute paths and `..` escapes for paths that must stay inside the repo. */
export function safeRelPath(p: string, field: string): string {
  if (typeof p !== "string" || p.length === 0) throw new ConfigError(`${field} must be a non-empty string`);
  if (isAbsolute(p)) throw new ConfigError(`${field} must be relative to the repo root`);
  const norm = relative(".", resolve(".", p));
  if (norm === ".." || norm.startsWith(`..${sep}`)) throw new ConfigError(`${field} must stay inside the repo`);
  return norm.split(sep).join("/") || ".";
}

export function parseConfig(raw: unknown): Config {
  const cfg = defaultConfig();
  if (raw === null || raw === undefined) return cfg;
  if (!isRecord(raw)) throw new ConfigError("config must be a mapping");
  if (raw.promptsDir !== undefined) cfg.promptsDir = safeRelPath(raw.promptsDir as string, "promptsDir");
  if (raw.casesDir !== undefined) cfg.casesDir = safeRelPath(raw.casesDir as string, "casesDir");
  if (raw.provider !== undefined) {
    if (typeof raw.provider !== "string") throw new ConfigError("provider must be a string");
    cfg.provider = raw.provider;
  }
  if (raw.defaultModel !== undefined) {
    if (typeof raw.defaultModel !== "string") throw new ConfigError("defaultModel must be a string");
    cfg.defaultModel = raw.defaultModel;
  }
  if (raw.providers !== undefined) {
    if (!isRecord(raw.providers)) throw new ConfigError("providers must be a mapping");
    for (const [name, p] of Object.entries(raw.providers)) {
      if (!isRecord(p) || !["openai", "anthropic", "mock"].includes(p.type as string)) {
        throw new ConfigError(`providers.${name}.type must be one of openai, anthropic, mock`);
      }
      for (const k of ["apiKey", "api_key", "key"]) {
        if (k in p) throw new ConfigError(`providers.${name}.${k}: do not put keys in config; use apiKeyEnv`);
      }
      cfg.providers[name] = p as unknown as ProviderConfig;
    }
  }
  if (!cfg.providers[cfg.provider]) throw new ConfigError(`provider "${cfg.provider}" is not defined`);
  if (raw.judge !== undefined) {
    if (!isRecord(raw.judge)) throw new ConfigError("judge must be a mapping");
    cfg.judge = { provider: raw.judge.provider as string | undefined, model: raw.judge.model as string | undefined };
  }
  if (raw.pricing !== undefined) cfg.pricing = safeRelPath(raw.pricing as string, "pricing");
  if (raw.cache !== undefined) {
    if (raw.cache === false) cfg.cache.enabled = false;
    else if (isRecord(raw.cache)) {
      if (raw.cache.enabled !== undefined) cfg.cache.enabled = Boolean(raw.cache.enabled);
      if (raw.cache.dir !== undefined) cfg.cache.dir = safeRelPath(raw.cache.dir as string, "cache.dir");
    } else throw new ConfigError("cache must be a mapping or false");
  }
  if (raw.concurrency !== undefined) {
    const n = raw.concurrency;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 64) {
      throw new ConfigError("concurrency must be an integer between 1 and 64");
    }
    cfg.concurrency = n;
  }
  if (raw.timeoutMs !== undefined) {
    if (typeof raw.timeoutMs !== "number" || raw.timeoutMs <= 0) throw new ConfigError("timeoutMs must be > 0");
    cfg.timeoutMs = raw.timeoutMs;
  }
  return cfg;
}

/** Load the config from `explicitPath` or the first default config file found in `root`. */
export async function loadConfig(root: string, explicitPath?: string): Promise<Config> {
  const candidates = explicitPath ? [explicitPath] : CONFIG_FILES;
  for (const c of candidates) {
    const p = isAbsolute(c) ? c : join(root, c);
    let text: string;
    try {
      text = await readFile(p, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT" && !explicitPath) continue;
      throw new ConfigError(`cannot read config ${c}: ${(err as Error).message}`);
    }
    try {
      return parseConfig(p.endsWith(".json") ? JSON.parse(text) : parseYaml(text));
    } catch (err) {
      if (err instanceof ConfigError) throw new ConfigError(`${c}: ${err.message}`);
      throw new ConfigError(`${c}: ${(err as Error).message}`);
    }
  }
  return defaultConfig();
}

export interface ProviderFactoryOptions {
  root: string;
  env?: NodeJS.ProcessEnv;
  http?: HttpOptions;
}

export async function createProvider(name: string, cfg: Config, opts: ProviderFactoryOptions): Promise<Provider> {
  const p = cfg.providers[name];
  if (!p) throw new ConfigError(`unknown provider "${name}"`);
  const env = opts.env ?? process.env;
  const http: HttpOptions = { timeoutMs: cfg.timeoutMs, ...opts.http };
  switch (p.type) {
    case "openai":
      return new OpenAICompatibleProvider(name, p, env, http);
    case "anthropic":
      return new AnthropicProvider(name, p, env, http);
    case "mock": {
      const file = safeRelPath(p.fixtures ?? "prompt-diff.fixtures.yaml", `providers.${name}.fixtures`);
      let text: string;
      try {
        text = await readFile(join(opts.root, file), "utf8");
      } catch (err) {
        throw new ConfigError(`mock provider "${name}": cannot read fixtures ${file}: ${(err as Error).message}`);
      }
      return new MockProvider(name, parseMockFixtures(text, file));
    }
  }
}
