import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main } from "../src/cli.js";
import { loadConfig } from "../src/config.js";
import { REPORT_MARKER, shouldFail, summarize, toJsonReport, toMarkdown } from "../src/report.js";
import { run } from "../src/runner.js";
import { MockProvider, parseMockFixtures } from "../src/providers/mock.js";
import { type TempRepo, tempRepo } from "./helpers.js";

const CONFIG = `provider: mock
providers:
  mock: { type: mock, fixtures: fixtures.yaml }
pricing: pricing.yaml
`;

// Illustrative numbers for a fake model; not real vendor prices.
const PRICING = `source: test fixture (illustrative, not real prices)
as_of: "2026-01-01"
currency: USD
models:
  demo-model: { input_per_mtok: 1, output_per_mtok: 2 }
`;

const FIXTURES = `responses:
  # judge entries first: judge messages could match the substring rules below
  - match: { side: judge, contains: "OUTPUT:\\n<<<\\n- " }
    output: '{"pass": true, "score": 0.9, "reason": "uses bullets"}'
  - match: { side: judge }
    output: '{"pass": false, "score": 0.2, "reason": "no bullets"}'
  # base prompt asks for "one sentence", head asks for "three bullet points"
  - match: { contains: "one sentence", case: refund }
    output: "Customer wants a refund for order 1182."
    usage: { inputTokens: 40, outputTokens: 10 }
  - match: { contains: "three bullet points", case: refund }
    output: "- Charged twice\\n- Order 1182\\n- Wants money back"
    usage: { inputTokens: 44, outputTokens: 20 }
  - match: { contains: "one sentence", case: shipping }
    output: "Package is late."
  - match: { contains: "three bullet points", case: shipping }
    output: "- Package late\\n- Asked for tracking\\n- Polite"
  - match: { prompt: classify }
    output: '{"label": "billing"}'
`;

const PROMPT_BASE = `---
model: demo-model
params: { temperature: 0 }
variables: [text]
---
Summarize in one sentence:

{{text}}
`;

const PROMPT_HEAD = PROMPT_BASE.replace("one sentence", "three bullet points");

const CASES = `prompt: summarize
cases:
  - name: refund
    vars: { text: "I was charged twice for order 1182, please refund." }
    assert:
      - contains: refund
  - name: shipping
    vars: { text: "Where is my package? Tracking please." }
    assert:
      - max-length: 200
      - llm-judge: "Output is formatted as bullet points"
`;

const CLASSIFY = `---
model: demo-model
variables: [text]
---
Classify: {{text}}
`;

const CLASSIFY_CASES = `prompt: classify
cases:
  - name: billing
    vars: { text: "charged twice" }
    assert:
      - json-schema: { type: object, required: [label], properties: { label: { enum: [billing, shipping] } } }
`;

let repo: TempRepo;

beforeEach(() => {
  repo = tempRepo();
  repo.write({
    "prompt-diff.config.yaml": CONFIG,
    "pricing.yaml": PRICING,
    "fixtures.yaml": FIXTURES,
    "prompts/summarize.md": PROMPT_BASE,
    "prompts/classify.md": CLASSIFY,
    "cases/summarize.yaml": CASES,
    "cases/classify.yaml": CLASSIFY_CASES,
  });
  repo.commit("base");
});

afterEach(() => repo.cleanup());

async function runWith(provider?: MockProvider, base = "HEAD") {
  const config = await loadConfig(repo.dir);
  return run({ root: repo.dir, config, base, providers: provider ? { mock: provider } : undefined });
}

