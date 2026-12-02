# Security policy

## Supported versions

Only the latest released minor version receives security fixes (currently 0.1.x).

## Reporting a vulnerability

Please do **not** open a public issue. Use GitHub's private vulnerability reporting ("Security" tab → "Report a vulnerability") on this repository, or contact the maintainer at hello@vexlari.tech. Include steps to reproduce and the impact. We aim to acknowledge reports within 7 days.

## Threat model and data handling

- **API keys** are read only from environment variables. Config files that contain key-like fields are rejected.
- **Where keys can be sent**: a config controls provider endpoints, so prompt-diff restricts it. `baseUrl` must be https on an allowlisted host (`api.openai.com`, `api.anthropic.com`, plus hosts given via `--allow-host` or `PROMPT_DIFF_ALLOWED_HOSTS`); `apiKeyEnv` must match `^[A-Z0-9_]*_API_KEY$`; and `run --base` loads the config from the base ref so a pull request cannot redirect keys for its own run.
- **GitHub Actions**: use the `pull_request` trigger. Do not combine secrets with untrusted PR code (for example `pull_request_target` plus checking out the PR head). Grant only `contents: read` and `pull-requests: write`.
- **Git access** uses `execFile` (no shell) and validates refs, rejecting option-like values and revision ranges.
- **Cache and reports** are plain JSON/Markdown on disk under `.prompt-diff/`. They contain prompts and model outputs, so treat them like the inputs you test with.
- No telemetry. The only network calls go to the providers you configure and, for `comment`, the GitHub API.
