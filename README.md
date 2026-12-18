# git-toolkit

Workspace-wide git helpers exposed as git subcommands. One shared codebase
(TypeScript, bundled to a single `dist/cli.mjs`) behind a self-healing shell
launcher.

## Install

```sh
git clone git@github.com:DimitriSauvage/git-toolkit.git ~/projects/git-toolkit
# that's it — the first use of any command finishes setup automatically
```

`bin/gtk` self-heals: on first use it runs `npm ci` (when `node_modules` is
missing) and builds `dist/cli.mjs` with esbuild; it rebuilds automatically
whenever `HEAD` changed since the last build (a `dist/.stamp-<hash>` marker
tracks the built commit — a code-only `git pull` of the toolkit triggers a
rebuild too). The same launcher falls back to `npx tsx bin/gtk.ts` when a
build is impossible (no network), so commands keep working.

Aliases (as configured in `~/.gitconfig`):

```ini
[alias]
	branch-search = "!f() { ~/projects/git-toolkit/bin/gtk branch-search \"$@\"; }; f"
	clone-all     = "!f() { ~/projects/git-toolkit/bin/gtk clone-all \"$@\"; }; f"
	status-all    = "!f() { ~/projects/git-toolkit/bin/gtk status-all \"$@\"; }; f"
	switch-all    = "!f() { ~/projects/git-toolkit/bin/gtk switch-all \"$@\"; }; f"
	sync-all      = "!f() { ~/projects/git-toolkit/bin/gtk sync-all --concurrency-limit=30 \"$@\"; }; f"
	sync          = "!f() { ~/projects/git-toolkit/bin/gtk sync \"$@\"; }; f"
	fetch-all     = "!f() { ~/projects/git-toolkit/bin/gtk fetch-all \"$@\"; }; f"
	push-all      = "!f() { ~/projects/git-toolkit/bin/gtk push-all \"$@\"; }; f"
	stale-repos   = "!f() { ~/projects/git-toolkit/bin/gtk stale-repos \"$@\"; }; f"
```

Or as a shell alias: `alias gtk='~/projects/git-toolkit/bin/gtk'`.

`git <command> --help` (or `-h`) always works and is the authoritative
reference — the help text below is reproduced there.

## Environment variables

| Variable                  | Meaning                                                                  | Default          |
| ------------------------- | ------------------------------------------------------------------------ | ---------------- |
| `DEV_FOLDER`              | Workspace folder all commands scan / clone into                          | `~/projects`     |
| `GITHUB_DEFAULT_USERNAME` | Account assumed by `clone-all` when several gh accounts exist            | —                |
| `GIT_TOOLKIT_CONCURRENCY` | Global default for every `--concurrency-limit` (integer >= 1)            | per command      |
| `GIT_TOOLKIT_PROTOCOL`    | Default clone protocol (`ssh` or `https`)                                | `ssh`            |
| `NO_COLOR`                | Disable colored output (honored by chalk)                                | colors on        |

Precedence: CLI flag > environment variable > per-command default.
Commented copies of the defaults live in `~/.bash_aliases` — uncomment to
override.

# Commands

## `branch-search <query>`

Searches every repository under `DEV_FOLDER` for local **and** remote
branches matching `<query>`, and prints the names of the matching
repositories, sorted, one per line.

| Option                 | Meaning                                                              | Default |
| ---------------------- | -------------------------------------------------------------------- | ------- |
| `-e, --exact`          | Match the short branch name **or** the remote leaf exactly (`origin/foo` → `foo`) | fuzzy |
| `--concurrency-limit <n>` | Repositories inspected in parallel                                | `8` / `GIT_TOOLKIT_CONCURRENCY` |

- Fuzzy match: case-insensitive substring over the short name.
- Symbolic remote `HEAD` pointers (`origin/HEAD`) are never matched.
- stdout carries **only** result lines (progress rendering goes to stderr),
  so the output is pipe-safe — this is what `switch-all` consumes.

```sh
git branch-search refactor          # any branch containing "refactor"
git branch-search feature/login -e  # exactly feature/login or */feature/login
```

## `clone-all`

Discovers all repositories accessible to your authenticated `gh` accounts
and clones the missing ones into `DEV_FOLDER`.

