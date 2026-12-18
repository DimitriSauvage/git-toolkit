import path from "node:path";
import { describe, expect, it } from "vitest";
import { aheadBehind } from "../../src/core/git.js";
import { commitAll, git, makeBareRemote, tmpDir } from "../helpers/fixture.js";

async function cloneWorkspace(base: string, name: string): Promise<string> {
  const remote = await makeBareRemote(base, "origin.git");
  const work = path.join(base, name);
  await git(["clone", "-q", remote, work]);
  await git(["config", "user.email", "test@example.com"], { cwd: work });
  await git(["config", "user.name", "Test"], { cwd: work });
  await commitAll(work, "initial", { "README.md": "test\n" });
  await git(["push", "-q", "-u", "origin", "main"], { cwd: work });
  return work;
}

describe("aheadBehind", () => {
  it("reports 0/0 when in sync with upstream", async () => {
    const base = tmpDir("ahead");
    const work = await cloneWorkspace(base, "sync");
    expect(await aheadBehind(work)).toEqual({ ahead: 0, behind: 0, hasUpstream: true });
  });

  it("reports ahead for unpushed local commits", async () => {
    const base = tmpDir("ahead");
    const work = await cloneWorkspace(base, "ahead");
    await commitAll(work, "local only", { "local.txt": "x\n" });
    expect(await aheadBehind(work)).toEqual({ ahead: 1, behind: 0, hasUpstream: true });
  });

  it("reports behind after fetching remote commits", async () => {
    const base = tmpDir("ahead");
    const work = await cloneWorkspace(base, "behind");
    const other = path.join(base, "other");
    await git(["clone", "-q", path.join(base, "origin.git"), other]);
    await git(["config", "user.email", "test@example.com"], { cwd: other });
    await git(["config", "user.name", "Test"], { cwd: other });
    await commitAll(other, "from other clone", { "other.txt": "y\n" });
    await git(["push", "-q", "origin", "main"], { cwd: other });
    await git(["fetch", "-q", "origin"], { cwd: work });
    expect(await aheadBehind(work)).toEqual({ ahead: 0, behind: 1, hasUpstream: true });
  });

  it("returns null without an upstream", async () => {
    const base = tmpDir("ahead");
    const remote = await makeBareRemote(base);
    const work = path.join(base, "noup");
    await git(["clone", "-q", remote, work]);
    expect(await aheadBehind(work)).toBeNull();
  });
});
