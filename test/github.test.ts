import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { prNumberFromEvent, upsertPrComment } from "../src/github.js";
import type { FetchLike } from "../src/providers/http.js";
import { REPORT_MARKER } from "../src/report.js";

function fakeGitHub(existing: { id: number; body: string }[]) {
  const calls: { url: string; method: string; body?: string }[] = [];
  const fetch: FetchLike = async (url, init) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body as string | undefined });
    if (method === "GET") return new Response(JSON.stringify(existing), { status: 200 });
    return new Response(JSON.stringify({ id: method === "PATCH" ? 7 : 99 }), { status: method === "PATCH" ? 200 : 201 });
  };
  return { fetch, calls };
}

const target = { repo: "octo/repo", pr: 12, token: "t0k" };

describe("upsertPrComment", () => {
  it("creates a comment when none has the marker", async () => {
    const gh = fakeGitHub([{ id: 1, body: "unrelated" }]);
    const res = await upsertPrComment(target, "hello", gh.fetch);
    expect(res).toEqual({ action: "created", id: 99 });
    expect(gh.calls[1]?.url).toBe("https://api.github.com/repos/octo/repo/issues/12/comments");
    expect(JSON.parse(gh.calls[1]?.body ?? "{}").body).toBe(`${REPORT_MARKER}\nhello`);
  });

  it("updates the existing marker comment", async () => {
    const gh = fakeGitHub([{ id: 7, body: `${REPORT_MARKER}\nold` }]);
    const res = await upsertPrComment({ ...target, apiUrl: "https://ghe.test/api/v3/" }, `${REPORT_MARKER}\nnew`, gh.fetch);
    expect(res.action).toBe("updated");
    expect(gh.calls[1]).toMatchObject({ method: "PATCH", url: "https://ghe.test/api/v3/repos/octo/repo/issues/comments/7" });
  });

  it("validates inputs and surfaces HTTP errors", async () => {
    const gh = fakeGitHub([]);
    await expect(upsertPrComment({ ...target, repo: "bad repo" }, "x", gh.fetch)).rejects.toThrow(/invalid repo/);
    await expect(upsertPrComment({ ...target, pr: 0 }, "x", gh.fetch)).rejects.toThrow(/invalid PR/);
    const denied: FetchLike = async () => new Response("Resource not accessible by integration", { status: 403 });
    await expect(upsertPrComment(target, "x", denied)).rejects.toThrow(/HTTP 403/);
  });
});

describe("prNumberFromEvent", () => {
  it("reads pull_request.number from the event payload", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pd-ev-"));
    try {
      const p = join(dir, "event.json");
      writeFileSync(p, JSON.stringify({ pull_request: { number: 42 } }));
      expect(await prNumberFromEvent(p)).toBe(42);
      expect(await prNumberFromEvent(join(dir, "missing.json"))).toBeUndefined();
      expect(await prNumberFromEvent(undefined)).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
