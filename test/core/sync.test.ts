import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { syncRepository } from "../../src/core/sync.js";
import { commitAll, git, makeBareRemote, tmpDir } from "../helpers/fixture.js";

async function cloneFromOrigin(base: string, name: string): Promise<string> {
  const remote = await makeBareRemote(base, "origin.git");
  const work = path.join(base, name);
  await git(["clone", "-q", remote, work]);
  await git(["config", "user.email", "test@example.com"], { cwd: work });
  await git(["config", "user.name", "Test"], { cwd: work });
  await commitAll(work, "initial", { "README.md": "test\n" });
  await git(["push", "-q", "-u", "origin", "main"], { cwd: work });
  return work;
}

describe("syncRepository", () => {
  it("syncs an up-to-date repo cleanly", async () => {
    const base = tmpDir("sync");
    const work = await cloneFromOrigin(base, "clean");
    const progress: string[] = [];
    const outcome = await syncRepository(work, { onProgress: (m) => progress.push(m) });
    expect(outcome).toMatchObject({
      ok: true,
      deletedBranches: [],
      branchDeletedRemotely: false,
      switchedToDefault: false,
      pullFailed: false,
      pullSkippedNoUpstream: false,
    });
    expect(progress[0]).toBe("Fetching and pruning...");
  });

  it("prunes stale local branches but keeps the default branch", async () => {
    const base = tmpDir("sync");
    const work = await cloneFromOrigin(base, "prune");
    await git(["branch", "gone"], { cwd: work });
    const outcome = await syncRepository(work);
    expect(outcome.ok).toBe(true);
    expect(outcome.deletedBranches).toEqual(["gone"]);
  });

  it("switches to default and deletes the branch when current branch was deleted remotely", async () => {
    const base = tmpDir("sync");
    const work = await cloneFromOrigin(base, "switched");
    await git(["push", "-q", "origin", "main:feature"], { cwd: work });
    await git(["fetch", "-q", "origin"], { cwd: work });
    await git(["checkout", "-q", "-b", "feature", "origin/feature"], { cwd: work });
    await git(["push", "-q", "origin", "--delete", "feature"], { cwd: work });
    const outcome = await syncRepository(work);
    expect(outcome.ok).toBe(true);
    expect(outcome.branchDeletedRemotely).toBe(true);
    expect(outcome.switchedToDefault).toBe(true);
    expect(outcome.deletedBranches).toContain("feature");
    expect(await git(["branch", "--show-current"], { cwd: work })).toMatchObject({
      stdout: "main",
    });
  });

  it("fails on a dirty repo whose current branch was deleted remotely", async () => {
    const base = tmpDir("sync");
    const work = await cloneFromOrigin(base, "dirty");
    await git(["push", "-q", "origin", "main:feature"], { cwd: work });
    await git(["fetch", "-q", "origin"], { cwd: work });
    await git(["checkout", "-q", "-b", "feature", "origin/feature"], { cwd: work });
    await git(["push", "-q", "origin", "--delete", "feature"], { cwd: work });
    fs.writeFileSync(path.join(work, "dirty.txt"), "x\n");
    const outcome = await syncRepository(work);
    expect(outcome.ok).toBe(false);
    expect(outcome.branchDeletedRemotely).toBe(true);
    expect(outcome.error).toBe("uncommitted changes; commit or stash before sync");
  });
});
