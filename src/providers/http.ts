export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

export interface HttpOptions {
  fetch?: FetchLike;
  timeoutMs?: number;
  maxRetries?: number;
  /** For tests: replaces the backoff sleep. */
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** POST JSON with timeout and retry on 408/409/429/5xx and network errors. */
export async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  opts: HttpOptions = {},
): Promise<unknown> {
  const doFetch = opts.fetch ?? (globalThis.fetch as FetchLike);
  const maxRetries = opts.maxRetries ?? 2;
  const sleep = opts.sleep ?? defaultSleep;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0) await sleep(Math.min(8000, 500 * 2 ** (attempt - 1)));
    let res: Response;
    try {
      res = await doFetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 120_000),
      });
    } catch (err) {
      lastErr = new ProviderError(`request to ${redactUrl(url)} failed: ${(err as Error).message}`);
      continue;
    }
    const text = await res.text();
    if (res.ok) {
      try {
        return JSON.parse(text);
      } catch {
        throw new ProviderError(`invalid JSON response from ${redactUrl(url)}`, res.status);
      }
    }
    const err = new ProviderError(
      `HTTP ${res.status} from ${redactUrl(url)}: ${text.slice(0, 500)}`,
      res.status,
    );
    if (![408, 409, 429].includes(res.status) && res.status < 500) throw err;
    lastErr = err;
  }
  throw lastErr;
}

/** Strip query strings (some vendors put keys there) from URLs used in error messages. */
function redactUrl(url: string): string {
  const i = url.indexOf("?");
  return i === -1 ? url : `${url.slice(0, i)}?…`;
}

export function requireEnv(name: string, providerName: string, env: NodeJS.ProcessEnv): string {
  const v = env[name];
  if (!v) throw new ProviderError(`provider "${providerName}" needs env var ${name} (not set)`);
  return v;
}
