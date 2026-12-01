import { readFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { showFile } from "./git.js";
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

/** Hosts provider `baseUrl`s may point at without extra configuration. */
export const DEFAULT_ALLOWED_HOSTS = ["api.openai.com", "api.anthropic.com"];

/** Env var names a config may name in `apiKeyEnv`. Anything else (e.g. GITHUB_TOKEN) is refused. */
export const API_KEY_ENV_PATTERN = /^[A-Z0-9_]*_API_KEY$/;

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export interface ParseConfigOptions {
  /**
   * Extra hosts provider `baseUrl`s may use, from a trusted source (CLI `--allow-host`
   * or the `PROMPT_DIFF_ALLOWED_HOSTS` env var), never from the config file itself.
   */
  allowedHosts?: string[];
}

/** Parse `PROMPT_DIFF_ALLOWED_HOSTS` (comma or whitespace separated). */
export function allowedHostsFromEnv(env: NodeJS.ProcessEnv): string[] {
  return (env.PROMPT_DIFF_ALLOWED_HOSTS ?? "")
    .split(/[\s,]+/)
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Provider endpoints receive API keys, so a config must not be able to send them
 * anywhere it likes. `baseUrl` must be https on an allowed host; plain http is
 * accepted only for loopback hosts that are explicitly allowed (local model servers).
 */
export function validateBaseUrl(url: unknown, field: string, allowedHosts: string[]): string {
  if (typeof url !== "string") throw new ConfigError(`${field} must be a string`);
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new ConfigError(`${field} is not a valid URL`);
  }
  if (u.username || u.password) throw new ConfigError(`${field} must not contain credentials`);
  const host = u.hostname.toLowerCase();
  const allowed = new Set([...DEFAULT_ALLOWED_HOSTS, ...allowedHosts.map((h) => h.toLowerCase())]);
  if (!allowed.has(host)) {
    throw new ConfigError(
      `${field}: host "${host}" is not allowed. Allow it with --allow-host ${host} or PROMPT_DIFF_ALLOWED_HOSTS (never from the config file).`,
    );
  }
  if (u.protocol !== "https:" && !(u.protocol === "http:" && LOOPBACK.has(host))) {
    throw new ConfigError(`${field} must use https (plain http is only allowed for localhost)`);
  }
  return url;
}

function validateProvider(name: string, p: Record<string, unknown>, allowedHosts: string[]): ProviderConfig {
  const where = `providers.${name}`;
  for (const k of ["apiKey", "api_key", "key", "token"]) {
    if (k in p) throw new ConfigError(`${where}.${k}: do not put keys in config; use apiKeyEnv`);
  }
  if (p.type === "mock") {
    if (p.fixtures !== undefined) safeRelPath(p.fixtures as string, `${where}.fixtures`);
    return { type: "mock", fixtures: p.fixtures as string | undefined };
  }
  if (p.baseUrl !== undefined) validateBaseUrl(p.baseUrl, `${where}.baseUrl`, allowedHosts);
  if (p.apiKeyEnv !== undefined) {
    if (typeof p.apiKeyEnv !== "string" || (p.apiKeyEnv !== "" && !API_KEY_ENV_PATTERN.test(p.apiKeyEnv))) {
      throw new ConfigError(`${where}.apiKeyEnv must be empty or match ${API_KEY_ENV_PATTERN} (e.g. OPENAI_API_KEY)`);
    }
    if (p.apiKeyEnv === "" && p.type === "anthropic") throw new ConfigError(`${where}.apiKeyEnv cannot be empty`);
  }
  if (p.headers !== undefined) {
    if (!isRecord(p.headers) || !Object.values(p.headers).every((v) => typeof v === "string")) {
      throw new ConfigError(`${where}.headers must map header names to strings`);
    }
  }
  if (p.version !== undefined && typeof p.version !== "string") throw new ConfigError(`${where}.version must be a string`);
  return p as unknown as ProviderConfig;
}

export function parseConfig(raw: unknown, opts: ParseConfigOptions = {}): Config {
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
      cfg.providers[name] = validateProvider(name, p, opts.allowedHosts ?? []);
    }
  }
  if (!cfg.providers[cfg.provider]) throw new ConfigError(`provider "${cfg.provider}" is not defined`);
  if (raw.judge !== undefined) {
    if (!isRecord(raw.judge)) throw new ConfigError("judge must be a mapping");
    const jp = raw.judge.provider;
    if (jp !== undefined && (typeof jp !== "string" || !cfg.providers[jp])) {
      throw new ConfigError(`judge.provider must name a defined provider`);
    }
    if (raw.judge.model !== undefined && typeof raw.judge.model !== "string") throw new ConfigError("judge.model must be a string");
    cfg.judge = { provider: jp as string | undefined, model: raw.judge.model as string | undefined };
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

export interface LoadConfigOptions extends ParseConfigOptions {
  /**
   * Read the config as it exists at this git ref (via `git show`) instead of
   * the working tree. Used with `run --base` so a pull request cannot change
   * provider endpoints or key env vars for its own run. An explicit config path
   * outside the repo is always read from disk (it is not part of the PR).
   */
  ref?: string;
}

function parseText(text: string, file: string, name: string, opts: ParseConfigOptions): Config {
  try {
    return parseConfig(file.endsWith(".json") ? JSON.parse(text) : parseYaml(text), opts);
  } catch (err) {
    throw new ConfigError(`${name}: ${err instanceof ConfigError ? err.message : (err as Error).message}`);
  }
}

/** Load the config from `explicitPath` or the first default config file found in `root`. */
export async function loadConfig(root: string, explicitPath?: string, opts: LoadConfigOptions = {}): Promise<Config> {
  const candidates = explicitPath ? [explicitPath] : CONFIG_FILES;
  for (const c of candidates) {
    const abs = isAbsolute(c) ? c : resolve(root, c);
    const rel = relative(root, abs);
    const insideRepo = rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
    let text: string;
    if (opts.ref !== undefined && insideRepo) {
      try {
        text = await showFile(root, opts.ref, rel.split(sep).join("/"));
      } catch (err) {
        if (!explicitPath) continue;
        throw new ConfigError(`cannot read config ${c} at ${opts.ref}: ${(err as Error).message}`);
      }
    } else {
      try {
        text = await readFile(abs, "utf8");
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT" && !explicitPath) continue;
        throw new ConfigError(`cannot read config ${c}: ${(err as Error).message}`);
      }
    }
    return parseText(text, c, opts.ref !== undefined && insideRepo ? `${c} (at ${opts.ref})` : c, opts);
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
