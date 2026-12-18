import chalk from "chalk";
import type { RepoRef } from "../core/workspace.js";
import { discoverRepos } from "../core/workspace.js";
import { workspaceFolder } from "../core/config.js";
import {
  runGit,
  GitError,
  currentBranch,
  aheadBehind,
  inProgressOperation,
} from "../core/git.js";
import { createRepoProgress, printSummaryBox } from "../core/ui.js";
import { mapParallel } from "../core/parallel.js";

export interface PushAllOptions {
  concurrencyLimit: number;
  setUpstream: boolean;
  forceWithLease: boolean;
}

export type PushRiskKind = "in-progress-op" | "diverged";

export interface PushRisk {
  repo: string;
  kind: PushRiskKind;
  detail: string;
}

export interface PushPlanItem {
  repo: RepoRef;
  action: "push" | "force-with-lease" | "push-set-upstream" | "skip";
  reason?: string;
  branch?: string;
}

export interface PushResult {
  name: string;
  ok: boolean;
  action: string;
  reason?: string;
}

/** Phase 1, read-only: classify every repo. Never mutates anything. */
export async function planPushes(repos: readonly RepoRef[]): Promise<PushPlanItem[]> {
  return mapParallel(repos, 8, planRepo);
}

async function planRepo(repo: RepoRef): Promise<PushPlanItem> {
  const branch = await currentBranch(repo.path);
  if (branch === null) {
    return { repo, action: "skip", reason: "detached HEAD" };
  }
  const op = await inProgressOperation(repo.path);
  if (op) {
    return {
      repo,
      action: "force-with-lease",
      branch,
      reason: `in-progress ${op}`,
    };
  }
  const ab = await aheadBehind(repo.path);
  if (ab === null) {
    return { repo, action: "push-set-upstream", branch };
  }
  if (ab.ahead === 0) {
    return { repo, action: "skip", reason: "up to date" };
  }
  if (ab.behind > 0) {
    return {
      repo,
      action: "force-with-lease",
      branch,
      reason: "diverged: local and upstream both advanced (unpushed rebase/rewrite)",
    };
  }
  return { repo, action: "push", branch };
}

/** Risky plan items = items that would rewrite remote history or push mid-operation. */
function riskyOf(item: PushPlanItem): PushRisk | null {
  if (item.action !== "force-with-lease") return null;
  if (item.reason?.startsWith("in-progress")) {
    return { repo: item.repo.name, kind: "in-progress-op", detail: item.reason };
  }
  return { repo: item.repo.name, kind: "diverged", detail: item.reason ?? "diverged" };
}

/** Phase 2: run the pushes a plan prescribes. */
export async function executePushes(
  plan: readonly PushPlanItem[],
  opts: { forceWithLease: boolean; setUpstream: boolean },
): Promise<PushResult[]> {
  return mapParallel(plan, 8, async (item) => {
    if (item.action === "skip") {
      return { name: item.repo.name, ok: true, action: "skipped", reason: item.reason };
    }
    if (item.action === "push-set-upstream" && !opts.setUpstream) {
      return { name: item.repo.name, ok: true, action: "skipped", reason: "no upstream" };
    }
    if (item.action === "force-with-lease" && !opts.forceWithLease) {
      return {
        name: item.repo.name,
        ok: false,
        action: "force-with-lease",
        reason: "blocked by risk gate",
      };
    }
    const args =
      item.action === "push-set-upstream"
        ? ["push", "-u", "origin", item.branch ?? "HEAD"]
        : item.action === "force-with-lease"
          ? ["push", "--force-with-lease"]
          : ["push"];
    try {
      await runGit(args, { cwd: item.repo.path });
      return { name: item.repo.name, ok: true, action: item.action };
    } catch (error) {
      const stderr =
        error instanceof GitError
          ? error.stderr
          : error instanceof Error
            ? error.message
            : String(error);
      const reason = stderr.trim().split("\n")[0]?.trim() || "push failed";
      return { name: item.repo.name, ok: false, action: item.action, reason };
    }
  });
}

export async function run(options: PushAllOptions): Promise<number | void> {
  const repos = discoverRepos(workspaceFolder());
  const plan = await planPushes(repos);

  const risky = plan.map(riskyOf).filter((r): r is PushRisk => r !== null);
  if (risky.length > 0 && !options.forceWithLease) {
    console.error(chalk.yellow("\nRisky repositories detected:"));
    for (const risk of risky) {
      console.error(chalk.yellow(`  ${risk.repo}: [${risk.kind}] ${risk.detail}`));
    }
    console.error(
      chalk.yellow(
        "Aborted: fix the repos above or pass --force-with-lease",
      ),
    );
    return 1;
  }

  const progress = createRepoProgress("push-all", repos.length);
  const results = await executePushes(plan, {
    forceWithLease: options.forceWithLease,
    setUpstream: options.setUpstream,
  });
  await mapParallel(results, options.concurrencyLimit, async (result) => {
    const item = plan.find((i) => i.repo.name === result.name);
    if (!result.ok) {
      progress.finishRepo(result.name, "fail", result.reason ?? "push failed");
    } else if (result.action === "skipped") {
      progress.finishRepo(result.name, "skip", result.reason ?? "skipped");
    } else if (result.action === "force-with-lease") {
      progress.finishRepo(result.name, "warn", "force-with-lease");
    } else if (result.action === "push-set-upstream") {
      progress.finishRepo(result.name, "ok", `pushed -u origin ${item?.branch ?? ""}`.trim());
    } else {
      progress.finishRepo(result.name, "ok", "pushed");
    }
  });
  await progress.stop();

  const pushed = results.filter((r) => r.ok && r.action === "push").length;
  const forced = results.filter((r) => r.ok && r.action === "force-with-lease").length;
  const setUpstreamPushed = results.filter((r) => r.ok && r.action === "push-set-upstream").length;
  const skipped = results.filter((r) => r.ok && r.action === "skipped").length;
  const failed = results.filter((r) => !r.ok).length;
  printSummaryBox([
    ["Pushed", pushed + setUpstreamPushed],
    ["Forced", forced],
    ["Skipped", skipped],
    ["Failed", failed],
  ]);
  if (failed > 0) return 1;
}