describe("run --base (mock provider, temp git repo)", () => {
  it("compares base and working tree: regression, fix, unchanged, diffs and cost deltas", async () => {
    repo.write({ "prompts/summarize.md": PROMPT_HEAD }); // uncommitted change
    const result = await runWith();
    const byCase = Object.fromEntries(result.cases.map((c) => [c.case, c]));

    expect(result.prompts.summarize?.status).toBe("modified");
    expect(result.prompts.classify?.status).toBe("unchanged");
    expect(result.base?.sha).toMatch(/^[0-9a-f]{40}$/);

    // refund: base contained "refund", head bullet list does not -> regression
    expect(byCase.refund?.change).toBe("regressed");
    expect(byCase.refund?.outputChanged).toBe(true);
    // shipping: judge failed on base (no bullets) and passes on head -> fixed
    expect(byCase.shipping?.change).toBe("fixed");
    expect(byCase.shipping?.head?.judgeUsage.inputTokens).toBeGreaterThan(0);
    // classify unchanged and passing
    expect(byCase.billing?.change).toBe("passing");
    expect(byCase.billing?.outputChanged).toBe(false);

    // cost from pricing: refund head = (44*1 + 20*2)/1e6
    expect(byCase.refund?.head?.cost).toBeCloseTo(84 / 1e6, 12);
    expect(byCase.refund?.base?.cost).toBeCloseTo(60 / 1e6, 12);

    const s = summarize(result);
    expect(s).toMatchObject({ total: 3, regressed: 1, fixed: 1, passing: 1, promptsModified: 1, outputChanged: 2 });
    expect(shouldFail(s, "regression")).toBe(true);
    expect(shouldFail(s, "never")).toBe(false);

    const md = toMarkdown(result);
    expect(md.startsWith(REPORT_MARKER)).toBe(true);
    expect(md).toContain("**1 regressed**");
    expect(md).toContain("```diff");
    expect(md).toContain("-Customer wants a refund for order 1182.");
    expect(md).toContain("+- Charged twice");
    expect(md).toContain("| input tokens |");
    expect(md).toContain("est. cost");
    expect(md).toContain("as of 2026-01-01");
    expect(md).toMatch(/\| contains "refund" \| pass \| \*\*fail\*\*: substring not found \|/);

    const json = JSON.parse(JSON.stringify(toJsonReport(result)));
    expect(json.version).toBe(1);
    expect(json.summary.regressed).toBe(1);
  });

  it("caches responses: the second run makes no provider calls", async () => {
    repo.write({ "prompts/summarize.md": PROMPT_HEAD });
    const fixtures = parseMockFixtures(FIXTURES);
    const first = new MockProvider("mock", fixtures);
    const r1 = await runWith(first);
    // unchanged classify prompt renders identically on both sides -> deduped to a single call
    expect(first.calls.filter((c) => c.meta.promptName === "classify")).toHaveLength(1);
    expect(first.calls.length).toBeGreaterThan(0);
    expect(r1.cache.hits).toBe(0);

    const second = new MockProvider("mock", fixtures);
    const r2 = await runWith(second);
    expect(second.calls).toHaveLength(0);
    expect(r2.cache.misses).toBe(0);
    expect(r2.cases.every((c) => c.head?.cached)).toBe(true);
    expect(summarize(r2)).toEqual(summarize(r1));
    expect(existsSync(join(repo.dir, ".prompt-diff/cache"))).toBe(true);
  });

  it("handles added and removed prompts", async () => {
    repo.write({
      "prompts/new.md": "---\nmodel: demo-model\n---\nnew prompt",
      "cases/new.yaml": "prompt: new\ncases:\n  - name: n1\n    assert: [{ contains: new }]\n",
      "fixtures.yaml": `${FIXTURES}\n  - match: { prompt: new }\n    output: brand new\n`,
    });
    repo.remove("prompts/classify.md");
    const result = await runWith();
    expect(result.prompts.new?.status).toBe("added");
    expect(result.prompts.classify?.status).toBe("removed");
    const byCase = Object.fromEntries(result.cases.map((c) => [c.case, c]));
    expect(byCase.n1?.change).toBe("new");
    expect(byCase.billing?.change).toBe("removed");
    expect(byCase.billing?.head).toBeUndefined();
    expect(byCase.billing?.base?.pass).toBe(true);
  });

  it("reports render errors (e.g. a new required variable) as errors, not crashes", async () => {
    repo.write({ "prompts/summarize.md": PROMPT_HEAD.replace("{{text}}", "{{text}} {{lang}}").replace("[text]", "[text, lang]") });
    const result = await runWith();
    const refund = result.cases.find((c) => c.case === "refund");
    expect(refund?.change).toBe("error");
    expect(refund?.head?.error).toMatch(/required variable "lang"/);
    expect(toMarkdown(result)).toContain("head error:");
  });

  it("fails clearly for an unknown base ref or unknown prompt", async () => {
    await expect(runWith(undefined, "does-not-exist")).rejects.toThrow(/git rev-parse failed|invalid/);
    repo.write({ "cases/bad.yaml": "prompt: ghost\ncases: [{ name: x }]\n" });
    await expect(runWith()).rejects.toThrow(/unknown prompt "ghost"/);
    repo.remove("cases/bad.yaml");
    // broken fixtures are a configuration error for the whole run, not per-case errors
    repo.write({ "fixtures.yaml": 'responses:\n  - output: "unterminated\n' });
    await expect(runWith()).rejects.toThrow();
  });
});

