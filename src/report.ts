import type { CaseResult, RunResult, SideResult } from "./runner.js";
import { unifiedDiff } from "./textdiff.js";
import type { Usage } from "./types.js";

export const REPORT_MARKER = "<!-- prompt-diff-report -->";
export const JSON_REPORT_VERSION = 1;

export interface Totals {
  usage: Usage;
  judgeUsage: Usage;
  /** Undefined when no pricing entry covered any call. */
  cost?: number;
  /** Number of results whose model had no pricing entry. */
  unpriced: number;
}

export interface Summary {
  total: number;
  regressed: number;
  fixed: number;
  stillFailing: number;
  passing: number;
  new: number;
  newFailing: number;
  removed: number;
  errors: number;
  outputChanged: number;
  promptsModified: number;
  promptsAdded: number;
  promptsRemoved: number;
  base?: Totals;
  head: Totals;
}

function totals(sides: (SideResult | undefined)[]): Totals {
  const t: Totals = { usage: { inputTokens: 0, outputTokens: 0 }, judgeUsage: { inputTokens: 0, outputTokens: 0 }, unpriced: 0 };
  for (const s of sides) {
    if (!s || s.error) continue;
    t.usage.inputTokens += s.usage.inputTokens;
    t.usage.outputTokens += s.usage.outputTokens;
    t.judgeUsage.inputTokens += s.judgeUsage.inputTokens;
    t.judgeUsage.outputTokens += s.judgeUsage.outputTokens;
    if (s.cost === undefined) t.unpriced++;
    else t.cost = (t.cost ?? 0) + s.cost;
  }
  return t;
}

export function summarize(r: RunResult): Summary {
  const count = (c: CaseResult["change"]) => r.cases.filter((x) => x.change === c).length;
  const statuses = Object.values(r.prompts).map((p) => p.status);
  return {
    total: r.cases.length,
    regressed: count("regressed"),
    fixed: count("fixed"),
    stillFailing: count("still-failing"),
    passing: count("passing"),
    new: count("new"),
    newFailing: r.cases.filter((x) => x.change === "new" && !x.head?.pass).length,
    removed: count("removed"),
    errors: count("error"),
    outputChanged: r.cases.filter((x) => x.outputChanged).length,
    promptsModified: statuses.filter((s) => s === "modified").length,
    promptsAdded: statuses.filter((s) => s === "added").length,
    promptsRemoved: statuses.filter((s) => s === "removed").length,
    base: r.base ? totals(r.cases.map((c) => c.base)) : undefined,
    head: totals(r.cases.map((c) => c.head)),
  };
}

export type FailOn = "regression" | "any" | "never";

/** Whether the run should fail CI. */
export function shouldFail(s: Summary, failOn: FailOn): boolean {
  if (failOn === "never") return false;
  if (failOn === "any") return s.regressed + s.stillFailing + s.newFailing + s.errors > 0;
  return s.regressed + s.newFailing + s.errors > 0;
}

export function toJsonReport(r: RunResult): object {
  return { version: JSON_REPORT_VERSION, summary: summarize(r), ...r };
}

// ---------- Markdown ----------

const ICON: Record<CaseResult["change"], string> = {
  regressed: "🔴 regressed",
  fixed: "🟢 fixed",
  "still-failing": "🟠 failing",
  passing: "✅ passing",
  new: "🆕 new",
  removed: "🗑️ removed",
  error: "⚠️ error",
};

