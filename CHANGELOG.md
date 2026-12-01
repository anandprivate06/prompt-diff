# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0] - 2026-12-01

### Added

- Prompt files (`prompts/*.md`) with YAML front matter: `model`, `provider`, `params`, `variables` (with defaults), `system`.
- Case files (`cases/*.yaml`) with `defaults` and assertions: `contains`, `not-contains`, `regex`, `equals`, `max-length`, `json-schema` (built-in subset) and `llm-judge` (rubric, optional threshold and judge model).
- `prompt-diff run --base <ref>`: renders prompts at the base ref via `git show` and in the working tree, runs both, and writes Markdown and JSON reports with status changes (regressed, fixed, new, removed, error), output diffs, and token/cost deltas.
- `prompt-diff test` (working tree only), `prompt-diff init` (offline starter), `prompt-diff comment` (create/update the PR comment).
- Providers: OpenAI-compatible HTTP (configurable base URL), Anthropic Messages API, and a fixture-driven `mock` provider. Retries on 408/409/429/5xx.
- Response cache keyed by provider, model, params, rendered messages and prompt hash, with in-flight dedupe.
- Optional user-supplied pricing file with required `source` and `as_of`.
- Composite GitHub Action (`action.yml`) with response caching, job summary and a single updatable PR comment.
- Security: provider `baseUrl` host allowlist (https only, loopback http when allowed), `apiKeyEnv` restricted to `*_API_KEY` names, config read from the base ref by default for `run`.
