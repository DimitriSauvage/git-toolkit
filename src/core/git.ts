import fs from "node:fs";
import path from "node:path";
import { execa } from "execa";

export const DEFAULT_GIT_TIMEOUT_MS = 60_000;

export interface RunGitOptions {
  cwd: string;
  timeout?: number;
}

export class GitError extends Error {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | undefined;

  constructor(command: string, cause: unknown) {
    const e = cause as { message?: string; stdout?: string; stderr?: string; exitCode?: number };
    super(`git ${command} failed: ${e?.message ?? String(cause)}`);
    this.name = "GitError";
    this.stdout = e?.stdout ?? "";
    this.stderr = e?.stderr ?? "";
    this.exitCode = e?.exitCode;
  }
}

export async function runGit(
  args: readonly string[],
  opts: RunGitOptions,
): Promise<{ stdout: string; stderr: string }> {
  try {
    const result = await execa("git", ["-c", "core.fsmonitor=false", ...args], {
      cwd: opts.cwd,
      timeout: opts.timeout ?? DEFAULT_GIT_TIMEOUT_MS,
    });
    return { stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    throw new GitError(args.join(" "), error);
  }
}

export async function tryGit(
  args: readonly string[],
  opts: RunGitOptions,
): Promise<string | null> {
  try {
    const { stdout } = await runGit(args, opts);
    return stdout.trim();
  } catch {
    return null;
  }
}

export async function currentBranch(cwd: string): Promise<string | null> {
  const branch = await tryGit(["branch", "--show-current"], { cwd });
  return branch || null;
}

export async function defaultBranch(cwd: string): Promise<string | null> {
  const remoteHead = await tryGit(["symbolic-ref", "refs/remotes/origin/HEAD"], { cwd });
  if (remoteHead) {
    return remoteHead.replace(/^refs\/remotes\/origin\//, "").split("/").pop() ?? null;
  }
  if (await branchExists(cwd, "main")) return "main";
  if (await branchExists(cwd, "master")) return "master";
  return null;
}

export interface PorcelainCounts {
  staged: number;
  unstaged: number;
  untracked: number;
}

export async function porcelainCounts(cwd: string): Promise<PorcelainCounts> {
  // Raw stdout: tryGit()'s trim would eat the leading status column of the
  // first line (" M file" → "M file"), flipping unstaged to staged.
  let out: string;
  try {
    out = (await runGit(["status", "--porcelain"], { cwd })).stdout;
  } catch {
    return { staged: 0, unstaged: 0, untracked: 0 };
  }
  const counts: PorcelainCounts = { staged: 0, unstaged: 0, untracked: 0 };
  if (!out.trim()) return counts;
  for (const line of out.split("\n")) {
    if (line.length < 2) continue;
    const x = line[0]!;
    const y = line[1]!;
    if (x === "?" && y === "?") {
      counts.untracked++;
      continue;
    }
    if (x !== " " && x !== "?") counts.staged++;
    if (y !== " " && y !== "?") counts.unstaged++;
  }
  return counts;
}

export async function isDirty(cwd: string): Promise<boolean> {
  const { staged, unstaged, untracked } = await porcelainCounts(cwd);
  return staged + unstaged + untracked > 0;
}

export interface AheadBehind {
  ahead: number;
  behind: number;
  hasUpstream: boolean;
}

export async function aheadBehind(cwd: string): Promise<AheadBehind | null> {
  const out = await tryGit(["rev-list", "--left-right", "--count", "@{upstream}...HEAD"], { cwd });
  if (out === null) return null;
  const parts = out.split(/\s+/).filter(Boolean);
  const behind = Number(parts[0]);
  const ahead = Number(parts[1]);
  return {
    ahead: Number.isFinite(ahead) ? ahead : 0,
    behind: Number.isFinite(behind) ? behind : 0,
    hasUpstream: true,
  };
}

export type InProgressOp = "rebase" | "merge" | "cherry-pick" | "revert";

/**
 * Parse `git status --porcelain=v2 --branch` output for in-progress operation
 * headers (`# git.rebase`, `# git.merge`, `# git.cherry-pick`, `# git.revert`).
 *
 * NOTE (verified against git 2.54, 2026-12): plain `git status --porcelain=v2
 * --branch` does NOT currently emit those headers — they are reserved for
 * possible future use. This parser is forward-compatible; the reliable runtime
 * detection is `inProgressOperation()`, which checks git's state files.
 */
export function parseInProgressOp(statusV2Output: string): InProgressOp | null {
  const headerOps: Array<[RegExp, InProgressOp]> = [
    [/^# git\.rebase(?:\s|$)/, "rebase"],
    [/^# git\.merge(?:\s|$)/, "merge"],
    [/^# git\.cherry-pick(?:\s|$)/, "cherry-pick"],
    [/^# git\.revert(?:\s|$)/, "revert"],
  ];
  for (const line of statusV2Output.split(/\r?\n/)) {
    for (const [re, op] of headerOps) {
      if (re.test(line)) return op;
    }
  }
  return null;
}

function gitDir(cwd: string): string | null {
  const dotGit = path.join(cwd, ".git");
  try {
    const stat = fs.statSync(dotGit);
    if (stat.isDirectory()) return dotGit;
    const content = fs.readFileSync(dotGit, "utf8").trim();
    const match = content.match(/^gitdir:\s*(.+)$/m);
    return match ? path.resolve(cwd, match[1]!.trim()) : null;
  } catch {
    return null;
  }
}

const OP_STATE_FILES: Array<[string, InProgressOp]> = [
  ["rebase-merge", "rebase"],
  ["rebase-apply", "rebase"],
  ["MERGE_HEAD", "merge"],
  ["CHERRY_PICK_HEAD", "cherry-pick"],
  ["REVERT_HEAD", "revert"],
];

export async function inProgressOperation(cwd: string): Promise<InProgressOp | null> {
  const dir = gitDir(cwd);
  if (!dir) return null;
  for (const [file, op] of OP_STATE_FILES) {
    if (fs.existsSync(path.join(dir, file))) return op;
  }
  return null;
}

export async function lastCommitDate(cwd: string): Promise<Date | null> {
  const out = await tryGit(["log", "--all", "-1", "--format=%cI"], { cwd });
  if (!out) return null;
  const date = new Date(out);
  return Number.isNaN(date.getTime()) ? null : date;
}

export async function branchExists(cwd: string, branch: string): Promise<boolean> {
  const out = await tryGit(["show-ref", "--verify", `refs/heads/${branch}`], { cwd });
  return out !== null && out.length > 0;
}
