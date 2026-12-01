# prompt-diff

**See what your prompt change actually does before you merge it.** prompt-diff runs your test cases against the prompts at a git base ref *and* in your working tree, then reports assertion pass/fail changes, output text diffs, and token/cost deltas side by side, locally or as a PR comment.

> Package name `prompt-diff`: npm name availability is `[to verify before publishing]`. Not yet published.

## Why

Prompts are code, but reviewing a prompt diff tells you almost nothing about how the *outputs* change. Typical eval tools score a single version. prompt-diff is built around the question a reviewer actually asks: **"what got better, what got worse, and what does it cost?"**

- Prompts and test cases are plain files in your repo, versioned and reviewed like code.
- The base version comes straight from git (`git show <ref>:<path>`), so there is nothing to upload or sync.
- Responses are cached by (prompt hash, inputs, model, params), so re-runs are cheap and deterministic.
- A mock provider reads canned fixtures, so tests and demos run offline with no keys.

## Install

```bash
npm install --save-dev prompt-diff   # requires Node.js >= 20
```

Until it is published, clone this repo and run `npm ci && npm run build && npm link`.

## 60-second quickstart

```bash
mkdir demo && cd demo && git init -q
npx prompt-diff init               # starter config, prompt, case and mock fixtures (no API key needed)
git add -A && git commit -qm "add prompts"

# change the prompt...
sed -i.bak 's/one sentence/three bullet points/' prompts/summarize.md && rm prompts/summarize.md.bak

npx prompt-diff run --base HEAD    # compare HEAD vs working tree
```

You get a Markdown report on stdout plus `.prompt-diff/report.md` and `.prompt-diff/report.json`. With the starter fixtures, the bullet-point version drops the word "refund", so the `refund-email` case shows as **regressed** with an output diff and the command exits `1`. Switch `provider:` to `openai` or `anthropic` (and set the key env var) to run the same thing against a real model.

For a fuller offline demo with a regression, a judge assertion and cost deltas, see [`examples/basic`](examples/basic).

## Files

### Prompts: `prompts/*.md`

Markdown with YAML front matter. The body is the user message; `{{name}}` placeholders are filled from case variables.

```markdown
---
model: gpt-4o-mini          # required (or set defaultModel in config)
provider: openai            # optional; defaults to the config's provider
params:                     # passed through to the API (temperature, max_tokens, ...)
  temperature: 0
variables:                  # list of required names, or a mapping name -> default
  ticket:
  tone: friendly
system: You are a {{tone}} support assistant.   # optional system message
---
Summarize this ticket in one sentence:

{{ticket}}
```

The prompt name is the file name without extension (`summarize` for `prompts/summarize.md`). Unknown placeholders and missing required variables are errors, so typos surface instead of silently sending `{{ticekt}}` to the model.

### Cases: `cases/*.yaml`

```yaml
prompt: summarize
defaults:                         # merged into every case (optional)
  vars: { tone: neutral }
  assert:
    - max-length: 300
cases:
  - name: double-charge
    vars:
      ticket: "I was charged twice for order 1182. Please refund the duplicate."
    assert:
      - contains: refund
        ignoreCase: true
      - not-contains: "As an AI"
      - regex: "order \\d+"
        flags: i
      - equals: "exact expected text"        # trimmed unless trim: false
      - json-schema:                          # output (or a single ```json fence) must validate
          type: object
          required: [category]
          properties: { category: { enum: [billing, shipping] } }
      - llm-judge: "The summary says the customer wants a refund."
      - llm-judge: { rubric: "Polite and concise", threshold: 0.7, model: some-judge-model }
