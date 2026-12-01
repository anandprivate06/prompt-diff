import { readFile } from "node:fs/promises";
import type { FetchLike } from "./providers/http.js";
import { REPORT_MARKER } from "./report.js";

export interface CommentTarget {
  /** `owner/repo` */
  repo: string;
  pr: number;
  token: string;
  /** Default `https://api.github.com` (set GITHUB_API_URL for GHES). */
  apiUrl?: string;
}

const MAX_COMMENT = 65_000;

/**
 * Create the report comment on a PR, or update the previous prompt-diff
 * comment (found by the hidden marker) so PRs don't collect one comment per push.
 * Needs a token with `pull-requests: write` (or `issues: write`).
 */
export async function upsertPrComment(
  target: CommentTarget,
  body: string,
  fetchFn: FetchLike = globalThis.fetch as FetchLike,
): Promise<{ action: "created" | "updated"; id: number }> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(target.repo)) throw new Error(`invalid repo "${target.repo}"`);
  if (!Number.isInteger(target.pr) || target.pr <= 0) throw new Error(`invalid PR number ${target.pr}`);
  const api = (target.apiUrl ?? "https://api.github.com").replace(/\/+$/, "");
  const headers = {
    authorization: `Bearer ${target.token}`,
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "content-type": "application/json",
    "user-agent": "prompt-diff",
  };
  const text = body.includes(REPORT_MARKER) ? body : `${REPORT_MARKER}\n${body}`;
  const finalBody = text.length > MAX_COMMENT ? `${text.slice(0, MAX_COMMENT)}\n\n_(truncated)_` : text;

  let existing: number | undefined;
  for (let page = 1; page <= 20 && existing === undefined; page++) {
    const res = await fetchFn(`${api}/repos/${target.repo}/issues/${target.pr}/comments?per_page=100&page=${page}`, { headers });
    if (!res.ok) throw new Error(`listing comments failed: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    const comments = (await res.json()) as { id: number; body?: string }[];
    existing = comments.find((c) => c.body?.includes(REPORT_MARKER))?.id;
    if (comments.length < 100) break;
  }
  const url =
    existing !== undefined
      ? `${api}/repos/${target.repo}/issues/comments/${existing}`
      : `${api}/repos/${target.repo}/issues/${target.pr}/comments`;
  const res = await fetchFn(url, {
    method: existing !== undefined ? "PATCH" : "POST",
    headers,
    body: JSON.stringify({ body: finalBody }),
  });
  if (!res.ok) throw new Error(`posting comment failed: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  const json = (await res.json()) as { id: number };
  return { action: existing !== undefined ? "updated" : "created", id: json.id };
}

/** Read the PR number from the Actions event payload. */
export async function prNumberFromEvent(eventPath: string | undefined): Promise<number | undefined> {
  if (!eventPath) return undefined;
  try {
    const ev = JSON.parse(await readFile(eventPath, "utf8")) as { pull_request?: { number?: number }; number?: number };
    return ev.pull_request?.number ?? ev.number;
  } catch {
    return undefined;
  }
}