describe("cli", () => {
  let out: string;
  let err: string;
  beforeEach(() => {
    out = "";
    err = "";
    vi.spyOn(process.stdout, "write").mockImplementation((s) => ((out += String(s)), true));
    vi.spyOn(process.stderr, "write").mockImplementation((s) => ((err += String(s)), true));
  });
  afterEach(() => vi.restoreAllMocks());

  it("run --base writes reports and exits 1 on regression", async () => {
    repo.write({ "prompts/summarize.md": PROMPT_HEAD });
    const code = await main(["run", "--base", "HEAD"], repo.dir);
    expect(code).toBe(1);
    expect(out).toContain("## prompt-diff report");
    expect(err).toMatch(/1 regressed/);
    const md = readFileSync(join(repo.dir, ".prompt-diff/report.md"), "utf8");
    expect(md).toContain(REPORT_MARKER);
    const json = JSON.parse(readFileSync(join(repo.dir, ".prompt-diff/report.json"), "utf8"));
    expect(json.summary.regressed).toBe(1);
  });

  it("exits 0 with --fail-on never and when nothing regressed", async () => {
    repo.write({ "prompts/summarize.md": PROMPT_HEAD });
    expect(await main(["run", "--base", "HEAD", "--fail-on", "never", "--quiet"], repo.dir)).toBe(0);
    expect(out).toBe("");
    repo.write({ "prompts/summarize.md": PROMPT_BASE });
    // identical prompts: shipping is still failing on both sides, which is not a regression
    expect(await main(["run", "--base", "HEAD", "--quiet", "--no-cache"], repo.dir)).toBe(0);
  });

  it("test runs the working tree only", async () => {
    // base prompt: shipping judge fails -> test (fail-on any) exits 1
    expect(await main(["test", "--quiet"], repo.dir)).toBe(1);
    expect(await main(["test", "--quiet", "--filter", "classify"], repo.dir)).toBe(0);
  });

  it("usage errors exit 2", async () => {
    expect(await main(["run"], repo.dir)).toBe(2);
    expect(await main(["bogus"], repo.dir)).toBe(2);
    expect(await main(["run", "--base", "--oops"], repo.dir)).toBe(2);
    expect(await main(["run", "--base", "HEAD", "--fail-on", "sometimes"], repo.dir)).toBe(2);
    expect(await main(["--help"], repo.dir)).toBe(0);
    expect(await main(["--version"], repo.dir)).toBe(0);
    expect(out).toMatch(/0\.1\.0/);
  });

  it("init writes a runnable starter project", async () => {
    const fresh = tempRepo();
    try {
      expect(await main(["init"], fresh.dir)).toBe(0);
      fresh.commit("init");
      expect(await main(["run", "--base", "HEAD", "--quiet"], fresh.dir)).toBe(0);
      expect(err).toMatch(/1 cases, 0 regressed, 0 fixed, 0 errors/);
      // README quickstart: switch to bullet points -> the refund case regresses
      const p = join(fresh.dir, "prompts/summarize.md");
      writeFileSync(p, readFileSync(p, "utf8").replace("one sentence", "three bullet points"));
      expect(await main(["run", "--base", "HEAD"], fresh.dir)).toBe(1);
      expect(out).toContain("🔴 regressed");
      expect(out).toContain("+- Charged twice for order 1182");
      expect(readFileSync(join(fresh.dir, ".gitignore"), "utf8")).toContain(".prompt-diff/");
      expect(await main(["init"], fresh.dir)).toBe(0);
      expect(out).toContain("Nothing to do");
    } finally {
      fresh.cleanup();
    }
  });
});
