# Contributing to prompt-diff

Thanks for helping! Bug reports, docs fixes and code are all welcome.

## Setup

```bash
git clone <your fork>
cd prompt-diff
npm ci
npm test          # vitest, offline (mock provider + temp git repos)
npm run lint      # eslint
npm run typecheck # tsc --noEmit, strict
npm run build     # emits dist/
```

Node.js 20 or newer and `git` on your PATH are required.

## Ground rules

- **Tests run offline.** No API keys or network calls in tests. Use the `MockProvider`, or pass a fake `fetch` to providers (see `test/providers.test.ts`).
- Keep runtime dependencies minimal. Today there is one (`yaml`). Discuss before adding another.
- Never read secrets from config files; keys come from env vars only.
- Changes to provider config handling must keep the safety rules in the README (host allowlist, `*_API_KEY` env names, base-ref config).
- Add or update tests for behaviour changes and update `CHANGELOG.md` under "Unreleased".

## Code map

| Path | What it does |
|---|---|
| `src/prompt.ts` | Front matter parsing and `{{var}}` rendering |
| `src/cases.ts` | Case file parsing and assertion syntax |
| `src/assertions.ts` | Assertion evaluation and the LLM-judge prompt |
| `src/jsonschema.ts` | Built-in JSON Schema subset |
| `src/providers/` | OpenAI-compatible, Anthropic and mock providers |
| `src/config.ts` | Config loading and validation |
| `src/runner.ts` | Loads both sides, runs cases, caching and dedupe |
| `src/report.ts` | Summary, Markdown and JSON reports |
| `src/github.ts` | PR comment create/update |
| `action.yml` | Composite GitHub Action |

## Commits and PRs

- Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:`, `test:`, `chore:`).
- Keep PRs focused; one logical change per PR.
- CI must pass (lint, typecheck, tests on Node 20 and 22).

Starter tasks: [docs/good-first-issues.md](docs/good-first-issues.md).

By contributing you agree that your contributions are licensed under Apache-2.0, and you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
