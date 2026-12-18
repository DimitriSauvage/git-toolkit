import chalk from "chalk";
import { mapParallel } from "../core/parallel.js";
import { runGit } from "../core/git.js";
import { workspaceFolder } from "../core/config.js";
import { discoverRepos, type RepoRef } from "../core/workspace.js";
import { createRepoProgress } from "../core/ui.js";
import { findBranchMatches } from "./branch-search.js";

export interface SwitchAllOptions {
  branch: string;
  concurrencyLimit: number;
  searchConcurrency: number;
}

export interface SwitchRepoResult {
  ok: boolean;
  message: string;
}

/**
 * Switch one repository to <targetBranch>, auto-stashing dirty worktrees.
 * The stash is popped after the switch; a conflicting pop keeps the stash and
 * reports a warning while still counting as success (old git-switch-all parity).
 */
export async function switchRepoBranch(
  repoPath: string,
  targetBranch: string,
): Promise<SwitchRepoResult> {
  try {
    const { stdout: currentRaw } = await runGit(
      ["rev-parse", "--abbrev-ref", "HEAD"],
      { cwd: repoPath },
    );
    const currentBranch = currentRaw.trim();

    if (currentBranch === targetBranch) {
      return { ok: true, message: `already on '${targetBranch}'` };
    }

    // Check for uncommitted changes (tracked or untracked)
    const { stdout: statusRaw } = await runGit(["status", "--porcelain"], {
      cwd: repoPath,
    });
    const isDirty = statusRaw.trim().length > 0;
    let stashed = false;

    if (isDirty) {
      await runGit(
        [
          "stash",
          "push",
          "-u",
          "-m",
          `git-switch-all: auto-stash before switching to ${targetBranch}`,
        ],
        { cwd: repoPath },
      );
      stashed = true;
    }

    // `git switch` also creates a tracking branch when the name only exists
    // remotely (git's branch auto-setup).
    await runGit(["switch", targetBranch], { cwd: repoPath });

    let popNote = "";
    if (stashed) {
      try {
        await runGit(["stash", "pop"], { cwd: repoPath });
        popNote = `; changes popped onto '${targetBranch}'`;
      } catch {
        popNote = "; warning: stash pop had conflicts (kept in stash)";
      }
    }

    return {
      ok: true,
      message: `switched '${currentBranch}' → '${targetBranch}'${popNote}`,
    };
  } catch (error) {
    const err = error as { stderr?: string; message?: string };
    const detail = (err.stderr || err.message || "unknown error")
      .trim()
      .split(/\r?\n/)[0];
    return { ok: false, message: `failed: ${detail}` };
  }
}

export async function run(options: SwitchAllOptions): Promise<void> {
  const folder = workspaceFolder();
  const repos = discoverRepos(folder);

  // Search phase: its own (read-only) concurrency pool.
  const matching = await findBranchMatches(repos, options.branch, {
    exact: true,
    concurrency: options.searchConcurrency,
  });

  if (matching.length === 0) {
    console.log(chalk.yellow(`No repositories found with branch '${options.branch}'.`));
    return;
  }

  const matched = new Set(matching);
  const toSwitch = repos.filter((repo) => matched.has(repo.name));

  // Switch phase: the mutating (slower) concurrency pool.
  const progress = createRepoProgress(
    `Switching to '${options.branch}'`,
    toSwitch.length,
  );
  progress.start();
  await mapParallel(toSwitch, options.concurrencyLimit, async (repo) => {
    progress.startRepo(repo.name);
    const outcome = await switchRepoBranch(repo.path, options.branch);
    progress.finishRepo(repo.name, outcome.ok ? "ok" : "fail", outcome.message);
  });
  await progress.stop();
}
