import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ResponseCache, cacheKey, stableStringify } from "../src/cache.js";
import { ConfigError, parseConfig, safeRelPath } from "../src/config.js";
import { GitError, validateRef } from "../src/git.js";
import { costOf, parsePricing } from "../src/pricing.js";
import { diffLines, unifiedDiff } from "../src/textdiff.js";

describe("cache", () => {
  const dir = mkdtempSync(join(tmpdir(), "pd-cache-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("keys are stable across object key order and sensitive to every part", () => {
    const base = { provider: "p", model: "m", params: { a: 1, b: 2 }, messages: [{ role: "user" as const, content: "x" }], promptHash: "h" };
    expect(cacheKey(base)).toBe(cacheKey({ ...base, params: { b: 2, a: 1 } }));
    expect(cacheKey(base)).not.toBe(cacheKey({ ...base, model: "m2" }));
    expect(cacheKey(base)).not.toBe(cacheKey({ ...base, params: { a: 1, b: 3 } }));
    expect(cacheKey(base)).not.toBe(cacheKey({ ...base, messages: [{ role: "user", content: "y" }] }));
    expect(cacheKey(base)).not.toBe(cacheKey({ ...base, promptHash: "h2" }));
    expect(stableStringify({ b: [1, { d: 1, c: undefined }], a: null })).toBe('{"a":null,"b":[1,{"d":1}]}');
  });

  it("round-trips results and counts hits/misses", async () => {
    const c = new ResponseCache(dir);
    const parts = { provider: "p", model: "m", params: {}, messages: [], promptHash: "h" };
    const k = cacheKey(parts);
    expect(await c.get(k)).toBeUndefined();
    await c.set(k, { text: "t", model: "m", usage: { inputTokens: 1, outputTokens: 2 } }, parts);
    expect(await c.get(k)).toEqual({ text: "t", model: "m", usage: { inputTokens: 1, outputTokens: 2 } });
    expect([c.hits, c.misses]).toEqual([1, 1]);
    const off = new ResponseCache(dir, false);
    expect(await off.get(k)).toBeUndefined();
  });
});

describe("config", () => {
  it("applies defaults and validates", () => {
    const c = parseConfig({ provider: "mock", concurrency: 2, cache: false });
    expect(c.promptsDir).toBe("prompts");
    expect(c.cache.enabled).toBe(false);
    expect(c.providers.openai).toEqual({ type: "openai" });
  });

  it("refuses inline API keys and path escapes", () => {
    expect(() => parseConfig({ providers: { x: { type: "openai", apiKey: "sk-..." } } })).toThrow(/apiKeyEnv/);
    expect(() => parseConfig({ promptsDir: "../elsewhere" })).toThrow(ConfigError);
    expect(() => parseConfig({ pricing: "/etc/passwd" })).toThrow(ConfigError);
    expect(() => parseConfig({ provider: "nope" })).toThrow(/not defined/);
    expect(() => parseConfig({ providers: { x: { type: "grpc" } } })).toThrow(/type/);
    expect(() => parseConfig({ concurrency: 0 })).toThrow(/concurrency/);
    expect(safeRelPath("a/./b", "f")).toBe("a/b");
  });
});

describe("pricing", () => {
  it("requires source and as_of and computes cost per million tokens", () => {
    const p = parsePricing("source: https://example.test\nas_of: 2026-01-01\nmodels:\n  m: { input_per_mtok: 2, output_per_mtok: 10 }\n");
    expect(p.currency).toBe("USD");
    expect(costOf(p, "m", { inputTokens: 1_000_000, outputTokens: 500_000 })).toBe(7);
    expect(costOf(p, "other", { inputTokens: 1, outputTokens: 1 })).toBeUndefined();
    expect(() => parsePricing("models: {}")).toThrow(/source/);
    expect(() => parsePricing("source: s\nas_of: d\nmodels: { m: { input_per_mtok: -1, output_per_mtok: 1 } }")).toThrow();
  });
});

describe("git ref validation", () => {
  it("accepts normal refs and rejects option-like or range refs", () => {
    for (const ok of ["main", "origin/main", "HEAD~1", "HEAD^", "v1.2.3", "a1b2c3d", "feature/x-y_z", "HEAD@{1}"]) {
      expect(validateRef(ok)).toBe(ok);
    }
    for (const bad of ["-p", "--output=x", "a..b", "a b", "", "main:file", "$(rm)"]) {
      expect(() => validateRef(bad)).toThrow(GitError);
    }
  });
});

describe("text diff", () => {
  it("produces minimal line diffs", () => {
    expect(diffLines("a\nb\nc", "a\nx\nc")).toEqual([
      { op: "eq", line: "a" },
      { op: "del", line: "b" },
      { op: "add", line: "x" },
      { op: "eq", line: "c" },
    ]);
  });

  it("renders hunks with context and empty string for no changes", () => {
    expect(unifiedDiff("same", "same")).toBe("");
    const a = Array.from({ length: 20 }, (_, i) => `l${i}`).join("\n");
    const b = a.replace("l10", "L10");
    expect(unifiedDiff(a, b, 1)).toBe("@@ -10,3 +10,3 @@\n l9\n-l10\n+L10\n l11");
  });

  it("handles insertions at the ends", () => {
    expect(unifiedDiff("a", "a\nb")).toBe("@@ -1,1 +1,2 @@\n a\n+b");
    expect(unifiedDiff("", "x")).toBe("@@ -1,1 +1,1 @@\n-\n+x");
  });
});
