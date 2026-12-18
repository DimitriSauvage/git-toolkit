import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fetchRepo } from "../../src/commands/fetch-all.js";
import {
  git,
  makeRepo,
  makeBareRemote,
  commitAll,
  tmpDir,
} from "../helpers/fixture.js";

const dirs: string[] = [];

function freshDir(label: string): string {
  const dir = tmpDir(label);
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("fetchRepo", () => {
  it("succeeds on a repo with a bare remote", async () => {
    const base = freshDir("fetch-ok");
    const remote = await makeBareRemote(base);
    const repo = await makeRepo(path.join(base, "repo"));
    await git(["remote", "add", "origin", remote], { cwd: repo });
    await git(["push", "-q", "-u", "origin", "main"], { cwd: repo });

    const result = await fetchRepo({ name: "repo", path: repo });
    expect(result.ok).toBe(true);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(result.reason).toBeUndefined();
  });

  it("fails with a reason on a repo whose origin is unreachable", async () => {
    const base = freshDir("fetch-noremote");
    const repo = await makeRepo(path.join(base, "repo"));
    await git(["remote", "add", "origin", path.join(base, "missing.git")], { cwd: repo });

    const result = await fetchRepo({ name: "repo", path: repo });
    expect(result.ok).toBe(false);
    expect(result.reason).toBeTruthy();
    expect(typeof result.durationMs).toBe("number");
  });

  it("does not change any branch", async () => {
    const base = freshDir("fetch-noop");
    const remote = await makeBareRemote(base);
    const repo = await makeRepo(path.join(base, "repo"));
    await git(["remote", "add", "origin", remote], { cwd: repo });
    await git(["push", "-q", "-u", "origin", "main"], { cwd: repo });
    await commitAll(repo, "second", { "b.txt": "b\n" });

    const before = await git(
      ["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads"],
      { cwd: repo },
    );
    await fetchRepo({ name: "repo", path: repo });
    const after = await git(
      ["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads"],
      { cwd: repo },
    );
    expect(after.stdout.trim()).toBe(before.stdout.trim());
  });
});
