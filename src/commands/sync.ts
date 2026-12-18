import chalk from "chalk";
import { currentBranch } from "../core/git.js";
import { syncRepository } from "../core/sync.js";

export interface SyncOptions {
  // No options: operates on the current repository.
}

export async function run(options: SyncOptions): Promise<number | void> {
  void options;
  const repoPath = process.cwd();

  const outcome = await syncRepository(repoPath, {
    onProgress: (msg) => {
      // Port the old standalone script's wording ("Fetching and pruning
      // remote tracking branches...") on top of the shared engine.
      if (msg === "Fetching and pruning...") {
        console.log("Fetching and pruning remote tracking branches...");
        return;
      }
      if (msg.includes("Error: 'git pull' failed")) {
        console.error(msg);
        return;
      }
      console.log(msg);
    },
  });

  for (const branch of outcome.deletedBranches) {
    console.log(`Deleting local branch: ${branch}`);
  }

  if (!outcome.ok && outcome.branchDeletedRemotely) {
    const branch = (await currentBranch(repoPath)) ?? "";
    console.error(
      chalk.red(
        `Error: Current branch '${branch}' was deleted on remote, but you have uncommitted changes.`,
      ),
    );
    console.error("Please commit or stash your changes before running sync.");
    return 1;
  }

  if (outcome.pullFailed) {
    console.error(
      chalk.red(
        `Sync finished with errors: pull failed. Removed ${outcome.deletedBranches.length} local branch(es).`,
      ),
    );
    return 1;
  }

  if (!outcome.ok) {
    console.error(chalk.red(outcome.error ?? "Sync failed."));
    return 1;
  }

  console.log(
    chalk.green(`Sync complete. Removed ${outcome.deletedBranches.length} local branch(es).`),
  );
}
