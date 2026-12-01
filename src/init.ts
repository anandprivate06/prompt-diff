import { access, appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** Starter files written by `prompt-diff init`. Uses the mock provider so it runs with no API key. */
export const STARTER_FILES: Record<string, string> = {
  "prompt-diff.config.yaml": `# prompt-diff configuration. See README for every option.
promptsDir: prompts
casesDir: cases
provider: mock            # switch to "openai" or "anthropic" (keys come from env vars)
providers:
  mock:
    type: mock
    fixtures: prompt-diff.fixtures.yaml
  # openai:
  #   type: openai
  #   baseUrl: https://api.openai.com/v1   # any OpenAI-compatible endpoint
  #   apiKeyEnv: OPENAI_API_KEY
  # anthropic:
  #   type: anthropic
  #   apiKeyEnv: ANTHROPIC_API_KEY
# pricing: pricing.yaml   # optional; you supply prices with source + as_of
cache:
  dir: .prompt-diff/cache
`,
  "prompts/summarize.md": `---
model: demo-model
params:
  temperature: 0
variables:
  text:
  style: one sentence
---
Summarize the following text in {{style}}.

{{text}}
`,
  "cases/summarize.yaml": `prompt: summarize
cases:
  - name: refund-email
    vars:
      text: "Hi, I was charged twice for order 1182. Please refund the duplicate charge."
    assert:
      - contains: refund
      - max-length: 200
      - not-contains: "As an AI"
`,
  "prompt-diff.fixtures.yaml": `# Canned responses for the mock provider (no network, no keys).
responses:
  - match: { contains: "three bullet points", case: refund-email }
    output: "- Charged twice for order 1182\\n- Duplicate charge on the card\\n- Wants the extra charge reversed"
  - match: { prompt: summarize, case: refund-email }
    output: "The customer was charged twice for order 1182 and asks for a refund of the duplicate charge."
default: echo
`,
};

export async function initProject(root: string, force = false): Promise<string[]> {
  const written: string[] = [];
  for (const [rel, content] of Object.entries(STARTER_FILES)) {
    const p = join(root, rel);
    if (!force) {
      try {
        await access(p);
        continue; // never overwrite existing files
      } catch {
        // does not exist
      }
    }
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, content);
    written.push(rel);
  }
  // Keep the cache and reports out of git.
  const gi = join(root, ".gitignore");
  const current = await readFile(gi, "utf8").catch(() => "");
  if (!current.split(/\r?\n/).some((l) => l.trim() === ".prompt-diff/" || l.trim() === ".prompt-diff")) {
    await appendFile(gi, `${current && !current.endsWith("\n") ? "\n" : ""}.prompt-diff/\n`);
    written.push(".gitignore (added .prompt-diff/)");
  }
  return written;
}
