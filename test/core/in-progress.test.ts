import path from "node:path";
import { describe, expect, it } from "vitest";
import { inProgressOperation, parseInProgressOp } from "../../src/core/git.js";
import { commitAll, git, makeRepo, tmpDir } from "../helpers/fixture.js";

describe("parseInProgressOp", () => {
  it("parses porcelain v2 in-progress headers", () => {
    expect(parseInProgressOp("# git.rebase\n# branch.head (detached)\n")).toBe("rebase");
    expect(parseInProgressOp("# git.merge\n")).toBe("merge");
    expect(parseInProgressOp("# git.cherry-pick abc123\n")).toBe("cherry-pick");
    expect(parseInProgressOp("# git.revert def456\n")).toBe("revert");
  });

  it("returns null for regular v2 output", () => {
    expect(parseInProgressOp("# branch.oid abc\n# branch.head main\n1 M N... file\n")).toBeNull();
  });

  it("does not confuse branch headers with git.* op headers", () => {
    expect(parseInProgressOp("# branch.ab +1 -0\n")).toBeNull();
  });
});

describe("inProgressOperation (real fixtures)", () => {
  it("detects an in-progress rebase and clears after abort", async () => {
    const repo = await makeRepo(path.join(tmpDir("op"), "rebase"));
    await git(["checkout", "-q", "-b", "side"], { cwd: repo });
    await commitAll(repo, "side edit", { "f.txt": "side\n" });
    await git(["checkout", "-q", "main"], { cwd: repo });
    await commitAll(repo, "main edit", { "f.txt": "main\n" });
    await git(["rebase", "side"], { cwd: repo, allowFail: true });
    expect(await inProgressOperation(repo)).toBe("rebase");
    await git(["rebase", "--abort"], { cwd: repo, allowFail: true });
    expect(await inProgressOperation(repo)).toBeNull();
  });

  it("detects an in-progress merge", async () => {
    const repo = await makeRepo(path.join(tmpDir("op"), "merge"));
    await git(["checkout", "-q", "-b", "side"], { cwd: repo });
    await commitAll(repo, "side edit", { "f.txt": "side\n" });
    await git(["checkout", "-q", "main"], { cwd: repo });
    await commitAll(repo, "main edit", { "f.txt": "main\n" });
    await git(["merge", "side"], { cwd: repo, allowFail: true });
    expect(await inProgressOperation(repo)).toBe("merge");
    await git(["merge", "--abort"], { cwd: repo, allowFail: true });
    expect(await inProgressOperation(repo)).toBeNull();
  });

  it("returns null for a clean repo", async () => {
    const repo = await makeRepo(path.join(tmpDir("op"), "clean"));
    expect(await inProgressOperation(repo)).toBeNull();
  });
});
