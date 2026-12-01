#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadConfig } from "./config.js";
import { repoRoot } from "./git.js";
import { initProject } from "./init.js";
import { type FailOn, shouldFail, summarize, toJsonReport, toMarkdown } from "./report.js";
import { run } from "./runner.js";

const HELP = `prompt-diff: git-friendly prompt regression testing

Usage:
  prompt-diff run --base <git-ref> [options]   Compare prompts at <git-ref> with the working tree
  prompt-diff test [options]                   Run cases against the working tree only
  prompt-diff init [--force]                   Write a starter config, prompt, case and mock fixtures
  prompt-diff --help | --version

Options (run/test):
  --base <ref>          Git ref to compare against (run only; e.g. origin/main, HEAD~1)
  --config <path>       Config file (default: prompt-diff.config.yaml in the repo root)
  --provider <name>     Override the default provider for this run
  --filter <text>       Only run prompts whose name contains <text>
  --out-dir <dir>       Where to write report.md and report.json (default: .prompt-diff)
  --no-cache            Do not read or write the response cache
  --fail-on <mode>      regression (default) | any | never
  --quiet               Do not print the Markdown report to stdout

Exit codes: 0 ok, 1 failing per --fail-on, 2 usage or configuration error.
Keys are read from env vars named in the config (e.g. OPENAI_API_KEY, ANTHROPIC_API_KEY).
`;

function version(): string {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
  return pkg.version;
}

export async function main(argv: string[], cwd = process.cwd()): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        base: { type: "string" },
        config: { type: "string" },
        provider: { type: "string" },
        filter: { type: "string" },
        "out-dir": { type: "string" },
        "no-cache": { type: "boolean" },
        "fail-on": { type: "string" },
        quiet: { type: "boolean" },
        force: { type: "boolean" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
      },
    });
  } catch (err) {
    process.stderr.write(`${(err as Error).message}\n\n${HELP}`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.version) {
    process.stdout.write(`${version()}\n`);
    return 0;
  }
  const cmd = positionals[0];
  if (values.help || !cmd) {
    process.stdout.write(HELP);
    return values.help ? 0 : 2;
  }

  try {
    if (cmd === "init") {
      const written = await initProject(cwd, Boolean(values.force));
      process.stdout.write(
        written.length
          ? `Wrote:\n${written.map((w) => `  ${w}`).join("\n")}\nNext: commit, edit prompts/summarize.md, then run \`prompt-diff run --base HEAD\`.\n`
          : "Nothing to do: starter files already exist (use --force to overwrite).\n",
      );
      return 0;
    }
    if (cmd !== "run" && cmd !== "test") {
      process.stderr.write(`unknown command "${cmd}"\n\n${HELP}`);
      return 2;
    }
    if (cmd === "run" && !values.base) {
      process.stderr.write("run requires --base <git-ref> (use `prompt-diff test` to run without a base)\n");
      return 2;
    }
    const failOn = (values["fail-on"] ?? (cmd === "test" ? "any" : "regression")) as FailOn;
    if (!["regression", "any", "never"].includes(failOn)) {
      process.stderr.write(`--fail-on must be regression, any or never\n`);
      return 2;
    }
    const root = await repoRoot(cwd).catch(() => cwd);
    const config = await loadConfig(root, values.config);
    const result = await run({
      root,
      config,
      base: cmd === "run" ? values.base : undefined,
      provider: values.provider,
      filter: values.filter,
      noCache: Boolean(values["no-cache"]),
      onProgress: (d, t) => {
        if (process.stderr.isTTY) process.stderr.write(`\r${d}/${t} cases`);
      },
    });
    if (process.stderr.isTTY) process.stderr.write("\r");
    const outDir = values["out-dir"] ?? ".prompt-diff";
    const outAbs = isAbsolute(outDir) ? outDir : join(root, outDir);
    const md = toMarkdown(result);
    await mkdir(outAbs, { recursive: true });
    await writeFile(join(outAbs, "report.md"), md);
    const jsonPath = join(outAbs, "report.json");
    await mkdir(dirname(jsonPath), { recursive: true });
    await writeFile(jsonPath, `${JSON.stringify(toJsonReport(result), null, 2)}\n`);
    if (!values.quiet) process.stdout.write(md);
    const s = summarize(result);
    process.stderr.write(
      `prompt-diff: ${s.total} cases, ${s.regressed} regressed, ${s.fixed} fixed, ${s.errors} errors ` +
        `(cache ${result.cache.hits} hit / ${result.cache.misses} miss). Reports in ${outDir}/\n`,
    );
    return shouldFail(s, failOn) ? 1 : 0;
  } catch (err) {
    process.stderr.write(`prompt-diff: ${(err as Error).message}\n`);
    return 2;
  }
}

function isEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntrypoint()) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
