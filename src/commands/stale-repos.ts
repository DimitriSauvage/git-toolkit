import chalk from "chalk";
import type { RepoRef } from "../core/workspace.js";
import { discoverRepos } from "../core/workspace.js";
import { workspaceFolder } from "../core/config.js";
import {
  runGit,
  GitError,
  isDirty,
  aheadBehind,
  currentBranch,
  lastCommitDate,
} from "../core/git.js";
import { createRepoProgress, printTable } from "../core/ui.js";
import { mapParallel } from "../core/parallel.js";

export interface StaleReposOptions {
  days: number;
  concurrencyLimit: number;
  update: boolean;
}

export interface UpdateOutcome {
  fetched: boolean;
  pulled: boolean;
  pullNote?: string;
}

export async function updateRepo(repo: RepoRef): Promise<UpdateOutcome> {
  try {
    await runGit(["fetch", "--prune", "--quiet"], { cwd: repo.path });
  } catch {
    // fetch failure is not fatal for the report: it reflects local state.
  }
  const dirty = await isDirty(repo.path);
  if (dirty) return { fetched: true, pulled: false };
  const ab = await aheadBehind(repo.path);
  if (!ab?.hasUpstream) return { fetched: true, pulled: false };
  try {
    await runGit(["pull", "--ff-only", "--quiet"], { cwd: repo.path });
    return { fetched: true, pulled: true };
  } catch {
    return {
      fetched: true,
      pulled: false,
      pullNote: "pull failed (non-ff?); report reflects local state",
    };
  }
}

export interface StaleRow {
  name: string;
  lastCommit: Date | null;
  branch: string;
  idleDays: number | null;
}

export async function collectStale(repo: RepoRef): Promise<StaleRow> {
  const [lastCommit, branch] = await Promise.all([
    lastCommitDate(repo.path),
    currentBranch(repo.path),
  ]);
  const idleDays =
    lastCommit === null ? null : Math.floor((Date.now() - lastCommit.getTime()) / 86_400_000);
  return { name: repo.name, lastCommit, branch: branch ?? "(detached)", idleDays };
}

export async function run(options: StaleReposOptions): Promise<void> {
  const repos = discoverRepos(workspaceFolder());

  if (options.update) {
    const progress = createRepoProgress("stale-repos update", repos.length);
    await mapParallel(repos, options.concurrencyLimit, async (repo) => {
      const outcome = await updateRepo(repo);
      const note = outcome.pulled
        ? "fetched + pulled"
        : outcome.pullNote
          ? outcome.pullNote
          : "fetched";
      progress.finishRepo(repo.name, outcome.pullNote ? "warn" : "ok", note);
    });
    await progress.stop();
  }

  const rows = (
    await mapParallel(repos, options.concurrencyLimit, collectStale)
  ).sort((a, b) => {
    // Oldest first; a repo with no commit at all sorts oldest. lastCommitDate
    // uses `git log --all`, which includes remote branches — that is exactly
    // why the update phase runs first: fresh remote commits count too.
    const aMs = a.lastCommit?.getTime() ?? Number.NEGATIVE_INFINITY;
    const bMs = b.lastCommit?.getTime() ?? Number.NEGATIVE_INFINITY;
    return aMs - bMs;
  });

  const cutoff = options.days;
  const stale = rows.filter((r) => r.idleDays === null || r.idleDays > cutoff);
  printTable(
    ["Repository", "Last Commit", "Idle", "Branch"],
    rows.map((r) => [
      r.name,
      r.lastCommit ? r.lastCommit.toISOString().slice(0, 10) : "never",
      r.idleDays === null ? "?" : `${r.idleDays}d`,
      r.branch,
    ]),
    {
      colorFor: (row) =>
        stale.some((s) => s.name === row[0]) ? "red" : undefined,
    },
  );
  console.log(
    `\n${chalk.bold(String(stale.length))} of ${chalk.bold(String(repos.length))} repos idle > ${cutoff} days`,
  );
}
