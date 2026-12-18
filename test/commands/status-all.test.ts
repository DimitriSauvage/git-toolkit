import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { inspectRepository } from "../../src/commands/status-all.js";
import type * as coreGit from "../../src/core/git.js";
import {
  commitAll,
  git,
  makeBareRemote,
  makeDirty,
  makeRepo,
  tmpDir,
} from "../helpers/fixture.js";
import type { RepoRef } from "../../src/core/workspace.js";

const failureSwitch = vi.hoisted(() => ({ throwCounts: false }));

vi.mock("../../src/core/git.js", async (importOriginal) => {
  const actual = await importOriginal<typeof coreGit>();
  return {
    ...actual,
    // Seam for the failure-mapping test: real git cannot fail through the
    // soft tryGit() layer, so injection is the only way to reach the catch.
    async porcelainCounts(cwd: string) {
      if (failureSwitch.throwCounts) throw new Error("boom: counts unavailable");
      return actual.porcelainCounts(cwd);
    },
  };
});

const ref = (name: string, dir: string): RepoRef => ({ name, path: dir });

describe("inspectRepository", () => {
  it("short-circuits a clean repository on its default branch", async () => {
    const dir = await makeRepo(path.join(tmpDir("status-clean"), "alpha"));

    const status = await inspectRepository(ref("alpha", dir));
    expect(status.success).toBe(true);
    expect(status.currentBranch).toBe("main");
    expect(status.defaultBranch).toBe("main");
    expect(status.isOnDefaultBranch).toBe(true);
    expect(status.changes).toEqual({ staged: 0, unstaged: 0, untracked: 0 });
    expect(status.unpushed).toEqual({ count: 0, hasUpstream: true });
  });

  it("counts staged, unstaged and untracked changes off the default branch", async () => {
    const dir = await makeRepo(path.join(tmpDir("status-dirty"), "beta"));
    await git(["switch", "-q", "-c", "dev"], { cwd: dir });
    const expected = await makeDirty(dir);

    const status = await inspectRepository(ref("beta", dir));
    expect(status.isOnDefaultBranch).toBe(false);
    expect(status.currentBranch).toBe("dev");
    expect(status.changes).toEqual(expected);
    // No upstream and no origin/<default>: local main is the fallback base,
    // and the branch has no commits yet.
    expect(status.unpushed).toEqual({ count: 0, hasUpstream: false });
  });

  it("counts unpushed commits against the configured upstream", async () => {
    const base = tmpDir("status-upstream");
    const remote = await makeBareRemote(base);
    const dir = await makeRepo(path.join(base, "gamma"));
    await git(["remote", "add", "origin", remote], { cwd: dir });
    await git(["push", "-q", "-u", "origin", "main"], { cwd: dir });
    await git(["switch", "-q", "-c", "topic"], { cwd: dir });
    await commitAll(dir, "topic commit", { "t.txt": "t\n" });
    await git(["push", "-q", "-u", "origin", "topic"], { cwd: dir });
    await commitAll(dir, "second topic commit", { "t2.txt": "t2\n" });

    const status = await inspectRepository(ref("gamma", dir));
    expect(status.unpushed).toEqual({ count: 1, hasUpstream: true });
  });

  it("falls back to origin/<default> for unpublished local branches", async () => {
    const base = tmpDir("status-fallback");
    const remote = await makeBareRemote(base);
    const dir = await makeRepo(path.join(base, "delta"));
    await git(["remote", "add", "origin", remote], { cwd: dir });
    await git(["push", "-q", "origin", "main"], { cwd: dir });
    await git(["switch", "-q", "-c", "local-only"], { cwd: dir });
    await commitAll(dir, "one", { "a.txt": "a\n" });
    await commitAll(dir, "two", { "b.txt": "b\n" });

    const status = await inspectRepository(ref("delta", dir));
    expect(status.isOnDefaultBranch).toBe(false);
    expect(status.unpushed).toEqual({ count: 2, hasUpstream: false });
  });

  it("labels a detached HEAD from the short sha and skips upstream checks", async () => {
    const dir = await makeRepo(path.join(tmpDir("status-detached"), "epsilon"));
    await git(["checkout", "-q", "--detach"], { cwd: dir });

    const status = await inspectRepository(ref("epsilon", dir));
    expect(status.success).toBe(true);
    expect(status.currentBranch).toMatch(/^DETACHED \([0-9a-f]+\)$/);
    expect(status.isOnDefaultBranch).toBe(false);
    expect(status.unpushed).toEqual({ count: 0, hasUpstream: false });
  });

  it("maps inspection failures to success:false with an error", async () => {
    const dir = await makeRepo(path.join(tmpDir("status-fail"), "zeta"));
    await git(["switch", "-q", "-c", "dev"], { cwd: dir });
    failureSwitch.throwCounts = true;
    try {
      const status = await inspectRepository(ref("zeta", dir));
      expect(status.success).toBe(false);
      expect(status.error).toContain("boom");
      expect(status.currentBranch).toBe("ERROR");
      expect(status.changes).toEqual({ staged: 0, unstaged: 0, untracked: 0 });
    } finally {
      failureSwitch.throwCounts = false;
    }
  });
});
