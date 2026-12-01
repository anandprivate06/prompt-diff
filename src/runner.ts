import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { evaluateAll, judgeMessages, parseJudgeVerdict, type JudgeFn } from "./assertions.js";
import { ResponseCache, cacheKey, type CacheKeyParts } from "./cache.js";
import { parseCasesFile } from "./cases.js";
import { type Config, createProvider } from "./config.js";
import { listFilesAtRef, resolveRef, showFile } from "./git.js";
import { type Pricing, costOf, parsePricing } from "./pricing.js";
import { parsePrompt, renderPrompt } from "./prompt.js";
import type { HttpOptions } from "./providers/http.js";
import type {
  AssertionResult,
  CompletionResult,
  Provider,
  PromptTemplate,
  RenderedPrompt,
  Side,
  TestCase,
  Usage,
} from "./types.js";

export interface RunOptions {
  /** Repo root (absolute). */
  root: string;
  config: Config;
  /** Git ref to compare against. Omit to run the working tree only. */
  base?: string;
  /** Override the default provider name for every prompt. */
  provider?: string;
  /** Only run prompts whose name includes this substring. */
  filter?: string;
  /** Disable the response cache for this run. */
  noCache?: boolean;
  env?: NodeJS.ProcessEnv;
  http?: HttpOptions;
  /** Pre-built providers by name (tests / programmatic use). Takes precedence over config. */
  providers?: Record<string, Provider>;
  /** Progress callback. */
  onProgress?: (done: number, total: number) => void;
}

export interface SideResult {
  model: string;
  provider: string;
  promptHash: string;
  output?: string;
  usage: Usage;
  judgeUsage: Usage;
  cost?: number;
  assertions: AssertionResult[];
  pass: boolean;
  error?: string;
  cached: boolean;
}

export type CaseChange =
  | "regressed" // base passed, head fails
  | "fixed" // base failed, head passes
  | "still-failing"
  | "passing"
  | "new" // prompt or case only at head
  | "removed" // prompt only at base
  | "error";

export interface CaseResult {
  prompt: string;
  case: string;
  file: string;
  base?: SideResult;
  head?: SideResult;
  change: CaseChange;
  outputChanged: boolean;
}

export type PromptStatus = "unchanged" | "modified" | "added" | "removed";

export interface RunResult {
  base?: { ref: string; sha: string };
  prompts: Record<string, { status: PromptStatus; path: string }>;
  cases: CaseResult[];
  pricing?: { source: string; as_of: string; currency: string };
  cache: { hits: number; misses: number };
}

async function walk(dir: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  const out: string[] = [];
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p)));
    else if (e.isFile()) out.push(p);
  }
  return out.sort();
}

const isPromptFile = (p: string) => /\.(md|markdown)$/i.test(p);
const isCaseFile = (p: string) => /\.ya?ml$/i.test(p);
const toPosix = (p: string) => p.split(sep).join("/");

export async function loadWorkingPrompts(root: string, cfg: Config): Promise<Map<string, PromptTemplate>> {
  const files = (await walk(join(root, cfg.promptsDir))).filter(isPromptFile);
  const map = new Map<string, PromptTemplate>();
  for (const f of files) {
    const rel = toPosix(relative(root, f));
    addPrompt(map, parsePrompt(rel, await readFile(f, "utf8"), cfg.defaultModel));
  }
  return map;
}

export async function loadPromptsAtRef(root: string, ref: string, cfg: Config): Promise<Map<string, PromptTemplate>> {
  const files = (await listFilesAtRef(root, ref, cfg.promptsDir)).filter(isPromptFile);
  const map = new Map<string, PromptTemplate>();
  for (const rel of files) {
    const source = await showFile(root, ref, rel);
    try {
      addPrompt(map, parsePrompt(rel, source, cfg.defaultModel));
    } catch (err) {
      throw new Error(`at ${ref}: ${(err as Error).message}`);
    }
  }
  return map;
}

function addPrompt(map: Map<string, PromptTemplate>, p: PromptTemplate): void {
  const prev = map.get(p.name);
  if (prev) throw new Error(`duplicate prompt name "${p.name}": ${prev.path} and ${p.path}`);
  map.set(p.name, p);
}

