import { mapParallel } from "../core/parallel.js";
import { runGit } from "../core/git.js";
import { workspaceFolder } from "../core/config.js";
import { discoverRepos, type RepoRef } from "../core/workspace.js";
import { createRepoProgress } from "../core/ui.js";

export interface BranchSearchOptions {
  query: string;
  exact: boolean;
  concurrencyLimit: number;
}

/**
 * Search every repo's local + remote branches for <query>.
 * Returns the names of matching repositories, sorted, one per line —
 * machine-readable (stdout of `gtk branch-search` stays clean: progress
 * rendering is redirected to stderr by createRepoProgress({ stderr: true })).
 */
export async function findBranchMatches(
  repos: readonly RepoRef[],
  query: string,
  opts: { exact: boolean; concurrency: number },
): Promise<string[]> {
  const progress = createRepoProgress(`Searching for '${query}'`, repos.length, {
    stderr: true,
  });
  progress.start();
  try {
    const matches = await mapParallel(repos, opts.concurrency, async (repo) => {
      progress.startRepo(repo.name);
      const matched = await repoHasBranch(repo.path, query, opts.exact);
      progress.finishRepo(
        repo.name,
        matched ? "ok" : "skip",
        matched ? `has '${query}'` : "no match",
      );
      return matched ? repo.name : null;
    });
    return matches
      .filter((name): name is string => name !== null)
      .sort((a, b) => a.localeCompare(b));
  } finally {
    await progress.stop();
  }
}

async function repoHasBranch(
  repoPath: string,
  query: string,
  exact: boolean,
): Promise<boolean> {
  let raw: string;
  try {
    ({ stdout: raw } = await runGit(
      [
        "for-each-ref",
        "--format=%(refname)|%(refname:short)",
        "refs/heads",
        "refs/remotes",
      ],
      { cwd: repoPath },
    ));
  } catch {
    // A repo that cannot list refs simply has no match.
    return false;
  }

  const lowerQuery = query.toLowerCase();

  for (const line of raw.split(/\r?\n/)) {
    if (!line) continue;
    const separator = line.indexOf("|");
    if (separator <= 0) continue;
    const fullRef = line.slice(0, separator);
    const shortName = line.slice(separator + 1);
    if (!shortName) continue;

    // Ignore symbolic remote HEAD pointers like origin/HEAD
    if (fullRef.endsWith("/HEAD")) continue;

    const isRemote = fullRef.startsWith("refs/remotes/");
    const branchLeaf = isRemote ? shortName.replace(/^[^/]+\//, "") : shortName;

    const isMatch = exact
      ? shortName === query || branchLeaf === query
      : shortName.toLowerCase().includes(lowerQuery);

    if (isMatch) return true;
  }

  return false;
}

export async function run(options: BranchSearchOptions): Promise<void> {
  const folder = workspaceFolder();
  const repos = discoverRepos(folder);

  if (repos.length === 0) {
    console.error(`No git repositories found in: ${folder}`);
    return;
  }

  const matches = await findBranchMatches(repos, options.query, {
    exact: options.exact,
    concurrency: options.concurrencyLimit,
  });

  for (const name of matches) {
    console.log(name);
  }
}
