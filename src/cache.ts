import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sha256 } from "./prompt.js";
import type { ChatMessage, CompletionResult, Params } from "./types.js";

export interface CacheKeyParts {
  provider: string;
  model: string;
  params: Params;
  messages: ChatMessage[];
  /** Hash of the prompt file the messages came from ("judge" for judge calls). */
  promptHash: string;
}

/** Stable JSON: object keys sorted recursively so key order never changes the hash. */
export function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  if (v && typeof v === "object") {
    const entries = Object.keys(v as object)
      .sort()
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stableStringify((v as Record<string, unknown>)[k])}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

export function cacheKey(parts: CacheKeyParts): string {
  return sha256(stableStringify({ v: 1, ...parts }));
}

/** File cache: `<dir>/<aa>/<sha256>.json`. Writes are atomic (temp file + rename). */
export class ResponseCache {
  hits = 0;
  misses = 0;

  constructor(
    private readonly dir: string,
    private readonly enabled = true,
  ) {}

  private path(key: string): string {
    return join(this.dir, key.slice(0, 2), `${key}.json`);
  }

  async get(key: string): Promise<CompletionResult | undefined> {
    if (!this.enabled) return undefined;
    try {
      const data = JSON.parse(await readFile(this.path(key), "utf8")) as { result?: CompletionResult };
      if (data.result && typeof data.result.text === "string") {
        this.hits++;
        return data.result;
      }
    } catch {
      // missing or corrupt entry: treat as a miss
    }
    this.misses++;
    return undefined;
  }

  async set(key: string, result: CompletionResult, parts: CacheKeyParts): Promise<void> {
    if (!this.enabled) return;
    const p = this.path(key);
    await mkdir(join(this.dir, key.slice(0, 2)), { recursive: true });
    const tmp = `${p}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    const entry = { key, provider: parts.provider, model: parts.model, promptHash: parts.promptHash, result };
    await writeFile(tmp, `${JSON.stringify(entry, null, 2)}\n`);
    await rename(tmp, p);
  }
}
