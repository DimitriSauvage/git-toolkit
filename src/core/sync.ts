import chalk from "chalk";
import { runGit, tryGit } from "./git.js";
import { currentBranch, defaultBranch, isDirty, branchExists } from "./git.js";

export interface SyncOutcome {
  ok: boolean;
  deletedBranches: string[];
  branchDeletedRemotely: boolean;
  switchedToDefault: boolean;
  pullFailed: boolean;
  pullSkippedNoUpstream: boolean;
  error?: string;
}

export async function syncRepository(
  repoPath: string,
  opts?: {
    onProgress?: (msg: string) => void;
  },
): Promise<SyncOutcome> {
  const onProgress = (msg: string) => opts?.onProgress?.(msg);
  const git = (args: readonly string[]) => runGit(args, { cwd: repoPath });
  const soft = (args: readonly string[]) => tryGit(args, { cwd: repoPath });

  const outcome: SyncOutcome = {
    ok: true,
    deletedBranches: [],
    branchDeletedRemotely: false,
    switchedToDefault: false,
    pullFailed: false,
    pullSkippedNoUpstream: false,
  };

  // 1. Fetch and prune dead remote-tracking branches
  onProgress("Fetching and pruning...");
  await git(["fetch", "origin", "--prune"]);

  // 2. Determine default branch
  const def = await defaultBranch(repoPath);
  if (!def) {
    outcome.ok = false;
    outcome.error = "Could not determine default branch (neither main nor master found).";
    return outcome;
  }

  // 3. Current branch deleted remotely?
  const branch = await currentBranch(repoPath);
  if (branch) {
    const lsRemote = await soft(["ls-remote", "--heads", "origin", branch]);
    const existsRemotely = lsRemote !== null && lsRemote.length > 0;
    if (!existsRemotely && branch !== def) {
      outcome.branchDeletedRemotely = true;
      if (await isDirty(repoPath)) {
        outcome.ok = false;
        outcome.error = "uncommitted changes; commit or stash before sync";
        return outcome;
      }
      onProgress(`Current branch '${branch}' no longer exists remotely. Switching to '${def}'...`);
      await git(["checkout", def]);
      outcome.switchedToDefault = true;
    }
  }

  // 4. Pull on the branch we ended up on
  const activeBranch = (await currentBranch(repoPath)) ?? def;
  const upstream = await soft(["rev-parse", "--abbrev-ref", "@{upstream}"]);
  const hasUpstream = upstream !== null && upstream.length > 0 && !upstream.includes("@{upstream}");
  if (hasUpstream) {
    onProgress(`Pulling latest changes into '${activeBranch}'...`);
    try {
      await git(["pull"]);
    } catch {
      outcome.pullFailed = true;
      onProgress(
        chalk.red(`Error: 'git pull' failed on '${activeBranch}'. Continuing with branch cleanup.`),
      );
    }
  } else {
    outcome.pullSkippedNoUpstream = true;
    onProgress(`Skipping pull: '${activeBranch}' has no upstream branch configured.`);
  }

  // 5. Prune stale local branches (locals not on remote anymore)
  const localBranches = ((await soft(["branch", "--format=%(refname:short)"])) ?? "")
    .split("\n")
    .map((b) => b.trim())
    .filter(Boolean);

  const remoteBranches = new Set(
    ((await soft(["branch", "-r", "--format=%(refname:short)"])) ?? "")
      .split("\n")
      .map((b) => b.trim().replace(/^origin\//, ""))
      .filter((b) => b.length > 0 && !b.includes("HEAD")),
  );

  for (const local of localBranches) {
    if (remoteBranches.has(local)) continue;
    if (local === def) continue;
    if (local === activeBranch) continue; // cannot delete the checked-out branch
    try {
      await git(["branch", "-D", local]);
      outcome.deletedBranches.push(local);
    } catch {
      // keep pruning the rest; deletion failures are non-fatal
    }
  }

  // 6. Final status
  if (outcome.pullFailed) {
    outcome.ok = false;
    outcome.error = `'git pull' failed on '${activeBranch}'`;
  }
  return outcome;
}
