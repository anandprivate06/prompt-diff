import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileP = promisify(execFile);

export class GitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GitError";
  }
}

/**
 * Accept plain ref names, SHAs and `~N`/`^N` suffixes (e.g. `origin/main`, `HEAD~1`).
 * Reject anything that could be parsed as an option or a revision range.
 */
export function validateRef(ref: string): string {
  if (!/^[A-Za-z0-9_][\w./@{}-]*([~^]\d*)*$/.test(ref) || ref.includes("..")) {
    throw new GitError(`invalid git ref: ${JSON.stringify(ref)}`);
  }
  return ref;
}

async function git(cwd: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await execFileP("git", args, { cwd, maxBuffer: 64 * 1024 * 1024, encoding: "utf8" });
    return stdout;
  } catch (err) {
    const e = err as { stderr?: string; message: string };
    throw new GitError(`git ${args[0]} failed: ${(e.stderr || e.message).trim()}`);
  }
}

export async function repoRoot(cwd: string): Promise<string> {
  return (await git(cwd, ["rev-parse", "--show-toplevel"])).trim();
}

export async function resolveRef(cwd: string, ref: string): Promise<string> {
  validateRef(ref);
  return (await git(cwd, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`])).trim();
}

/** List files under `dir` (repo-relative) at `ref`. Returns [] if the directory does not exist at that ref. */
export async function listFilesAtRef(cwd: string, ref: string, dir: string): Promise<string[]> {
  validateRef(ref);
  const out = await git(cwd, ["ls-tree", "-r", "--name-only", "-z", "--end-of-options", ref, "--", dir]);
  return out.split("\0").filter(Boolean);
}

/** `git show <ref>:<path>` */
export async function showFile(cwd: string, ref: string, path: string): Promise<string> {
  validateRef(ref);
  return git(cwd, ["show", `${ref}:${path}`]);
}