export async function loadCases(root: string, cfg: Config): Promise<TestCase[]> {
  const files = (await walk(join(root, cfg.casesDir))).filter(isCaseFile);
  const cases: TestCase[] = [];
  for (const f of files) cases.push(...parseCasesFile(toPosix(relative(root, f)), await readFile(f, "utf8")));
  return cases;
}

async function pool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++] as T;
      await fn(item);
    }
  });
  await Promise.all(workers);
}

const ZERO: Usage = { inputTokens: 0, outputTokens: 0 };

export async function run(opts: RunOptions): Promise<RunResult> {
  const { root, config: cfg } = opts;
  const env = opts.env ?? process.env;
  const cache = new ResponseCache(join(root, cfg.cache.dir), cfg.cache.enabled && !opts.noCache);
  const defaultProvider = opts.provider ?? cfg.provider;

  let pricing: Pricing | undefined;
  if (cfg.pricing) pricing = parsePricing(await readFile(join(root, cfg.pricing), "utf8"), cfg.pricing);

  const providerCache = new Map<string, Promise<Provider>>();
  const getProvider = (name: string): Promise<Provider> => {
    const injected = opts.providers?.[name];
    if (injected) return Promise.resolve(injected);
    let p = providerCache.get(name);
    if (!p) {
      p = createProvider(name, cfg, { root, env, http: opts.http });
      providerCache.set(name, p);
    }
    return p;
  };

  // Dedupe identical in-flight requests (e.g. unchanged prompts on both sides).
  const inflight = new Map<string, Promise<{ result: CompletionResult; cached: boolean }>>();
  const complete = (
    providerName: string,
    parts: Omit<CacheKeyParts, "provider">,
    meta: { promptName: string; caseName: string; side: Side | "judge" },
  ) => {
    const full: CacheKeyParts = { ...parts, provider: providerName };
    const key = cacheKey(full);
    let p = inflight.get(key);
    if (!p) {
      p = (async () => {
        const hit = await cache.get(key);
        if (hit) return { result: hit, cached: true };
        const provider = await getProvider(providerName);
        const result = await provider.complete({ model: parts.model, params: parts.params, messages: parts.messages, meta });
        await cache.set(key, result, full);
        return { result, cached: false };
      })();
      inflight.set(key, p);
    }
    return p;
  };

  const head = await loadWorkingPrompts(root, cfg);
  let baseInfo: RunResult["base"];
  let base: Map<string, PromptTemplate> | undefined;
  if (opts.base !== undefined) {
    const sha = await resolveRef(root, opts.base);
    baseInfo = { ref: opts.base, sha };
    base = await loadPromptsAtRef(root, sha, cfg);
  }

  const prompts: RunResult["prompts"] = {};
  for (const [name, p] of head) {
    const b = base?.get(name);
    prompts[name] = { path: p.path, status: !base ? "unchanged" : !b ? "added" : b.hash === p.hash ? "unchanged" : "modified" };
  }
  for (const [name, b] of base ?? []) if (!head.has(name)) prompts[name] = { path: b.path, status: "removed" };

  // Create every provider we will need up front so config/fixture problems fail the run
  // (exit 2) instead of showing up as per-case errors.
  const needed = new Set<string>([defaultProvider]);
  for (const t of [...head.values(), ...(base?.values() ?? [])]) if (t.provider) needed.add(t.provider);
  if (cfg.judge?.provider) needed.add(cfg.judge.provider);
  for (const name of needed) await getProvider(name);

  let cases = await loadCases(root, cfg);
  if (opts.filter) cases = cases.filter((c) => c.prompt.includes(opts.filter as string));
  for (const c of cases) {
    if (!head.has(c.prompt) && !base?.has(c.prompt)) {
      throw new Error(`${c.file}: case "${c.name}" refers to unknown prompt "${c.prompt}"`);
    }
  }

  const runSide = async (side: Side, tpl: PromptTemplate, tc: TestCase): Promise<SideResult> => {
    const providerName = tpl.provider ?? defaultProvider;
    let rendered: RenderedPrompt;
    const empty = (error: string): SideResult => ({
      model: tpl.model,
      provider: providerName,
      promptHash: tpl.hash,
      usage: ZERO,
      judgeUsage: ZERO,
      assertions: [],
      pass: false,
      error,
      cached: false,
    });
    try {
      rendered = renderPrompt(tpl, tc.vars, defaultProvider);
    } catch (err) {
      return empty((err as Error).message);
    }
    let res: { result: CompletionResult; cached: boolean };
    try {
      res = await complete(
        rendered.provider,
        { model: rendered.model, params: rendered.params, messages: rendered.messages, promptHash: rendered.promptHash },
        { promptName: tpl.name, caseName: tc.name, side },
      );
    } catch (err) {
      return empty((err as Error).message);
    }
    const judgeUsage: Usage = { inputTokens: 0, outputTokens: 0 };
    const judge: JudgeFn = async (a, output) => {
      const jProvider = a.provider ?? cfg.judge?.provider ?? rendered.provider;
      const jModel = a.model ?? cfg.judge?.model ?? rendered.model;
      const { result } = await complete(
        jProvider,
        { model: jModel, params: { temperature: 0 }, messages: judgeMessages(a.rubric, output), promptHash: "judge" },
        { promptName: tpl.name, caseName: tc.name, side: "judge" },
      );
      judgeUsage.inputTokens += result.usage.inputTokens;
      judgeUsage.outputTokens += result.usage.outputTokens;
      const v = parseJudgeVerdict(result.text);
      const pass = v.pass && (a.threshold === undefined || (v.score ?? 0) >= a.threshold);
      const label = `llm-judge "${a.rubric.replace(/\s+/g, " ").slice(0, 39)}${a.rubric.length > 39 ? "…" : ""}"`;
      const detail = [v.score !== undefined ? `score ${v.score}` : undefined, v.reason].filter(Boolean).join(": ");
      return { type: "llm-judge", label, pass, message: detail || undefined };
    };
    const assertions = await evaluateAll(tc.assert, res.result.text, judge);
    return {
      model: res.result.model,
      provider: rendered.provider,
      promptHash: tpl.hash,
      output: res.result.text,
      usage: res.result.usage,
      judgeUsage,
      cost: costOf(pricing, rendered.model, res.result.usage),
      assertions,
      pass: assertions.every((a) => a.pass),
      cached: res.cached,
    };
  };

  const results: CaseResult[] = cases.map((c) => ({
    prompt: c.prompt,
    case: c.name,
    file: c.file,
    change: "passing",
    outputChanged: false,
  }));
  let done = 0;
  await pool(
    cases.map((c, i) => ({ c, i })),
    cfg.concurrency,
    async ({ c, i }) => {
      const r = results[i] as CaseResult;
      const h = head.get(c.prompt);
      const b = base?.get(c.prompt);
      const [hr, br] = await Promise.all([h ? runSide("head", h, c) : undefined, b ? runSide("base", b, c) : undefined]);
      r.head = hr;
      r.base = br;
      r.change = classify(base !== undefined, br, hr);
      r.outputChanged = br !== undefined && hr !== undefined && br.output !== hr.output;
      opts.onProgress?.(++done, cases.length);
    },
  );

  return {
    base: baseInfo,
    prompts,
    cases: results,
    pricing: pricing ? { source: pricing.source, as_of: pricing.as_of, currency: pricing.currency } : undefined,
    cache: { hits: cache.hits, misses: cache.misses },
  };
}

export function classify(hasBase: boolean, base?: SideResult, head?: SideResult): CaseChange {
  if (head?.error) return "error";
  if (!head) return "removed";
  if (!hasBase) return head.pass ? "passing" : "still-failing";
  if (!base) return "new";
  // A base-side error (e.g. a variable the old prompt didn't have) counts as a failing base.
  if (base.pass && !head.pass) return "regressed";
  if (!base.pass && head.pass) return "fixed";
  return head.pass ? "passing" : "still-failing";
}
