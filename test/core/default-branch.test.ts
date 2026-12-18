import path from "node:path";
import { describe, expect, it } from "vitest";
import { defaultBranch } from "../../src/core/git.js";
import { commitAll, git, makeBareRemote, makeRepo, tmpDir } from "../helpers/fixture.js";

describe("defaultBranch precedence", () => {
  it("prefers origin/HEAD over local main/master", async () => {
    const base = tmpDir("default");
    const remote = await makeBareRemote(base, "origin.git");
    const work = path.join(base, "work");
    await git(["clone", "-q", remote, work]);
    await git(["config", "user.email", "test@example.com"], { cwd: work });
    await git(["config", "user.name", "Test"], { cwd: work });
    // Work on master (renamed from the unborn clone branch), push it, point
    // origin/HEAD at master — then create a local main that must lose.
    await commitAll(work, "on master", { "f.txt": "x\n" });
    await git(["branch", "-m", "master"], { cwd: work });
    await git(["push", "-q", "-u", "origin", "master"], { cwd: work });
    await git(["remote", "set-head", "origin", "master"], { cwd: work });
    await git(["branch", "main"], { cwd: work });
    expect(await defaultBranch(work)).toBe("master");
  });

  it("falls back to origin/HEAD's branch when set", async () => {
    const base = tmpDir("default");
    const remote = await makeBareRemote(base, "origin.git");
    const work = path.join(base, "work");
    await git(["clone", "-q", remote, work]);
    await git(["config", "user.email", "test@example.com"], { cwd: work });
    await git(["config", "user.name", "Test"], { cwd: work });
    await commitAll(work, "on main", { "f.txt": "x\n" });
    await git(["push", "-q", "origin", "main"], { cwd: work });
    expect(await defaultBranch(work)).toBe("main");
  });

  it("falls back to local main, then master", async () => {
    const repo = await makeRepo(path.join(tmpDir("default"), "main-only"));
    expect(await defaultBranch(repo)).toBe("main");

    const master = await makeRepo(path.join(tmpDir("default"), "master-only"), {
      branch: "master",
    });
    expect(await defaultBranch(master)).toBe("master");
  });

  it("returns null when neither remote HEAD, main nor master exists", async () => {
    const repo = await makeRepo(path.join(tmpDir("default"), "trunk"), { branch: "trunk" });
    expect(await defaultBranch(repo)).toBeNull();
  });
});
