import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execa } from "execa";

export async function git(
  args: readonly string[],
  opts: { cwd?: string; allowFail?: boolean } = {},
): Promise<{ stdout: string; stderr: string }> {
  try {
    const result = await execa("git", ["-c", "core.fsmonitor=false", ...args], {
      cwd: opts.cwd,
    });
    return { stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    if (opts.allowFail) {
      const e = error as { stdout?: string; stderr?: string };
      return { stdout: e?.stdout ?? "", stderr: e?.stderr ?? "" };
    }
    throw error;
  }
}

export function tmpDir(label: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `gtk-${label}-`));
}

/** Create a git repo with an initial commit on the given default branch. */
export async function makeRepo(
  dir: string,
  opts: { branch?: string } = {},
): Promise<string> {
  fs.mkdirSync(dir, { recursive: true });
  await git(["init", "-q", "-b", opts.branch ?? "main"], { cwd: dir });
  await git(["config", "user.email", "test@example.com"], { cwd: dir });
  await git(["config", "user.name", "Test"], { cwd: dir });
  await commitAll(dir, "initial commit", { "README.md": "test\n" });
  return dir;
}

/** Write files, stage everything and commit. */
export async function commitAll(
  repo: string,
  message: string,
  files: Record<string, string> = {},
): Promise<void> {
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(repo, name), content);
  }
  await git(["add", "-A"], { cwd: repo });
  await git(["commit", "-q", "-m", message], { cwd: repo });
}

export async function makeBareRemote(parentDir: string, name = "remote.git"): Promise<string> {
  const remote = path.join(parentDir, name);
  fs.mkdirSync(remote, { recursive: true });
  await git(["init", "-q", "--bare", "-b", "main", remote]);
  return remote;
}

/**
 * Create one staged, one unstaged-modified and one untracked file.
 * Returns the expected porcelainCounts triple.
 */
export async function makeDirty(
  repo: string,
): Promise<{ staged: number; unstaged: number; untracked: number }> {
  fs.writeFileSync(path.join(repo, "staged.txt"), "staged\n");
  await git(["add", "staged.txt"], { cwd: repo });
  fs.writeFileSync(path.join(repo, "README.md"), "modified\n");
  fs.writeFileSync(path.join(repo, "untracked.txt"), "untracked\n");
  return { staged: 1, unstaged: 1, untracked: 1 };
}