```

Every assertion also accepts a long form: `{ type: contains, value: refund }`.

`llm-judge` sends the rubric and output to a judge model (config `judge.provider`/`judge.model`, else the prompt's own) and expects JSON `{"pass": bool, "score": 0..1, "reason": "..."}`. With `threshold`, `score` must also be at least that value. Judge calls are cached like any other call. The exact judge prompt is in `src/assertions.ts` (`judgeMessages`).

### Config: `prompt-diff.config.yaml` (optional)

```yaml
promptsDir: prompts
casesDir: cases
provider: openai               # default provider name
defaultModel: gpt-4o-mini      # used when a prompt omits model
providers:
  openai:    { type: openai, apiKeyEnv: OPENAI_API_KEY }        # baseUrl defaults to https://api.openai.com/v1
  anthropic: { type: anthropic, apiKeyEnv: ANTHROPIC_API_KEY }  # baseUrl defaults to https://api.anthropic.com
  groq:      { type: openai, baseUrl: https://api.groq.com/openai/v1, apiKeyEnv: GROQ_API_KEY }  # needs --allow-host api.groq.com
  local:     { type: openai, baseUrl: http://localhost:11434/v1, apiKeyEnv: "" }               # needs --allow-host localhost
  mock:      { type: mock, fixtures: prompt-diff.fixtures.yaml }
judge: { provider: openai, model: gpt-4o-mini }
pricing: pricing.yaml          # optional, see below
cache: { enabled: true, dir: .prompt-diff/cache }
concurrency: 4
timeoutMs: 120000
```

Built-in provider names `openai`, `anthropic` and `mock` work without a `providers:` entry. Keys are only ever read from env vars; putting a key in the config is an error.

**Provider safety rules** (because a config decides where your API key is sent):

- `baseUrl` must be `https://` on an allowed host. `api.openai.com` and `api.anthropic.com` are always allowed; add others with `--allow-host <host>` or `PROMPT_DIFF_ALLOWED_HOSTS=host1,host2`. These come from your command line or workflow, never from the config file. Plain `http://` is accepted only for loopback hosts you allow (local model servers).
- `apiKeyEnv` must match `^[A-Z0-9_]*_API_KEY$` (or be `""` for keyless OpenAI-compatible servers). Names like `GITHUB_TOKEN` are refused.
- `run --base` reads the config **from the base ref** by default (`--config-from base`), so a pull request cannot change providers, endpoints or key env vars for its own run. Only prompts and cases come from the working tree. Use `--config-from head` locally when you are changing the config yourself. A `--config` path outside the repo is read from disk.

### Mock fixtures

```yaml
responses:                                   # first match wins
  - match: { side: judge }                   # put judge fixtures first
    output: '{"pass": true, "score": 1}'
  - match: { prompt: summarize, case: double-charge, side: head }
    output: "- Charged twice ..."
    usage: { inputTokens: 120, outputTokens: 30 }   # optional; else estimated as chars/4
  - match: { contains: "in one sentence" }    # substring of the rendered messages
    output: "The customer wants a refund."
  - match: { regex: "translate .* to French", model: demo-model }
    output: "Bonjour"
default: error      # "error" (default), "echo" (return the user message) or literal text
```

### Pricing (optional)

prompt-diff ships **no prices**: they change often and differ by vendor. If you want cost estimates, supply them yourself with a source and date:

```yaml
source: https://your-vendor.example/pricing
as_of: "2026-12-01"
currency: USD
models:
  your-model: { input_per_mtok: 0.0, output_per_mtok: 0.0 }   # per 1M tokens; fill in current values
```

The report shows the source and date next to every cost figure. Models without an entry are counted and excluded from cost totals. Judge calls are reported as tokens, not costed.

## CLI reference

```
prompt-diff run --base <git-ref> [options]   Compare prompts at <git-ref> with the working tree
prompt-diff test [options]                   Run cases against the working tree only
prompt-diff init [--force]                   Write starter files (never overwrites without --force)
prompt-diff comment [--file <md>] [--pr <n>] [--repo owner/repo]   Post/update the PR comment
```

| Option | Meaning |
|---|---|
| `--base <ref>` | Branch, tag, SHA or `HEAD~N` to compare against (`run` only) |
| `--config <path>` | Config file (default `prompt-diff.config.yaml` at the repo root) |
| `--config-from base\|head` | Where the config is read from. Default `base` for `run`, `head` for `test` |
| `--allow-host <host>` | Allow an extra provider host (repeatable) |
| `--provider <name>` | Use this provider for every prompt in this run |
| `--filter <text>` | Only prompts whose name contains `text` |
| `--out-dir <dir>` | Report directory (default `.prompt-diff`) |
| `--no-cache` | Skip the response cache |
| `--fail-on regression\|any\|never` | `regression` (default for `run`): a case went pass→fail, a new case fails, or an error. `any` (default for `test`): any failing case |
| `--quiet` | Don't print the Markdown report |

Exit codes: `0` OK, `1` failing per `--fail-on`, `2` usage/config/git error.

Case statuses: `regressed` (base passed, head fails), `fixed`, `still-failing`, `passing`, `new` (prompt or case only in the working tree), `removed` (prompt deleted), `error` (render or provider error on the head side). Cases always come from the working tree and run against both prompt versions.

## GitHub Action

```yaml
# .github/workflows/prompt-diff.yml
name: prompt-diff
on: pull_request          # NOT pull_request_target
permissions:
  contents: read          # checkout + git show of the base ref
  pull-requests: write    # create/update the report comment
jobs:
  prompt-diff:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0  # the base commit must be available
      - uses: anandprivate06/prompt-diff@v0   # [TBD: repo path once published]
        with:
          fail-on: regression
          # allowed-hosts: api.groq.com
        env:
          OPENAI_API_KEY: ${{ secrets.OPENAI_API_KEY }}
```

The action builds prompt-diff, restores the response cache with `actions/cache`, runs `prompt-diff run --base <PR base SHA>`, writes the report to the job summary, and creates or updates a single PR comment (found by a hidden marker). Inputs: `base`, `working-directory`, `config`, `allowed-hosts`, `fail-on`, `comment`, `cache`, `github-token`, `node-version`. Outputs: `exit-code`, `report-path`.

Permissions and security:

- The comment needs `pull-requests: write`. PRs from forks get a read-only token and no secrets; the action then warns instead of failing, and real providers can't run. Use the mock provider or skip such PRs.
- **Don't use `pull_request_target`** (or anything else that gives PR code access to secrets) with untrusted PRs. prompt-diff adds defence in depth (base-ref config, host allowlist, `*_API_KEY` names only), but code from an untrusted PR running next to your secrets is unsafe whatever tool runs it.

## Programmatic API

```ts
import { loadConfig, run, toMarkdown, summarize } from "prompt-diff";

const config = await loadConfig(process.cwd(), undefined, { ref: "origin/main" });
const result = await run({ root: process.cwd(), config, base: "origin/main" });
console.log(summarize(result).regressed, toMarkdown(result));
```

You can pass your own `Provider` objects with `run({ providers: { name: myProvider } })`.

## Data handling

- prompt-diff sends rendered prompts and case inputs only to the providers you configure. There is no telemetry.
- Responses are cached in plain JSON under `.prompt-diff/cache` (`init` adds `.prompt-diff/` to `.gitignore`). Delete the directory to clear it. Don't put secrets in prompts or cases.
- Reports contain model outputs; the PR comment makes them visible to everyone who can read the PR.

## Limitations

- JSON Schema support is a built-in subset (type, properties, required, additionalProperties, items, enum, const, min/max length/items, minimum/maximum, pattern, anyOf/oneOf/allOf). No `$ref`, `format`, or `$defs`.
- Text-only chat completions: no tools/function calling, images or streaming.
- Line-level text diffs only; very large outputs fall back to a whole-replace diff.
- `llm-judge` depends on the judge model's JSON compliance and is non-deterministic unless cached.
- Model outputs vary between calls even at temperature 0, so the first uncached run of the base side can differ from what the base branch saw. The cache makes later runs stable.
- Token counts come from the provider's usage fields; the mock estimates them as characters/4.

## Roadmap

- Multiple samples per case with pass-rate thresholds
- More assertion types (similarity, `is-json`, custom JS functions)
- Tool/function-calling prompts and multi-turn cases
- Full JSON Schema via an optional validator
- Built-in providers for more native APIs (e.g. Gemini, Bedrock)
- HTML report

See [docs/good-first-issues.md](docs/good-first-issues.md) for well-scoped ways to help.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security reports: [SECURITY.md](SECURITY.md).

## License

Apache-2.0. Copyright 2026 Anand Mishra.