| Option             | Meaning                                                              | Default |
| ------------------ | -------------------------------------------------------------------- | ------- |
| `-u, --user <name>` | Restrict to the gh account with this username                       | see below |
| `--all`            | Use **all** authenticated accounts, no prompt                        | —      |
| `--org <name>`     | List repos of an organization instead of user repos                  | —      |
| `--include-archived` | Also list archived repositories                                    | skipped |
| `--ssh` / `--https` | Clone protocol                                                      | `ssh` / `GIT_TOOLKIT_PROTOCOL` |
| `-n, --dry-run`    | List what would be cloned/skipped, clone nothing                     | —      |
| `--concurrency-limit <n>` | Parallel clones                                               | `4` / `GIT_TOOLKIT_CONCURRENCY` |

Multi-account safety: with more than one authenticated gh account and no
`--user`, no `--all` and no `GITHUB_DEFAULT_USERNAME`, the command refuses
to guess and **defaults to a dry-run**, listing the detected accounts —
choose one explicitly (or set `GITHUB_DEFAULT_USERNAME`) to clone.

Existing destinations are skipped: a directory containing `.git`
(`already exists`) or a non-git directory with the repo's name. Every clone
prints one line with a live spinner and percent when git reports it; the
final box summarizes Cloned / Skipped / Failed.

```sh
git clone-all                       # default account, ssh, all repos
git clone-all --dry-run             # see the plan first
git clone-all --user=dsauvage --org beetween --https
```

## `status-all`

Shows which repositories are off their default branch, what they contain
and how far they diverge.

| Option                 | Meaning                                        | Default |
| ---------------------- | ---------------------------------------------- | ------- |
| `--concurrency-limit <n>` | Repositories inspected in parallel          | `8` / `GIT_TOOLKIT_CONCURRENCY` |

Per repository: default branch resolution is `origin/HEAD` → `main` →
`master`. Repositories cleanly on the default branch are only counted.
Others appear in a table with: current branch (and its base), uncommitted
changes split into staged / modified / untracked, and unpushed commits —
counted against the upstream when it exists, otherwise against
`origin/<default>` (or the local default branch for unpublished branches).
Detached HEAD shows as `DETACHED (<sha>)`. Inspection failures are listed
at the end.

```sh
git status-all
git status-all --concurrency-limit=16
```

## `switch-all <branch>`

Switches every repository that **has** `<branch>` to it, auto-stashing
local changes along the way.

| Option                    | Meaning                                        | Default |
| ------------------------- | ---------------------------------------------- | ------- |
| `--concurrency-limit <n>` | Repositories **switched** in parallel          | `8` / `GIT_TOOLKIT_CONCURRENCY` |
| `--search-concurrency <n>` | Repositories **searched** in parallel (independent pool — the old script shared one flag for both) | `8` / `GIT_TOOLKIT_CONCURRENCY` |

The search phase is the exact-match branch search (local + remote branches;
`git switch` also creates a local branch from `origin/<branch>` when only
the remote side exists). Per repository:

1. Already on `<branch>` → reported, nothing happens.
2. Dirty worktree → `git stash push -u -m "git-switch-all: auto-stash before
   switching to <branch>"`, then `git switch`, then `git stash pop`.
   If the pop conflicts, the stash is **kept** and the line warns about it —
   nothing is ever dropped.
3. Switch failures (e.g. branch gone on the remote) are reported per repo;
   the run never stops.

```sh
git switch-all main
git switch-all sprint-42 --search-concurrency=16
```

## `sync-all`

Brings every repository's target (default) branch up to date, then reports
how far your working branches drifted.

| Option                 | Meaning                                        | Default |
| ---------------------- | ---------------------------------------------- | ------- |
| `--concurrency-limit <n>` | Repositories synced in parallel             | `4` / `GIT_TOOLKIT_CONCURRENCY` (your alias passes 30) |

Per repository, in order:

1. Resolve the target branch (`origin/HEAD` → `main` → `master`).
2. Dirty worktree → `git stash` (tracked changes only).
3. Not on target → `git checkout` the target branch.
4. Run the shared sync engine: `git fetch origin --prune`, then
   `git pull` (your `pull.rebase = true` applies), then prune local branches
   deleted on the remote.
5. Original branch still exists → switch back to it; it was merged and
   pruned → stay on target, flagged `isBranchPruned`.
6. Stashed → `git stash pop` (when not pruned; a pop failure is tolerated
   and reported, changes stay in the stash).
7. Report how many commits your branch is behind target (`rev-list`).

