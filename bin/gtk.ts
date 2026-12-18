#!/usr/bin/env node
import process from "node:process";
import { Command, InvalidArgumentError } from "commander";
import chalk from "chalk";
import pkg from "../package.json" with { type: "json" };
import { concurrencyDefault, protocolDefault } from "../src/core/config.js";
import { stopActiveProgress, setActiveProgress } from "../src/core/ui.js";
import * as branchSearch from "../src/commands/branch-search.js";
import * as cloneAll from "../src/commands/clone-all.js";
import * as statusAll from "../src/commands/status-all.js";
import * as switchAll from "../src/commands/switch-all.js";
import * as syncAll from "../src/commands/sync-all.js";
import * as sync from "../src/commands/sync.js";
import * as fetchAll from "../src/commands/fetch-all.js";
import * as pushAll from "../src/commands/push-all.js";
import * as staleRepos from "../src/commands/stale-repos.js";

const parsePositiveInt = (value: string): number => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) {
    throw new InvalidArgumentError("must be an integer >= 1");
  }
  return n;
};

function concurrencyOption(
  program: Command,
  fallback: number,
  explanation: string,
): void {
  program.option(
    "--concurrency-limit <n>",
    `${explanation} Default: ${fallback} (overridable via GIT_TOOLKIT_CONCURRENCY).`,
    parsePositiveInt,
    concurrencyDefault(fallback),
  );
}

const program = new Command();
program
  // Users invoke these as git subcommands; the help output must say so.
  .name("git")
  .description("Workspace-wide git helpers as git subcommands.")
  .version(pkg.version)
  .showHelpAfterError();

{
  const cmd = program.command("branch-search");
  cmd
    .description(
      "Search local and remote branches of every repository under the workspace folder.",
    )
    .argument("<query>", "Branch name to search for (substring match, case-sensitive).")
    .option(
      "-e, --exact",
      "Match only branches whose short name (local) or remote leaf name equals <query> exactly.",
    )
    .addHelpText(
      "after",
      `Environment:
  DEV_FOLDER               Workspace folder to scan (default: ~/projects).
  GIT_TOOLKIT_CONCURRENCY  Default concurrency for every command.

Output contract:
  Prints matching repository names to stdout, one per line — machine-readable,
  intended to be piped into other commands:
    $ git branch-search feature/foo | git switch-all feature/foo
  Progress and warnings go to stderr so the pipe stays clean.`,
    );
  concurrencyOption(
    cmd,
    8,
    "How many repositories to search in parallel.",
  );
  cmd.action(async (query, options) => {
    const result = await branchSearch.run({
      query,
      exact: options.exact === true,
      concurrencyLimit: options.concurrencyLimit,
    });
    exitWith(result);
  });
}

{
  const cmd = program.command("clone-all");
  cmd
    .description(
      "Clone every accessible GitHub repository of your account(s) into the workspace folder.",
    )
    .addHelpText(
      "after",
      `Multi-account safety:
  With multiple authenticated gh accounts and none of --user, --all, or
  GITHUB_DEFAULT_USERNAME set, the command refuses to guess: it forces a
  dry-run and lists the accounts it found, asking you to disambiguate.

Environment:
  DEV_FOLDER               Where repositories are cloned (default: ~/projects).
  GIT_TOOLKIT_PROTOCOL     Default protocol when neither --ssh nor --https is
                           given ("ssh", or "https").
  GITHUB_DEFAULT_USERNAME  Account assumed when several accounts exist.
  GIT_TOOLKIT_CONCURRENCY  Default concurrency for every command.

Examples:
  $ git clone-all --dry-run
  $ git clone-all --org beetween --https
  $ git clone-all --user DimitriSauvage --all --include-archived`,
    );
  concurrencyOption(cmd, 4, "How many repositories to clone in parallel.");
  cmd
    .option("--include-archived", "Also clone archived repositories.", false)
    .option("-n, --dry-run", "List what would be cloned without cloning.", false)
    .option(
      "--all",
      "Clone repositories of every authenticated account (multi-account override).",
      false,
    )
    .option("--org <name>", "Clone repositories of this GitHub organization instead of user repos.")
    .option("-u, --user <name>", "Clone repositories of this account (username as shown by `gh auth status`).")
    .option("--ssh", "Clone via SSH URLs (default unless GIT_TOOLKIT_PROTOCOL=https).", false)
    .option("--https", "Clone via HTTPS URLs.", false)
    .action(async (options) => {
      const protocol = resolveProtocol(options);
      const result = await cloneAll.run({
        concurrencyLimit: options.concurrencyLimit,
        includeArchived: options.includeArchived === true,
        dryRun: options.dryRun === true,
        all: options.all === true,
        org: options.org,
        user: options.user,
        protocol,
      });
      exitWith(result);
    });
}

