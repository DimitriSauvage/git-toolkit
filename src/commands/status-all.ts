import chalk from "chalk";
import { mapParallel } from "../core/parallel.js";
import {
  aheadBehind,
  currentBranch,
  defaultBranch,
  porcelainCounts,
  runGit,
  tryGit,
} from "../core/git.js";
import { workspaceFolder } from "../core/config.js";
import { discoverRepos, type RepoRef } from "../core/workspace.js";
import { createRepoProgress, printTable } from "../core/ui.js";

export interface UncommittedChanges {
  staged: number;
  unstaged: number;
  untracked: number;
}

export interface UnpushedStatus {
  count: number;
  hasUpstream: boolean;
}

export interface RepoStatus {
  name: string;
  success: boolean;
  currentBranch: string;
  defaultBranch: string;
  isOnDefaultBranch: boolean;
  changes: UncommittedChanges;
  unpushed: UnpushedStatus;
  error?: string;
}

const EMPTY_CHANGES: UncommittedChanges = { staged: 0, unstaged: 0, untracked: 0 };
const NO_UNPUSHED: UnpushedStatus = { count: 0, hasUpstream: false };

/** `branch --show-current` is empty on detached HEAD → label from the short sha. */
async function currentBranchLabel(cwd: string): Promise<string> {
  const branch = await currentBranch(cwd);
  if (branch) return branch;
  const shortSha = await tryGit(["rev-parse", "--short", "HEAD"], { cwd });
  return shortSha ? `DETACHED (${shortSha})` : "UNKNOWN";
}

/**
 * Unpushed commit count for the current branch. Prefer the configured upstream
 * (@{u}); for unpublished local branches fall back to origin/<defaultBranch>
 * when it exists, else the local <defaultBranch>.
 */
async function unpushedStatus(cwd: string, defaultB: string): Promise<UnpushedStatus> {
  const upstream = await aheadBehind(cwd);
  if (upstream) return { count: upstream.ahead, hasUpstream: true };

  const baseRef = (await tryGit(["rev-parse", "--verify", `origin/${defaultB}`], { cwd }))
    ? `origin/${defaultB}`
    : defaultB;
  const count = await tryGit(["rev-list", "--count", `${baseRef}..HEAD`], { cwd });
  return { count: count ? Number.parseInt(count, 10) || 0 : 0, hasUpstream: false };
}

export async function inspectRepository(repo: RepoRef): Promise<RepoStatus> {
  try {
    const defaultB = (await defaultBranch(repo.path)) ?? "main";
    const currentBranchName = await currentBranchLabel(repo.path);
    const isOnDefaultBranch = currentBranchName === defaultB;

    if (isOnDefaultBranch) {
      return {
        name: repo.name,
        success: true,
        currentBranch: currentBranchName,
        defaultBranch: defaultB,
        isOnDefaultBranch: true,
        changes: EMPTY_CHANGES,
        unpushed: { count: 0, hasUpstream: true },
      };
    }

    if (currentBranchName.startsWith("DETACHED") || currentBranchName === "UNKNOWN") {
      return {
        name: repo.name,
        success: true,
        currentBranch: currentBranchName,
        defaultBranch: defaultB,
        isOnDefaultBranch: false,
        changes: await porcelainCounts(repo.path),
        unpushed: NO_UNPUSHED,
      };
    }

    return {
      name: repo.name,
      success: true,
      currentBranch: currentBranchName,
      defaultBranch: defaultB,
      isOnDefaultBranch: false,
      changes: await porcelainCounts(repo.path),
      unpushed: await unpushedStatus(repo.path, defaultB),
    };
  } catch (error) {
    const err = error as { message?: string };
    return {
      name: repo.name,
      success: false,
      currentBranch: "ERROR",
      defaultBranch: "main",
      isOnDefaultBranch: false,
      changes: EMPTY_CHANGES,
      unpushed: NO_UNPUSHED,
      error: err.message || "Unknown inspection error",
    };
  }
}

function formatChangesText(changes: UncommittedChanges): string {
  const parts: string[] = [];
  if (changes.staged > 0) parts.push(`${changes.staged} staged`);
  if (changes.unstaged > 0) parts.push(`${changes.unstaged} modified`);
  if (changes.untracked > 0) parts.push(`${changes.untracked} untracked`);
  return parts.length > 0 ? parts.join(", ") : "Clean";
}

function formatUnpushedText(unpushed: UnpushedStatus): string {
  if (!unpushed.hasUpstream) {
    return unpushed.count > 0
      ? `${unpushed.count} commit(s) (no upstream)`
      : "0 (no upstream)";
  }
  return unpushed.count > 0 ? `${unpushed.count} commit(s)` : "0";
}

function renderSummary(statuses: RepoStatus[]): void {
  const onDefault = statuses.filter((s) => s.success && s.isOnDefaultBranch);
  const offDefault = statuses
    .filter((s) => s.success && !s.isOnDefaultBranch)
    .sort((a, b) => a.name.localeCompare(b.name));
  const failed = statuses.filter((s) => !s.success);

  console.log(
    `${chalk.green("✔")} ${onDefault.length}/${statuses.length} repositories are cleanly on their default branch`,
  );

  if (offDefault.length === 0) {
    console.log("\nAll repositories are currently on their default branch!");
  } else {
    console.log(
      `\n${chalk.yellow(`⚠ Repositories NOT on default branch (${offDefault.length}):`)}\n`,
    );

    printTable(
      ["Repository", "Current Branch", "Changes", "Unpushed"],
      offDefault.map((s) => [
        s.name,
        `${s.currentBranch} (base: ${s.defaultBranch})`,
        formatChangesText(s.changes),
        formatUnpushedText(s.unpushed),
      ]),
      {
        colorFor: (row, col) => {
          switch (col) {
            case 1:
              return "magenta";
            case 2:
              return row[2] === "Clean" ? "dim" : "yellow";
            case 3:
              return row[3] === "0" ? "dim" : "cyan";
            default:
              return undefined;
          }
        },
      },
    );
  }

  if (failed.length > 0) {
    console.log(`${chalk.red(`✖ Failed to inspect (${failed.length}):`)}`);
    for (const f of failed) {
      console.log(`  - ${f.name}: ${f.error}`);
    }
  }
}

export async function run(options: { concurrencyLimit: number }): Promise<void> {
  const folder = workspaceFolder();
  const repos = discoverRepos(folder);

  if (repos.length === 0) {
    console.log(`No git repositories found in: ${folder}`);
    return;
  }

  console.log(chalk.cyan(`==> Inspecting ${repos.length} repositories in ${folder}...`));

  const progress = createRepoProgress("Scanning repositories", repos.length);
  progress.start();
  const statuses = await mapParallel(repos, options.concurrencyLimit, async (repo) => {
    progress.startRepo(repo.name);
    const status = await inspectRepository(repo);
    const detail = !status.success
      ? status.error ?? "inspection failed"
      : status.isOnDefaultBranch
        ? "on default branch"
        : `${formatChangesText(status.changes)} · ${formatUnpushedText(status.unpushed)}`;
    progress.finishRepo(
      repo.name,
      !status.success ? "fail" : status.isOnDefaultBranch ? "ok" : "warn",
      detail,
    );
    return status;
  });
  await progress.stop();

  renderSummary(statuses);
}