Never force-pushes, never rebases interactively, never deletes data beyond
`git branch -D` of branches gone from the remote. Summary sections:
Updated / Needing Rebase (branch behind target) / Failed.

```sh
git sync-all
git sync-all --concurrency-limit=8
```

## `sync`

Runs the same sync engine on the **current** repository only (replaces the
old standalone `git-sync.ts`).

1. `git fetch origin --prune`.
2. If the current branch was deleted on the remote: with a dirty worktree
   → red error, exit 1 (you must commit or stash); clean → checkout the
   default branch.
3. `git pull` when an upstream exists (skip + notice otherwise).
4. Delete local branches that no longer exist on the remote (default branch
   and the checked-out branch excluded, `-D`).

Exit codes: `0` clean, `1` pull failed or the dirty-deleted-branch case.

```sh
cd some-repo && git sync
```

## `fetch-all`

`git fetch --prune` in every repository, in parallel. No checkout, no
stash, no pull, no merge — the cheap way to refresh everything before
`status-all` or `stale-repos`.

| Option                 | Meaning                                        | Default |
| ---------------------- | ---------------------------------------------- | ------- |
| `--concurrency-limit <n>` | Repositories fetched in parallel            | `8` / `GIT_TOOLKIT_CONCURRENCY` |

```sh
git fetch-all
```

## `push-all`

Pushes every repository that has unpushed commits — with a **risk gate**.

| Option                | Meaning                                        | Default |
| --------------------- | ---------------------------------------------- | ------- |
| `--set-upstream`      | Also push local-only branches and set upstream | off     |
| `--force-with-lease`  | Override the gate: risky repos pushed with `--force-with-lease` | off |
| `--concurrency-limit <n>` | Repositories pushed in parallel            | `8` / `GIT_TOOLKIT_CONCURRENCY` |

Phase 1 (read-only, nothing is pushed) checks every repository for:

- **In-progress operations** — rebase, merge, cherry-pick, revert.
- **Divergence** — the local branch and its upstream both advanced
  (ahead > 0 and behind > 0): the signature of a rebase/rewrite that has
  never been pushed.

If **any** repository is risky: a warning lists each one with its state and
the whole run aborts — **zero repositories are pushed**. There is never a
partial push.

Phase 2 (with `--force-with-lease`, or when nothing is risky): clean
repositories get a normal `git push`; risky ones get
`git push --force-with-lease`, which can never clobber a commit someone
else pushed to the remote in the meantime (the lease fails instead).
`--set-upstream` additionally pushes local-only branches and sets upstream.
Repositories with no upstream and no `--set-upstream`, detached HEAD, and
up-to-date branches are skipped with a reason.

```sh
git push-all                       # gated: aborts if any repo is risky
git push-all --set-upstream        # also push local-only branches
git push-all --force-with-lease    # deliberate override, no warning
```

## `stale-repos`

Reports how long ago each repository last saw a commit — across **all**
branches, local and freshly fetched remotes — to find dormant checkouts.

| Option                 | Meaning                                        | Default |
| ---------------------- | ---------------------------------------------- | ------- |
| `--days <n>`           | Highlight repos idle longer than n days        | `30`    |
| `--no-update`          | Skip the update phase, measure local state     | update on |
| `--concurrency-limit <n>` | Repositories updated/collected in parallel  | `4` / `GIT_TOOLKIT_CONCURRENCY` |

Update phase (on by default): `git fetch --prune` everywhere, then
`git pull --ff-only` on the current branch when it has an upstream and a
clean worktree. It **never** switches branches, never stashes, never
rebases; a dirty repository keeps its fetch, skips the pull and is still
reported. The report is read-only: table sorted oldest first, rows older
than `--days` highlighted.

```sh
git stale-repos                    # update + report, 30 days
git stale-repos --days=90 --no-update
```

## Development

```sh
npm install
npm run build      # esbuild → dist/cli.mjs
npm run typecheck  # tsc --noEmit
npm test           # vitest — unit tests + real git fixture repos
```

Layout: `bin/gtk.ts` (commander CLI) → `src/commands/` (one file per
command) → `src/core/` (`config` env/defaults, `git` execa wrappers,
`workspace` repo discovery + gh, `parallel` p-limit, `sync` shared engine,
`ui` listr2 progress + tables). Every command runs through the same
core — behaviors like branch resolution, porcelain parsing or the
concurrency pool exist exactly once.
