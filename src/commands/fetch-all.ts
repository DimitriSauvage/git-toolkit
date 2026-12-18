import type { RepoRef } from "../core/workspace.js";
import { discoverRepos } from "../core/workspace.js";
import { workspaceFolder } from "../core/config.js";
import { runGit, GitError } from "../core/git.js";
import { createRepoProgress, printSummaryBox } from "../core/ui.js";
import { mapParallel } from "../core/parallel.js";

export interface FetchAllOptions {
  concurrencyLimit: number;
}

export interface FetchResult {
  ok: boolean;
  durationMs: number;
  reason?: string;
}

export async function fetchRepo(repo: RepoRef): Promise<FetchResult> {
  const startedAt = Date.now();
  try {
    await runGit(["fetch", "--prune", "--quiet"], { cwd: repo.path });
    return { ok: true, durationMs: Date.now() - startedAt };
  } catch (error) {
    const stderr =
      error instanceof GitError ? error.stderr : error instanceof Error ? error.message : String(error);
    const reason = stderr.trim().split("\n")[0]?.trim() || "fetch failed";
    return { ok: false, durationMs: Date.now() - startedAt, reason };
  }
}

export async function run(options: FetchAllOptions): Promise<void> {
  const repos = discoverRepos(workspaceFolder());
  const progress = createRepoProgress("fetch-all", repos.length);
  const results = await mapParallel(repos, options.concurrencyLimit, async (repo) => {
    const result = await fetchRepo(repo);
    if (result.ok) {
      const seconds = (result.durationMs / 1000).toFixed(1);
      progress.finishRepo(repo.name, "ok", `fetched in ${seconds}s`);
    } else {
      progress.finishRepo(repo.name, "fail", result.reason ?? "fetch failed");
    }
    return result;
  });
  await progress.stop();
  const failed = results.filter((r) => !r.ok).length;
  printSummaryBox([
    ["Fetched", repos.length - failed],
    ["Failed", failed],
  ]);
}
