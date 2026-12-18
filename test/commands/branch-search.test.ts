import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { findBranchMatches } from "../../src/commands/branch-search.js";
import { discoverRepos, type RepoRef } from "../../src/core/workspace.js";
import {
  commitAll,
  git,
  makeBareRemote,
  makeRepo,
  tmpDir,
} from "../helpers/fixture.js";

const execFileAsync = promisify(execFile);
describe("findBranchMatches", () => {
  it("matches local branches exactly", async () => {
    const tmp = tmpDir("search-local");
    await makeRepo(path.join(tmp, "alpha"));
    await makeRepo(path.join(tmp, "beta"));

    const repos = discoverRepos(tmp);
    const matches = await findBranchMatches(repos, "main", {
      exact: true,
      concurrency: 2,
    });
    expect(matches).toEqual(["alpha", "beta"]);
  });

  it("matches a remote leaf name exactly and ignores origin/HEAD", async () => {
    const tmp = tmpDir("search-remote");
    const remote = await makeBareRemote(tmp);
    const dir = path.join(tmp, "gamma");
    await makeRepo(dir);
    await git(["remote", "add", "origin", remote], { cwd: dir });
    await git(["push", "-q", "origin", "main"], { cwd: dir });
    await git(["checkout", "-q", "-b", "feature/x"], { cwd: dir });
    await commitAll(dir, "wip", { "x.txt": "x\n" });
    await git(["push", "-q", "-u", "origin", "feature/x"], { cwd: dir });
    await git(["checkout", "-q", "main"], { cwd: dir });
    await git(["branch", "-q", "-D", "feature/x"], { cwd: dir });
    await git(["remote", "set-head", "origin", "main"], { cwd: dir });

    const repos = discoverRepos(tmp);
    const leafMatch = await findBranchMatches(repos, "feature/x", {
      exact: true,
      concurrency: 2,
    });
    expect(leafMatch).toEqual(["gamma"]);

    // refs/remotes/origin/HEAD must never match, even by short name "origin".
    const headMatch = await findBranchMatches(repos, "origin", {
      exact: true,
      concurrency: 2,
    });
    expect(headMatch).toEqual([]);
  });

  it("fuzzy matching is case-insensitive over the short name", async () => {
    const tmp = tmpDir("search-fuzzy");
    const dir = path.join(tmp, "delta");
    await makeRepo(dir);
    await git(["checkout", "-q", "-b", "FeatureCamel"], { cwd: dir });

    const repos = discoverRepos(tmp);
    const matches = await findBranchMatches(repos, "feature", {
      exact: false,
      concurrency: 2,
    });
    expect(matches).toEqual(["delta"]);
  });

  it("returns empty when nothing matches", async () => {
    const tmp = tmpDir("search-none");
    await makeRepo(path.join(tmp, "alpha"));

    const repos = discoverRepos(tmp);
    const matches = await findBranchMatches(repos, "zzz-nonexistent", {
      exact: false,
      concurrency: 2,
    });
    expect(matches).toEqual([]);
  });

  it("stays safe on repositories that cannot list refs", async () => {
    const tmp = tmpDir("search-broken");
    await makeRepo(path.join(tmp, "alpha"));

    const gone: RepoRef[] = [{ name: "gone", path: path.join(tmp, "gone") }];
    const matches = await findBranchMatches(gone, "main", {
      exact: true,
      concurrency: 2,
    });
    expect(matches).toEqual([]);
  });

  // Regression: the stdout→stderr hijack must be restored BEFORE the result
  // lines print. Under the old fire-and-forget stop() the results leaked to
  // stderr, breaking `git switch-all`'s consumption of this output. Spawned
  // as a real subprocess because vitest intercepts console.log in-process.
  it("writes ONLY the result lines to stdout (progress goes to stderr)", async () => {
    const tmp = tmpDir("search-stdout");
    await makeRepo(path.join(tmp, "alpha"));

    const repoRoot = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
    const { stdout } = await execFileAsync(
      path.join(repoRoot, "node_modules", ".bin", "tsx"),
      [path.join(repoRoot, "bin", "gtk.ts"), "branch-search", "main", "--exact"],
      { env: { ...process.env, DEV_FOLDER: tmp }, maxBuffer: 10 * 1024 * 1024 },
    );
    expect(stdout).toBe("alpha\n");
  });
});
