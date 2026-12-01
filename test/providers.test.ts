import { describe, expect, it } from "vitest";
import { AnthropicProvider } from "../src/providers/anthropic.js";
import { type FetchLike, ProviderError, postJson } from "../src/providers/http.js";
import { MockProvider, parseMockFixtures } from "../src/providers/mock.js";
import { OpenAICompatibleProvider } from "../src/providers/openai.js";
import type { CompletionRequest } from "../src/types.js";

const req: CompletionRequest = {
  model: "m",
  params: { temperature: 0 },
  messages: [
    { role: "system", content: "sys" },
    { role: "user", content: "hello" },
  ],
  meta: { promptName: "p", caseName: "c", side: "head" },
};

function fakeFetch(responses: { status: number; body: unknown }[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn: FetchLike = async (url, init) => {
    calls.push({ url, init: init ?? {} });
    const r = responses.shift();
    if (!r) throw new Error("no more responses");
    return new Response(JSON.stringify(r.body), { status: r.status });
  };
  return { fn, calls };
}

const noSleep = { sleep: async () => {} };

describe("OpenAI-compatible provider", () => {
  it("sends chat completions and maps usage", async () => {
    const f = fakeFetch([
      { status: 200, body: { model: "m-2024", choices: [{ message: { content: "hi!" } }], usage: { prompt_tokens: 5, completion_tokens: 2 } } },
    ]);
    const p = new OpenAICompatibleProvider("groq", { baseUrl: "https://example.test/v1/" }, { OPENAI_API_KEY: "sk-test" }, { fetch: f.fn });
    const out = await p.complete(req);
    expect(out).toEqual({ text: "hi!", model: "m-2024", usage: { inputTokens: 5, outputTokens: 2 } });
    expect(f.calls[0]?.url).toBe("https://example.test/v1/chat/completions");
    const headers = f.calls[0]?.init.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer sk-test");
    const body = JSON.parse(String(f.calls[0]?.init.body));
    expect(body).toMatchObject({ model: "m", temperature: 0, stream: false, messages: req.messages });
  });

  it("supports keyless endpoints and custom key env names", async () => {
    const f = fakeFetch([{ status: 200, body: { choices: [{ message: { content: "x" } }] } }]);
    const p = new OpenAICompatibleProvider("local", { apiKeyEnv: "" }, {}, { fetch: f.fn });
    await p.complete(req);
    expect((f.calls[0]?.init.headers as Record<string, string>).authorization).toBeUndefined();
    const p2 = new OpenAICompatibleProvider("x", { apiKeyEnv: "MY_KEY" }, {}, { fetch: f.fn });
    await expect(p2.complete(req)).rejects.toThrow(/MY_KEY/);
  });

  it("retries 429/5xx then succeeds; does not retry 400", async () => {
    const f = fakeFetch([
      { status: 429, body: { error: "slow down" } },
      { status: 503, body: {} },
      { status: 200, body: { choices: [{ message: { content: "ok" } }] } },
    ]);
    const p = new OpenAICompatibleProvider("o", {}, { OPENAI_API_KEY: "k" }, { fetch: f.fn, ...noSleep });
    expect((await p.complete(req)).text).toBe("ok");
    expect(f.calls).toHaveLength(3);

    const g = fakeFetch([{ status: 400, body: { error: "bad" } }]);
    const p2 = new OpenAICompatibleProvider("o", {}, { OPENAI_API_KEY: "k" }, { fetch: g.fn, ...noSleep });
    await expect(p2.complete(req)).rejects.toMatchObject({ status: 400 });
    expect(g.calls).toHaveLength(1);
  });

  it("errors when the response shape is wrong", async () => {
    const f = fakeFetch([{ status: 200, body: { choices: [] } }]);
    const p = new OpenAICompatibleProvider("o", {}, { OPENAI_API_KEY: "k" }, { fetch: f.fn });
    await expect(p.complete(req)).rejects.toThrow(ProviderError);
  });
});

describe("Anthropic provider", () => {
  it("moves system messages to the system field and maps usage", async () => {
    const f = fakeFetch([
      {
        status: 200,
        body: { model: "c", content: [{ type: "text", text: "a" }, { type: "tool_use" }, { type: "text", text: "b" }], usage: { input_tokens: 7, output_tokens: 3 } },
      },
    ]);
    const p = new AnthropicProvider("anthropic", {}, { ANTHROPIC_API_KEY: "ak" }, { fetch: f.fn });
    const out = await p.complete(req);
    expect(out).toEqual({ text: "ab", model: "c", usage: { inputTokens: 7, outputTokens: 3 } });
    expect(f.calls[0]?.url).toBe("https://api.anthropic.com/v1/messages");
    const headers = f.calls[0]?.init.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe("ak");
    expect(headers["anthropic-version"]).toBe("2023-06-01");
    const body = JSON.parse(String(f.calls[0]?.init.body));
    expect(body.system).toBe("sys");
    expect(body.max_tokens).toBe(1024);
    expect(body.messages).toEqual([{ role: "user", content: "hello" }]);
  });

  it("requires the key env var", async () => {
    await expect(new AnthropicProvider("a", {}, {}).complete(req)).rejects.toThrow(/ANTHROPIC_API_KEY/);
  });
});

describe("postJson", () => {
  it("wraps network errors and gives up after retries", async () => {
    let n = 0;
    const fetch: FetchLike = async () => {
      n++;
      throw new Error("ECONNREFUSED");
    };
    await expect(postJson("https://x.test/a?key=secret", {}, {}, { fetch, maxRetries: 1, ...noSleep })).rejects.toThrow(
      /x\.test\/a\?…/,
    );
    expect(n).toBe(2);
  });
});

describe("mock provider", () => {
  const fixtures = parseMockFixtures(`
responses:
  - match: { prompt: p, case: c, side: base }
    output: base answer
  - match: { contains: hello, side: head }
    output: head answer
    usage: { inputTokens: 1, outputTokens: 2 }
  - match: { regex: "^RUBRIC" }
    output: '{"pass": true}'
default: error
`);

  it("matches in order on prompt, case, side, contains", async () => {
    const m = new MockProvider("mock", fixtures);
    expect((await m.complete({ ...req, meta: { ...req.meta, side: "base" } })).text).toBe("base answer");
    const head = await m.complete(req);
    expect(head).toEqual({ text: "head answer", model: "m", usage: { inputTokens: 1, outputTokens: 2 } });
    expect(m.calls).toHaveLength(2);
  });

  it("errors on no match by default, echoes or returns literal when configured", async () => {
    const other = { ...req, messages: [{ role: "user" as const, content: "zzz" }] };
    await expect(new MockProvider("mock", fixtures).complete(other)).rejects.toThrow(/no fixture/);
    const echo = new MockProvider("mock", { responses: [], default: "echo" });
    const r = await echo.complete(other);
    expect(r.text).toBe("zzz");
    expect(r.usage).toEqual({ inputTokens: 1, outputTokens: 1 });
    expect((await new MockProvider("m", { responses: [], default: "fixed" }).complete(other)).text).toBe("fixed");
  });

  it("validates fixture files", () => {
    expect(() => parseMockFixtures("- a")).toThrow();
    expect(() => parseMockFixtures("responses: [{ match: {} }]")).toThrow(/output/);
  });
});
