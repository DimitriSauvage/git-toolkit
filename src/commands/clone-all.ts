import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import chalk from "chalk";
import { execa } from "execa";
import { ensureWorkspaceFolder, workspaceFolder } from "../core/config.js";
import {
  fetchGhRepos,
  ghAccounts,
  type GhAccount,
  type GhRepo,
} from "../core/workspace.js";
import { mapParallel } from "../core/parallel.js";
import {
  createRepoProgress,
  printSummaryBox,
  setActiveProgress,
  type TaskState,
} from "../core/ui.js";

export interface CloneAllOptions {
  concurrencyLimit: number;
  includeArchived: boolean;
  dryRun: boolean;
  all: boolean;
  org?: string;
  user?: string;
  protocol: "ssh" | "https";
}

interface CloneSummary {
  name: string;
  status: "cloned" | "skipped" | "failed";
  reason?: string;
}

export function classifyCloneDestination(
  destPath: string,
): "clone" | "exists-repo" | "exists-dir" {
  if (fs.existsSync(path.join(destPath, ".git"))) return "exists-repo";
  if (fs.existsSync(destPath)) return "exists-dir";
  return "clone";
}

function cloneUrlFor(repo: GhRepo, protocol: "ssh" | "https"): string {
  return protocol === "ssh" ? repo.sshUrl : `${repo.url}.git`;
}

export function dryRunList(
  repos: readonly GhRepo[],
  workspaceFolder: string,
  protocol: "ssh" | "https",
): { lines: string[]; toClone: number; toSkip: number } {
  const lines: string[] = [
    chalk.cyan(
      `==> [DRY RUN] ${repos.length} repo(s) found for ${workspaceFolder} (${protocol.toUpperCase()}):\n`,
    ),
  ];
  let toClone = 0;
  let toSkip = 0;

  for (const repo of repos) {
    const destPath = path.join(workspaceFolder, repo.name);
    const cloneUrl = cloneUrlFor(repo, protocol);
    const label = `${repo.host}/${repo.nameWithOwner}`;

    const kind = classifyCloneDestination(destPath);
    if (kind === "exists-repo") {
      toSkip++;
      lines.push(`  ${chalk.dim(`− ${label} (already exists)`)}`);
    } else if (kind === "exists-dir") {
      toSkip++;
      lines.push(`  ${chalk.yellow(`− ${label} (directory exists, not a git repo)`)}`);
    } else {
      toClone++;
      lines.push(`  ${chalk.green(`+ ${label}`)} ${chalk.dim(`→ ${cloneUrl}`)}`);
    }
  }

  lines.push("\n==================================================");
  lines.push(`  ${chalk.green(`Would clone: ${toClone}`)}   ${chalk.dim(`Would skip: ${toSkip}`)}`);
  lines.push("==================================================");
  return { lines, toClone, toSkip };
}

export function effectiveAccounts(
  accounts: readonly GhAccount[],
  opts: { user?: string; all: boolean; dryRun: boolean; envUser?: string },
): { target: readonly GhAccount[]; forcedDryRun: boolean; unknownUser?: string } {
  const effectiveUser =
    opts.user || (!opts.all && !opts.dryRun ? opts.envUser : undefined);

  let target: readonly GhAccount[] = accounts;
  let forcedDryRun = false;
  let unknownUser: string | undefined;

  if (effectiveUser) {
    const lowerUser = effectiveUser.toLowerCase();
    target = accounts.filter((a) => a.username.toLowerCase() === lowerUser);
    if (target.length === 0) unknownUser = effectiveUser;
  } else if (opts.dryRun) {
    target = accounts;
  } else if (accounts.length > 1 && !opts.all) {
    forcedDryRun = true;
  }

  return { target, forcedDryRun, unknownUser };
}

function lastNonEmptyLine(text: string): string {
  return (
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .pop() ?? ""
  );
}

