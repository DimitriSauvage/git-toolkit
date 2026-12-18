import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { switchRepoBranch } from "../../src/commands/switch-all.js";
import { currentBranch, porcelainCounts } from "../../src/core/git.js";
import {
  commitAll,
  git,
  makeDirty,
  makeRepo,
  tmpDir,
} from "../helpers/fixture.js";

describe("switchRepoBranch", () => {
  it("reports already-on without touching the worktree", async () => {
    const dir = await makeRepo(path.join(tmpDir("switch-same"), "r"));

    const result = await switchRepoBranch(dir, "main");
    expect(result).toEqual({ ok: true, message: "already on 'main'" });
  });

  it("switches a clean worktree to the target branch", async () => {
    const dir = await makeRepo(path.join(tmpDir("switch-clean"), "r"));
    await git(["switch", "-q", "-c", "feature/y"], { cwd: dir });
    await git(["switch", "-q", "main"], { cwd: dir });

    const result = await switchRepoBranch(dir, "feature/y");
    expect(result.ok).toBe(true);
    expect(result.message).toContain("switched 'main' → 'feature/y'");
    expect(await currentBranch(dir)).toBe("feature/y");
  });

  it("auto-stashes dirty worktrees and pops the changes after switching", async () => {
    const dir = await makeRepo(path.join(tmpDir("switch-dirty"), "r"));
    await git(["switch", "-q", "-c", "feature/z"], { cwd: dir });
    await git(["switch", "-q", "main"], { cwd: dir });
    const expected = await makeDirty(dir);

    const result = await switchRepoBranch(dir, "feature/z");
    expect(result.ok).toBe(true);
    expect(result.message).toContain("changes popped onto 'feature/z'");
    expect(await currentBranch(dir)).toBe("feature/z");
    expect(await porcelainCounts(dir)).toEqual(expected);
    expect((await git(["stash", "list"], { cwd: dir })).stdout.trim()).toBe("");
  });

  it("fails with git's first stderr line for a nonexistent branch", async () => {
    const dir = await makeRepo(path.join(tmpDir("switch-bad"), "r"));

    const result = await switchRepoBranch(dir, "no-such-branch");
    expect(result.ok).toBe(false);
    expect(result.message).toContain("failed:");
    expect(result.message).toContain("no-such-branch");
    expect(await currentBranch(dir)).toBe("main");
  });

  it("keeps the stash and still succeeds when the pop conflicts", async () => {
    const dir = await makeRepo(path.join(tmpDir("switch-conflict"), "r"));
    await commitAll(dir, "base", { "shared.txt": "base\n" });
    await git(["switch", "-q", "-c", "diverge"], { cwd: dir });
    await git(["switch", "-q", "main"], { cwd: dir });
    await commitAll(dir, "main side", { "shared.txt": "main\n" });
    await git(["switch", "-q", "diverge"], { cwd: dir });
    fs.writeFileSync(path.join(dir, "shared.txt"), "dirty\n");

    const result = await switchRepoBranch(dir, "main");
    expect(result.ok).toBe(true);
    expect(result.message).toContain("conflicts (kept in stash)");
    expect(await currentBranch(dir)).toBe("main");
    expect((await git(["stash", "list"], { cwd: dir })).stdout.trim()).not.toBe("");
  });
});