{
  const cmd = program.command("status-all");
  cmd
    .description(
      "Show which repositories under the workspace folder are off their default branch.",
    )
    .addHelpText(
      "after",
      `For every repository not cleanly on its default branch (main/master), a
table row shows the current branch, uncommitted changes (staged, modified,
untracked) and unpushed commits. A summary line reports how many repositories
are on their default branch and how many failed inspection.

Environment:
  DEV_FOLDER               Workspace folder to scan (default: ~/projects).
  GIT_TOOLKIT_CONCURRENCY  Default concurrency for every command.`,
    );
  concurrencyOption(cmd, 8, "How many repositories to inspect in parallel.");
  cmd.action(async (options) => {
    const result = await statusAll.run({ concurrencyLimit: options.concurrencyLimit });
    exitWith(result);
  });
}

{
  const cmd = program.command("switch-all");
  cmd
    .description(
      "Switch every matching repository under the workspace folder to <branch>.",
    )
    .argument("<branch>", "Branch to check out in every matching repository.")
    .addHelpText(
      "after",
      `Two concurrency pools (this decouples the old shared flag — a bug fix):
  --search-concurrency  How many repositories to search for the branch in
                        parallel (fast, read-only).
  --concurrency-limit   How many repositories to actually check out in
                        parallel (mutating, slower).

Repositories are matched via branch-search (local + remote branches). If the
branch only exists remotely, it is created locally first (tracking the remote).

Environment:
  DEV_FOLDER               Workspace folder to scan (default: ~/projects).
  GIT_TOOLKIT_CONCURRENCY  Default concurrency for every command.`,
    );
  concurrencyOption(cmd, 8, "How many repositories to check out in parallel.");
  cmd.option(
    "--search-concurrency <n>",
    "How many repositories to search in parallel. Default: 8.",
    parsePositiveInt,
    concurrencyDefault(8),
  );
  cmd.action(async (branch, options) => {
    const result = await switchAll.run({
      branch,
      concurrencyLimit: options.concurrencyLimit,
      searchConcurrency: options.searchConcurrency,
    });
    exitWith(result);
  });
}

{
  const cmd = program.command("sync-all");
  cmd
    .description("Run the sync engine on every repository under the workspace folder.")
    .addHelpText(
      "after",
      `Per repository, sync:
  1. git fetch origin --prune
  2. If the current branch was deleted remotely: refuse on a dirty worktree
     (commit or stash first), otherwise check out the default branch.
  3. git pull (your pull.rebase configuration applies — rebase pulls stay
     rebases; conflicts surface as normal pull failures and are reported).
  4. Prune local branches that no longer exist on origin (never the default
     branch).

Environment:
  DEV_FOLDER               Workspace folder to scan (default: ~/projects).
  GIT_TOOLKIT_CONCURRENCY  Default concurrency for every command.`,
    );
  concurrencyOption(cmd, 4, "How many repositories to sync in parallel.");
  cmd.action(async (options) => {
    const result = await syncAll.run({ concurrencyLimit: options.concurrencyLimit });
    exitWith(result);
  });
}

{
  const cmd = program.command("sync");
  cmd
    .description("Run the sync engine on the current repository.")
    .addHelpText(
      "after",
      `Equivalent to sync-all, scoped to the working directory: fetch --prune,
pull, switch off remotely-deleted branches, prune stale local branches.
Exits 1 when the sync could not complete (e.g. dirty worktree on a
remotely-deleted branch, or a failed pull).`,
    )
    .action(async () => {
      exitWith(await sync.run({}));
    });
}