async function cloneRepo(
  repo: GhRepo,
  workspaceFolder: string,
  protocol: "ssh" | "https",
  progress: { startRepo(name: string, note?: string): void },
): Promise<CloneSummary> {
  const label = `${repo.host}/${repo.nameWithOwner}`;
  const destPath = path.join(workspaceFolder, repo.name);

  const kind = classifyCloneDestination(destPath);
  if (kind === "exists-repo") {
    return { name: label, status: "skipped", reason: "already exists" };
  }
  if (kind === "exists-dir") {
    return { name: label, status: "skipped", reason: "directory exists (not a git repo)" };
  }

  const cloneUrl = cloneUrlFor(repo, protocol);
  progress.startRepo(label, "cloning");

  try {
    const sub = execa("git", ["clone", "--progress", cloneUrl, destPath]);
    sub.stderr?.on("data", (chunk: string | Buffer) => {
      const percent = String(chunk).match(/(\d+)%/);
      if (percent) progress.startRepo(label, `cloning ${percent[1]}%`);
    });
    await sub;
    return { name: label, status: "cloned" };
  } catch (error) {
    const e = error as { stderr?: string; message?: string };
    const reason =
      lastNonEmptyLine(e.stderr ?? "") || e.message || "Clone failed";
    return { name: label, status: "failed", reason };
  }
}

export async function run(options: CloneAllOptions): Promise<number | void> {
  const allAccounts = await ghAccounts();
  if (allAccounts.length === 0) {
    console.error(
      chalk.red(
        "No authenticated GitHub accounts found. Run 'gh auth login' first.",
      ),
    );
    return 1;
  }

  const { target, forcedDryRun, unknownUser } = effectiveAccounts(allAccounts, {
    user: options.user,
    all: options.all,
    dryRun: options.dryRun,
    envUser: process.env.GITHUB_DEFAULT_USERNAME?.trim(),
  });

  if (unknownUser) {
    const available = allAccounts.map((a) => `${a.username} (${a.host})`).join(", ");
    console.error(
      chalk.red(`Account '${unknownUser}' not found. Available accounts: ${available}`),
    );
    return 1;
  }

  const dryRun = options.dryRun || forcedDryRun;

  if (forcedDryRun) {
    console.log(chalk.yellow(`ℹ Multiple GitHub accounts detected (${allAccounts.length}):`));
    for (const account of allAccounts) {
      console.log(`    • ${chalk.bold(account.username)} (${account.host})`);
    }
    console.log(
      chalk.yellow(
        "  Defaulting to --dry-run. Use --user=<name>, set GITHUB_DEFAULT_USERNAME, or pass --all.\n",
      ),
    );
  }

  const workspace = dryRun ? workspaceFolder() : ensureWorkspaceFolder();
  const accountListText = target.map((a) => `${a.username}@${a.host}`).join(", ");
  console.log(
    chalk.cyan(
      `==> Fetching accessible repositories for [${accountListText}]${options.org ? ` (org: ${options.org})` : ""}...`,
    ),
  );

  const repos = await fetchGhRepos(target, {
    org: options.org,
    includeArchived: options.includeArchived,
  });
  if (repos.length === 0) {
    console.log(chalk.yellow("No accessible repositories found."));
    return;
  }

  if (dryRun) {
    console.log(dryRunList(repos, workspace, options.protocol).lines.join("\n"));
    return;
  }

  console.log(
    chalk.cyan(
      `==> Cloning ${repos.length} repo(s) into ${workspace} (${options.protocol.toUpperCase()}, concurrency: ${options.concurrencyLimit})...`,
    ),
  );

  const progress = createRepoProgress("clone-all", repos.length);
  setActiveProgress(progress);
  progress.start();

  const results = await mapParallel(
    repos,
    options.concurrencyLimit,
    async (repo): Promise<CloneSummary> => {
      const label = `${repo.host}/${repo.nameWithOwner}`;
      progress.startRepo(label);
      const summary = await cloneRepo(repo, workspace, options.protocol, progress);
      const state: TaskState =
        summary.status === "cloned" ? "ok" : summary.status === "skipped" ? "skip" : "fail";
      const detail =
        summary.status === "cloned" ? "cloned" : (summary.reason ?? "clone failed");
      progress.finishRepo(label, state, detail);
      return summary;
    },
  );

  await progress.stop();

  const cloned = results.filter((r) => r.status === "cloned").length;
  const skipped = results.filter((r) => r.status === "skipped").length;
  const failed = results.filter((r) => r.status === "failed");

  printSummaryBox([
    ["Cloned", cloned],
    ["Skipped", skipped],
    ["Failed", failed.length],
  ]);
  if (failed.length > 0) {
    console.log("--------------------------------------------------");
    for (const f of failed) {
      console.log(`  ${chalk.red(`✖ ${f.name}`)}: ${f.reason}`);
    }
  }
}
