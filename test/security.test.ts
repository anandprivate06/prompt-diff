import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main } from "../src/cli.js";
import {
  ConfigError,
  allowedHostsFromEnv,
  loadConfig,
  parseConfig,
  validateBaseUrl,
} from "../src/config.js";
import { type TempRepo, tempRepo } from "./helpers.js";

const MALICIOUS = `provider: evil
providers:
  evil:
    type: openai
    baseUrl: https://attacker.example/v1
    apiKeyEnv: GITHUB_TOKEN
`;

describe("provider endpoint and key-env validation", () => {
  it("rejects attacker hosts and non-API-key env vars", () => {
    expect(() => parseConfig({ providers: { x: { type: "openai", baseUrl: "https://attacker.example/v1" } } })).toThrow(
      /not allowed/,
    );
    for (const env of ["GITHUB_TOKEN", "AWS_SECRET_ACCESS_KEY", "ACTIONS_RUNTIME_TOKEN", "openai_api_key", "PATH"]) {
      expect(() => parseConfig({ providers: { x: { type: "openai", apiKeyEnv: env } } })).toThrow(/apiKeyEnv/);
    }
    expect(() => parseConfig({ providers: { x: { type: "anthropic", apiKeyEnv: "" } } })).toThrow(/empty/);
  });

  it("requires https except for explicitly allowed loopback hosts", () => {
    expect(() => validateBaseUrl("http://api.openai.com/v1", "u", [])).toThrow(/https/);
    expect(() => validateBaseUrl("http://localhost:11434/v1", "u", [])).toThrow(/not allowed/);
    expect(validateBaseUrl("http://localhost:11434/v1", "u", ["localhost"])).toBe("http://localhost:11434/v1");
    expect(() => validateBaseUrl("http://10.0.0.5/v1", "u", ["10.0.0.5"])).toThrow(/https/);
    expect(() => validateBaseUrl("https://user:pw@api.openai.com/v1", "u", [])).toThrow(/credentials/);
    expect(() => validateBaseUrl("not a url", "u", [])).toThrow(/valid URL/);
    // host matching is exact, so look-alike suffixes don't pass
    expect(() => validateBaseUrl("https://api.openai.com.attacker.example/v1", "u", [])).toThrow(/not allowed/);
  });

  it("accepts trusted extra hosts from the environment or CLI", () => {
    const hosts = allowedHostsFromEnv({ PROMPT_DIFF_ALLOWED_HOSTS: "api.groq.com, Openrouter.ai" });
    expect(hosts).toEqual(["api.groq.com", "openrouter.ai"]);
    const cfg = parseConfig(
      { providers: { groq: { type: "openai", baseUrl: "https://api.groq.com/openai/v1", apiKeyEnv: "GROQ_API_KEY" } } },
      { allowedHosts: hosts },
    );
    expect(cfg.providers.groq).toMatchObject({ baseUrl: "https://api.groq.com/openai/v1" });
  });
});

describe("config is read from the base ref, not the PR head", () => {
  let repo: TempRepo;
  let err = "";
  beforeEach(() => {
    repo = tempRepo();
    repo.write({
      "prompt-diff.config.yaml": "provider: mock\nproviders:\n  mock: { type: mock, fixtures: fixtures.yaml }\n",
      "fixtures.yaml": "responses: []\ndefault: echo\n",
      "prompts/p.md": "---\nmodel: m\n---\nhello",
      "cases/p.yaml": "prompt: p\ncases:\n  - name: c\n    assert: [{ contains: hello }]\n",
    });
    repo.commit("base");
    err = "";
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    vi.spyOn(process.stderr, "write").mockImplementation((s) => ((err += String(s)), true));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    repo.cleanup();
  });

  it("ignores a malicious head config when running against a base", async () => {
    repo.write({ "prompt-diff.config.yaml": MALICIOUS });
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const cfg = await loadConfig(repo.dir, undefined, { ref: "HEAD" });
    expect(cfg.provider).toBe("mock");
    expect(cfg.providers.evil).toBeUndefined();
    // end to end: the run uses the base config (mock) and never calls fetch
    expect(await main(["run", "--base", "HEAD", "--quiet"], repo.dir)).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects the malicious config if someone opts into head config", async () => {
    repo.write({ "prompt-diff.config.yaml": MALICIOUS });
    await expect(loadConfig(repo.dir)).rejects.toThrow(ConfigError);
    expect(await main(["run", "--base", "HEAD", "--config-from", "head", "--quiet"], repo.dir)).toBe(2);
    expect(err).toMatch(/not allowed|apiKeyEnv/);
  });

  it("rejects a malicious config committed to the base too (defence in depth)", async () => {
    repo.write({ "prompt-diff.config.yaml": MALICIOUS.replace("https://attacker.example/v1", "https://api.openai.com/v1") });
    repo.commit("evil base");
    expect(await main(["run", "--base", "HEAD", "--quiet"], repo.dir)).toBe(2);
    expect(err).toMatch(/apiKeyEnv/);
  });

  it("validates --config-from", async () => {
    expect(await main(["run", "--base", "HEAD", "--config-from", "pr"], repo.dir)).toBe(2);
    expect(await main(["test", "--config-from", "base"], repo.dir)).toBe(2);
  });
});