function cell(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function fence(content: string, lang = ""): string {
  const longest = Math.max(2, ...[...content.matchAll(/`+/g)].map((m) => m[0].length));
  const f = "`".repeat(longest + 1);
  return `${f}${lang}\n${content}\n${f}`;
}

function fmtInt(n: number): string {
  return n.toLocaleString("en-US");
}

function fmtDelta(a: number, b: number, fmt: (n: number) => string): string {
  const d = b - a;
  const pct = a === 0 ? "" : ` (${d >= 0 ? "+" : ""}${((d / a) * 100).toFixed(1)}%)`;
  return `${d >= 0 ? "+" : "−"}${fmt(Math.abs(d))}${pct}`;
}

function fmtCost(n: number, currency: string): string {
  const digits = n !== 0 && Math.abs(n) < 0.01 ? 6 : 4;
  return `${n.toFixed(digits)} ${currency}`;
}

function passCell(s?: SideResult): string {
  if (!s) return "—";
  if (s.error) return "error";
  const ok = s.assertions.filter((a) => a.pass).length;
  return `${ok}/${s.assertions.length}`;
}

function tokens(s?: SideResult): number {
  return s && !s.error ? s.usage.inputTokens + s.usage.outputTokens : 0;
}

export interface MarkdownOptions {
  /** Truncate to this many characters (GitHub comments max out at 65,536). Default 60,000. */
  maxChars?: number;
  /** Include a diff for every case whose output changed, not only for status changes. Default true. */
  showAllDiffs?: boolean;
}

export function toMarkdown(r: RunResult, opts: MarkdownOptions = {}): string {
  const s = summarize(r);
  const maxChars = opts.maxChars ?? 60_000;
  const lines: string[] = [REPORT_MARKER, "## prompt-diff report", ""];
  if (r.base) lines.push(`Comparing working tree against \`${r.base.ref}\` (\`${r.base.sha.slice(0, 12)}\`).`, "");

  const headline: string[] = [];
  if (s.regressed) headline.push(`**${s.regressed} regressed**`);
  if (s.errors) headline.push(`**${s.errors} errored**`);
  if (s.newFailing) headline.push(`**${s.newFailing} new failing**`);
  if (s.fixed) headline.push(`${s.fixed} fixed`);
  if (s.stillFailing) headline.push(`${s.stillFailing} still failing`);
  headline.push(`${s.passing + (s.new - s.newFailing)} passing`);
  if (s.removed) headline.push(`${s.removed} removed`);
  lines.push(`${s.total} case(s): ${headline.join(", ")}. Output changed in ${s.outputChanged} case(s).`, "");
  if (r.base) {
    lines.push(
      `Prompts: ${s.promptsModified} modified, ${s.promptsAdded} added, ${s.promptsRemoved} removed.`,
      "",
    );
  }

  // Token / cost table
  const currency = r.pricing?.currency ?? "USD";
  lines.push("| | " + (r.base ? "base | head | delta |" : "head |"), r.base ? "|---|---:|---:|---:|" : "|---|---:|");
  const row = (label: string, get: (t: Totals) => number, fmt: (n: number) => string) => {
    if (r.base && s.base) lines.push(`| ${label} | ${fmt(get(s.base))} | ${fmt(get(s.head))} | ${fmtDelta(get(s.base), get(s.head), fmt)} |`);
    else lines.push(`| ${label} | ${fmt(get(s.head))} |`);
  };
  row("input tokens", (t) => t.usage.inputTokens, fmtInt);
  row("output tokens", (t) => t.usage.outputTokens, fmtInt);
  if (s.head.judgeUsage.inputTokens + (s.base?.judgeUsage.inputTokens ?? 0) > 0) {
    row("judge tokens", (t) => t.judgeUsage.inputTokens + t.judgeUsage.outputTokens, fmtInt);
  }
  if (r.pricing && (s.head.cost !== undefined || s.base?.cost !== undefined)) {
    row("est. cost", (t) => t.cost ?? 0, (n) => fmtCost(n, currency));
  }
  lines.push("");
  if (r.pricing) {
    const unpriced = s.head.unpriced + (s.base?.unpriced ?? 0);
    lines.push(
      `<sub>Cost is an estimate from your pricing file (source: ${cell(r.pricing.source)}, as of ${cell(r.pricing.as_of)}); ` +
        `prices change, check your vendor.${unpriced ? ` ${unpriced} result(s) used models with no pricing entry and are excluded.` : ""} Judge calls are not costed.</sub>`,
      "",
    );
  }

  // Case table
  lines.push(
    r.base ? "| status | prompt | case | base | head | Δ tokens |" : "| status | prompt | case | assertions | tokens |",
    r.base ? "|---|---|---|---:|---:|---:|" : "|---|---|---|---:|---:|",
  );
  const order: CaseResult["change"][] = ["regressed", "error", "new", "fixed", "still-failing", "removed", "passing"];
  const sorted = [...r.cases].sort((a, b) => order.indexOf(a.change) - order.indexOf(b.change));
  for (const c of sorted) {
    if (r.base) {
      const d = c.base && c.head ? tokens(c.head) - tokens(c.base) : 0;
      lines.push(
        `| ${ICON[c.change]}${c.outputChanged ? " ✏️" : ""} | ${cell(c.prompt)} | ${cell(c.case)} | ${passCell(c.base)} | ${passCell(c.head)} | ${d >= 0 ? "+" : "−"}${fmtInt(Math.abs(d))} |`,
      );
    } else {
      lines.push(`| ${ICON[c.change]} | ${cell(c.prompt)} | ${cell(c.case)} | ${passCell(c.head)} | ${fmtInt(tokens(c.head))} |`);
    }
  }
  lines.push("", "<sub>✏️ = output text changed. Assertion columns show passed/total.</sub>", "");

  // Details
  const detailed = sorted.filter(
    (c) => c.change !== "passing" || (opts.showAllDiffs !== false && c.outputChanged),
  );
  if (detailed.length) lines.push("### Details", "");
  const footer = "\n\n<sub>Generated by prompt-diff.</sub>\n";
  let truncated = 0;
  for (const c of detailed) {
    const block = caseDetails(c, Boolean(r.base));
    if (lines.join("\n").length + block.length + footer.length + 200 > maxChars) {
      truncated++;
      continue;
    }
    lines.push(block);
  }
  if (truncated) lines.push(`_${truncated} more case detail(s) omitted to fit the size limit; see the JSON report._`);
  return lines.join("\n") + footer;
}

function caseDetails(c: CaseResult, hasBase: boolean): string {
  const out: string[] = [];
  out.push(`<details${c.change === "regressed" || c.change === "error" ? " open" : ""}>`);
  out.push(`<summary>${ICON[c.change]}: <code>${escapeHtml(c.prompt)}</code> / <code>${escapeHtml(c.case)}</code></summary>`, "");
  for (const [label, side] of [
    ["base", c.base],
    ["head", c.head],
  ] as const) {
    if (side?.error) out.push(`**${label} error:** ${cell(side.error)}`, "");
  }
  // Assertion changes
  const baseA = c.base?.assertions ?? [];
  const headA = c.head?.assertions ?? [];
  const n = Math.max(baseA.length, headA.length);
  if (n) {
    out.push(hasBase ? "| assertion | base | head |" : "| assertion | result |", hasBase ? "|---|---|---|" : "|---|---|");
    for (let i = 0; i < n; i++) {
      const b = baseA[i];
      const h = headA[i];
      const label = h?.label ?? b?.label ?? "";
      const fmt = (a?: typeof h) => (!a ? "—" : a.pass ? "pass" : `**fail**${a.message ? `: ${cell(a.message)}` : ""}`);
      out.push(hasBase ? `| ${cell(label)} | ${fmt(b)} | ${fmt(h)} |` : `| ${cell(label)} | ${fmt(h)} |`);
    }
    out.push("");
  }
  if (c.base?.output !== undefined && c.head?.output !== undefined && c.outputChanged) {
    out.push("Output diff (base → head):", "", fence(truncate(unifiedDiff(c.base.output, c.head.output), 6000), "diff"), "");
  } else if (c.head?.output !== undefined) {
    out.push("Output:", "", fence(truncate(c.head.output, 3000)), "");
  }
  out.push("</details>", "");
  return out.join("\n");
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}\n… (${s.length - n} more characters)` : s;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
