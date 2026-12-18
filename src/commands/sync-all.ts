import chalk from "chalk";
import {
  branchExists,
  currentBranch,
  defaultBranch,
  isDirty,
  GitError,
  runGit,
  tryGit,
} from "../core/git.js";
import { syncRepository } from "../core/sync.js";
import { mapParallel } from "../core/parallel.js";
import {
  createRepoProgress,
  printSummaryBox,
  setActiveProgress,
  type TaskState,
} from "../core/ui.js";
import { discoverRepos } from "../core/workspace.js";
import { workspaceFolder } from "../core/config.js";

export interface SyncAllOptions {
  concurrencyLimit: number;
}

export interface SyncSummary {
  name: string;
  success: boolean;
  initialBranch?: string;
  targetBranch?: string;
  behindBy?: number;
  isBranchPruned?: boolean;
  error?: string;
  stashed?: boolean;
}

function firstStderrLine(error: unknown): string | undefined {
  const stderr = error instanceof GitError ? error.stderr : undefined;
  const line = stderr
    ?.split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .at(0);
  return line || undefined;
}

/**
 * Sync one repository to its default branch, then return to the branch the
 * user was on. The heavy lifting (fetch --prune, pull, branch pruning) is the
 * shared syncRepository engine — notably NOT a recursive `git sync` call.
 */
export async function syncRepo(options: { name: string; path: string }): Promise<SyncSummary> {
  const { name } = options;
  const repoPath = options.path;

  try {
    const targetBranch = await defaultBranch(repoPath);
    if (!targetBranch) {
      return { name, success: false, error: "No main or master branch found" };
    }

    const initialBranch = (await currentBranch(repoPath)) ?? "";

    // Old sync-all stashed WITHOUT -u: untracked files stay in place, so a
    // checkout to the target branch cannot clash with an untracked copy of a
    // tracked file — matching the original behavior on purpose.
    let stashed = false;
    if (await isDirty(repoPath)) {
      await runGit(["stash", "--quiet"], { cwd: repoPath });
      stashed = true;
    }

    if (initialBranch !== targetBranch) {
      await runGit(["checkout", "-q", targetBranch], { cwd: repoPath });
    }

    const outcome = await syncRepository(repoPath);
    if (!outcome.ok) {
      return {
        name,
        success: false,
        initialBranch,
        targetBranch,
        stashed,
        error: outcome.error ?? "sync failed",
      };
    }

    let isBranchPruned = false;
    if (initialBranch && initialBranch !== targetBranch) {
      if (await branchExists(repoPath, initialBranch)) {
        await runGit(["checkout", "-q", initialBranch], { cwd: repoPath });
      } else {
        isBranchPruned = true;
      }
    }

    if (stashed && !isBranchPruned) {
      try {
        await runGit(["stash", "pop", "--quiet"], { cwd: repoPath });
      } catch {
        // Tolerated like the old popLocalChanges: report the sync, not the pop.
      }
    }

    let behindBy = 0;
    if (!isBranchPruned && initialBranch && initialBranch !== targetBranch) {
      const raw = await tryGit(
        ["rev-list", "--count", `${initialBranch}..${targetBranch}`],
        { cwd: repoPath },
      );
      behindBy = raw ? parseInt(raw, 10) || 0 : 0;
    }

    return {
      name,
      success: true,
      stashed,
      initialBranch,
      targetBranch,
      behindBy,
      isBranchPruned,
    };
  } catch (error) {
    const message =
      firstStderrLine(error) ??
      (error instanceof Error ? error.message : String(error));
    return { name, success: false, error: message };
  }
}

function describeState(summary: SyncSummary): TaskState {
  if (!summary.success) return "fail";
  return (summary.behindBy ?? 0) > 0 ? "warn" : "ok";
}

function describeDetail(summary: SyncSummary): string {
  if (!summary.success) {
    return String(summary.error || "unknown error").replace(/\s+/g, " ").slice(0, 90);
  }

  const parts: string[] = [];
  if (summary.initialBranch && summary.initialBranch !== summary.targetBranch) {
    parts.push(`synced '${summary.targetBranch}', back on '${summary.initialBranch}'`);
  }
  if (summary.isBranchPruned) {
    parts.push(`branch '${summary.initialBranch}' pruned`);
    if (summary.stashed) parts.push("stashed changes kept, stay on target");
  } else if (summary.stashed) {
    parts.push("local changes restored");
  }
  if ((summary.behindBy ?? 0) > 0) {
    parts.push(`'${summary.initialBranch}' behind '${summary.targetBranch}' by ${summary.behindBy}`);
  }
  return parts.length > 0 ? parts.join("; ") : `'${summary.targetBranch}' up to date`;
}

function printSummary(summaries: readonly SyncSummary[]): void {
  const successful = summaries.filter((s) => s.success);
  const failed = summaries.filter((s) => !s.success);
  const needingRebase = summaries.filter((s) => s.success && (s.behindBy ?? 0) > 0);

  printSummaryBox([
    ["Updated", successful.length],
    ["Rebase", needingRebase.length],
    ["Failed", failed.length],
  ]);

  console.log(`\n${chalk.green(`Updated Repositories (${successful.length}):`)}`);
  for (const s of successful) {
    if (s.isBranchPruned) {
      console.log(
        `  ${chalk.green("✔")} ${s.name} ${chalk.dim(`(Branch '${s.initialBranch}' was merged & pruned; staying on '${s.targetBranch}')`)}`,
      );
    } else {
      console.log(`  ${chalk.green("✔")} ${s.name}`);
    }
  }

  console.log(`\n${chalk.yellow(`Repositories Needing Rebase (${needingRebase.length}):`)}`);
  if (needingRebase.length === 0) {
    console.log(`  ${chalk.green("✔")} All active branches are up to date!`);
  } else {
    for (const s of needingRebase) {
      console.log(
        `  ${chalk.yellow("⚠")} ${chalk.bold(s.name)}: '${s.initialBranch}' is behind '${s.targetBranch}' by ${s.behindBy} commit(s)`,
      );
    }
  }

  if (failed.length > 0) {
    console.log(`\n${chalk.red(`Failed Repositories (${failed.length}):`)}`);
    for (const s of failed) {
      console.log(`  ${chalk.red("✖")} ${s.name}: ${s.error}`);
    }
  }
}

export async function run(options: SyncAllOptions): Promise<void> {
  const devFolder = workspaceFolder();
  const repos = discoverRepos(devFolder);
  if (repos.length === 0) {
    console.log(`No git repositories found in: ${devFolder}`);
    return;
  }

  console.log(
    chalk.cyan(
      `==> Synchronizing ${repos.length} repositories (Concurrency: ${options.concurrencyLimit})...`,
    ),
  );

  const progress = createRepoProgress("sync-all", repos.length);
  setActiveProgress(progress);
  progress.start();

  const results = await mapParallel(repos, options.concurrencyLimit, async (repo) => {
    progress.startRepo(repo.name, "syncing");
    const summary = await syncRepo({ name: repo.name, path: repo.path });
    progress.finishRepo(repo.name, describeState(summary), describeDetail(summary));
    return summary;
  });

  await progress.stop();
  console.log("");
  printSummary(results);
}
