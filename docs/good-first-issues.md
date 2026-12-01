# Good first issues

Each item is scoped to be doable in a day or two without deep knowledge of the codebase. Comment on the matching GitHub issue (or open one, copying the text below) before you start so work isn't duplicated. All tests must stay offline.

---

### 1. `starts-with` and `ends-with` assertions

**Context:** People often want to check that output starts with a heading or ends with a sign-off, and writing a regex for it is clumsy.
**Acceptance criteria:**
- `- starts-with: "Summary:"` and `- ends-with: "Thanks"` work in short and long form, with an optional `ignoreCase`.
- Labels appear correctly in the report.
- Unit tests cover pass, fail and `ignoreCase`.
**Pointers:** `src/types.ts` (`Assertion`), `src/cases.ts` (`parseAssertion`), `src/assertions.ts` (`evaluateAssertion`, `assertionLabel`), `test/assertions.test.ts`.

### 2. `min-length` assertion

**Context:** `max-length` exists but there is no lower bound, so an empty or truncated output can pass.
**Acceptance criteria:** `- min-length: 20` counts code points like `max-length`, rejects negative or non-integer values, and has tests.
**Pointers:** same files as issue 1.

### 3. `--format json` for `test` to print the JSON report to stdout

**Context:** Scripts currently read `.prompt-diff/report.json`; piping would be easier.
**Acceptance criteria:** `prompt-diff test --format json` prints the same JSON as the report file and nothing else on stdout; `--format markdown` (default) keeps current behaviour. Tests in `test/run.e2e.test.ts`.
**Pointers:** `src/cli.ts`, `src/report.ts` (`toJsonReport`).

### 4. Show per-case latency in the JSON report

**Context:** Prompt changes can make responses slower; latency is not recorded today.
**Acceptance criteria:** `SideResult` gains `latencyMs` (0 for cache hits, and a `cached: true` flag already exists). The Markdown table is unchanged. Test with a mock provider that awaits a short timer.
**Pointers:** `src/runner.ts` (`runSide`), `src/types.ts`.

### 5. `--filter` should also match case names

**Context:** `--filter` only matches prompt names. Debugging one failing case means running all its siblings.
**Acceptance criteria:** add `--case <text>` that filters by case name (substring); can combine with `--filter`. Documented in README CLI table and `--help`.
**Pointers:** `src/cli.ts`, `src/runner.ts` (`RunOptions.filter`).

### 6. Validate unknown front-matter keys

**Context:** A typo like `parms:` is silently ignored.
**Acceptance criteria:** unknown top-level front-matter keys produce a warning on stderr (not an error), listing the file and key. Tests capture stderr.
**Pointers:** `src/prompt.ts` (`parsePrompt`).

### 7. `prompt-diff cache clear` and `cache stats`

**Context:** Users currently delete `.prompt-diff/cache` by hand.
**Acceptance criteria:** `cache stats` prints entry count and total size; `cache clear` removes the cache dir from config (refuses paths outside the repo). Tests use a temp dir.
**Pointers:** `src/cache.ts`, `src/cli.ts`, `src/config.ts` (`cache.dir`).

### 8. JSON Schema: `$ref` to local `$defs`

**Context:** The built-in validator doesn't support `$ref`, which makes larger schemas repetitive.
**Acceptance criteria:** support `$ref: "#/$defs/name"` (local refs only, with cycle protection). Remote refs stay unsupported and produce a clear error. Tests for nested refs and cycles.
**Pointers:** `src/jsonschema.ts`, `test/assertions.test.ts`; update the Limitations section of the README.

### 9. Collapse unchanged passing cases in the Markdown report

**Context:** Large suites make the case table long; reviewers mostly care about changes.
**Acceptance criteria:** when there are more than 20 cases, rows with status `passing` and no output change are grouped into a single `<details>` block with a count. Snapshot-style test on `toMarkdown`.
**Pointers:** `src/report.ts` (`toMarkdown`).

### 10. Word-level diff for single-line outputs

**Context:** For one-line outputs the line diff shows the whole line removed and added.
**Acceptance criteria:** when both outputs are a single line, render a word-level diff (e.g. `[-old-]{+new+}`) instead of the line diff. Unit tests in `test/misc.test.ts`.
**Pointers:** `src/textdiff.ts`, `src/report.ts` (`caseDetails`).

### 11. Example: OpenAI-compatible local server

**Context:** The README mentions local servers but there's no worked example.
**Acceptance criteria:** `examples/local-server/` with a config using `baseUrl: http://localhost:11434/v1`, `apiKeyEnv: ""`, and a README showing `--allow-host localhost`. No new code required.
**Pointers:** `examples/basic/`, README "Config" section.

### 12. Better error when the base ref is missing in a shallow clone

**Context:** In CI with the default `fetch-depth: 1`, the base SHA is missing and git's error is cryptic.
**Acceptance criteria:** when `resolveRef` fails and `git rev-parse --is-shallow-repository` is `true`, the message suggests `fetch-depth: 0`. Test with a shallow clone of a temp repo.
**Pointers:** `src/git.ts` (`resolveRef`), `test/helpers.ts`.

### 13. Judge verdict reason in the case table

**Context:** For `llm-judge` failures you have to expand details to see why.
**Acceptance criteria:** in the details assertion table, the judge `reason` is shown (already in `message`) and truncated to 120 characters with an ellipsis. Test on `toMarkdown`.
**Pointers:** `src/report.ts`, `src/runner.ts` (judge function).

### 14. Support `.yml` and `.json` case files consistently in docs and tests

**Context:** `.yml` files are loaded but not tested; JSON case files are not supported.
**Acceptance criteria:** add `.json` case-file support (JSON is valid YAML, so mainly the file filter), plus tests for `.yml` and `.json`.
**Pointers:** `src/runner.ts` (`isCaseFile`), `test/run.e2e.test.ts`.
