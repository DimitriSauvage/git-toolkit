import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  branchExists,
  currentBranch,
  isDirty,
  lastCommitDate,
  porcelainCounts,
} from "../../src/core/git.js";
import { commitAll, git, makeDirty, makeRepo, tmpDir } from "../helpers/fixture.js";

describe("porcelainCounts and isDirty", () => {
  it("reports a clean repo as zero counts", async () => {
    const repo = await makeRepo(path.join(tmpDir("counts"), "clean"));
    expect(await porcelainCounts(repo)).toEqual({ staged: 0, unstaged: 0, untracked: 0 });
    expect(await isDirty(repo)).toBe(false);
  });

  it("counts staged, unstaged and untracked separately", async () => {
    const repo = await makeRepo(path.join(tmpDir("counts"), "dirty"));
    const expected = await makeDirty(repo);
    expect(await porcelainCounts(repo)).toEqual(expected);
    expect(await isDirty(repo)).toBe(true);
  });
});

describe("currentBranch", () => {
  it("returns the checked-out branch", async () => {
    const repo = await makeRepo(path.join(tmpDir("branch"), "repo"));
    expect(await currentBranch(repo)).toBe("main");
  });

  it("returns null when detached", async () => {
    const repo = await makeRepo(path.join(tmpDir("branch"), "detached"));
    await git(["checkout", "-q", "--detach"], { cwd: repo });
    expect(await currentBranch(repo)).toBeNull();
  });
});

describe("branchExists", () => {
  it("detects existing and missing local branches", async () => {
    const repo = await makeRepo(path.join(tmpDir("exists"), "repo"));
    await commitAll(repo, "second", { "f.txt": "x\n" });
    await git(["branch", "feature"], { cwd: repo });
    expect(await branchExists(repo, "feature")).toBe(true);
    expect(await branchExists(repo, "nope")).toBe(false);
  });
});

describe("lastCommitDate", () => {
  it("returns a recent commit date", async () => {
    const repo = await makeRepo(path.join(tmpDir("date"), "repo"));
    const date = await lastCommitDate(repo);
    expect(date).toBeInstanceOf(Date);
    expect(Date.now() - date!.getTime()).toBeLessThan(60_000);
  });

  it("returns null in a repo without commits", async () => {
    const dir = tmpDir("date");
    fs.mkdirSync(dir, { recursive: true });
    await git(["init", "-q", "-b", "main"], { cwd: dir });
    await git(["config", "user.email", "test@example.com"], { cwd: dir });
    await git(["config", "user.name", "Test"], { cwd: dir });
    expect(await lastCommitDate(dir)).toBeNull();
  });
});