{
  const cmd = program.command("fetch-all");
  cmd
    .description("Run git fetch --prune in every repository under the workspace folder.")
    .addHelpText(
      "after",
      `Touches nothing else — no pull, no checkout, no branch pruning beyond
origin's own --prune.

Environment:
  DEV_FOLDER               Workspace folder to scan (default: ~/projects).
  GIT_TOOLKIT_CONCURRENCY  Default concurrency for every command.`,
    );
  concurrencyOption(cmd, 8, "How many repositories to fetch in parallel.");
  cmd.action(async (options) => {
    exitWith(await fetchAll.run({ concurrencyLimit: options.concurrencyLimit }));
  });
}

{
  const cmd = program.command("push-all");
  cmd
    .description("Push the current branch of every dirty-in-history repository under the workspace folder.")
    .addHelpText(
      "after",
      `Risk gate:
  Before pushing anything, a pre-flight pass detects repositories in an
  in-progress rebase/merge/cherry-pick/revert and branches that diverged from
  their upstream (unpushed rebase). Any risky repository aborts the ENTIRE run
  with a warning — nothing is pushed.

  Pass --force-with-lease to override: risky repositories are then pushed with
  --force-with-lease (still refusing to clobber work you have not seen), and
  clean repositories are pushed normally.

Options:
  --set-upstream      Push with -u/--set-upstream for branches without upstream.
  --force-with-lease  Override the risk gate as described above.

Environment:
  DEV_FOLDER               Workspace folder to scan (default: ~/projects).
  GIT_TOOLKIT_CONCURRENCY  Default concurrency for every command.`,
    );
  concurrencyOption(cmd, 8, "How many repositories to push in parallel.");
  cmd.option("--set-upstream", "Set upstream when pushing a branch without one.", false);
  cmd.option(
    "--force-with-lease",
    "Push risky (in-progress/diverged) repositories with --force-with-lease.",
    false,
  );
  cmd.action(async (options) => {
    exitWith(
      await pushAll.run({
        concurrencyLimit: options.concurrencyLimit,
        setUpstream: options.setUpstream === true,
        forceWithLease: options.forceWithLease === true,
      }),
    );
  });
}

{
  const cmd = program.command("stale-repos");
  cmd
    .description("Report repositories under the workspace folder by last commit date, oldest first.")
    .addHelpText(
      "after",
      `Update phase (unless --no-update): fetch --prune plus a fast-forward-only
pull of the current branch — never switches branches, never stashes.

Report: for every repository, the date of the last commit across ALL branches
(so a stale master with a fresh feature branch is not reported stale), sorted
oldest first. Repositories with no commit newer than --days are highlighted.

Environment:
  DEV_FOLDER               Workspace folder to scan (default: ~/projects).
  GIT_TOOLKIT_CONCURRENCY  Default concurrency for every command.`,
    );
  cmd.option("--days <n>", "Highlight repositories untouched for this many days.", parsePositiveInt, 30);
  concurrencyOption(cmd, 4, "How many repositories to update/measure in parallel.");
  cmd.option(
    "--no-update",
    "Skip the update phase (fetch --prune + ff-only pull of the current branch).",
  );
  cmd.action(async (options) => {
    exitWith(
      await staleRepos.run({
        days: options.days,
        concurrencyLimit: options.concurrencyLimit,
        update: options.update !== false,
      }),
    );
  });
}

function resolveProtocol(options: { ssh?: boolean; https?: boolean }): "ssh" | "https" {
  if (options.https && !options.ssh) return "https";
  if (options.ssh && !options.https) return "ssh";
  return protocolDefault();
}

function exitWith(result: void | number): void {
  if (typeof result === "number") process.exitCode = result;
}

function fatal(error: unknown): never {
  const err = error as { message?: string; stderr?: string };
  let message = err?.message ?? String(error);
  if (err?.stderr) message += `\n${String(err.stderr).trim()}`;
  console.error(`${chalk.red("Fatal error:")} ${message}`);
  process.exit(1);
}

process.on("SIGINT", () => {
  stopActiveProgress();
  process.exit(130);
});

// Command wiring registers the active progress controller with the UI module
// so SIGINT can stop rendering cleanly; commands call setActiveProgress()
// themselves once implemented (wave 2).
setActiveProgress(null);

try {
  await program.parseAsync(process.argv);
} catch (error) {
  fatal(error);
}
