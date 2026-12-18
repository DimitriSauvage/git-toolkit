import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { syncRepo } from "../../src/commands/sync-all.js";
import { commitAll, git, makeBareRemote, makeDirty, tmpDir } from "../helpers/fixture.js";

async function setupPair(base: string, name: string): Promise<{ pusher: string; work: string }> {
  const remote = await makeBareRemote(base, "origin.git");
  const pusher = path.join(base, `${name}-pusher`);
  await git(["clone", "-q", remote, pusher]);
  await git(["config", "user.email", "test@example.com"], { cwd: pusher });
  await git(["config", "user.name", "Test"], { cwd: pusher });
  await commitAll(pusher, "initial", { "README.md": "test\n" });
  await git(["push", "-q", "-u", "origin", "main"], { cwd: pusher });

  const work = path.join(base, name);
  await git(["clone", "-q", remote, work]);
  await git(["config", "user.email", "test@example.com"], { cwd: work });
  await git(["config", "user.name", "Test"], { cwd: work });
  return { pusher, work };
}

describe("syncRepo", () => {
  it("updates the target branch and returns to the initial branch", async () => {
    const base = tmpDir("sync-all");
    const { pusher, work } = await setupPair(base, "restore");

    await git(["checkout", "-q", "-b", "feature"], { cwd: work });
    // The engine prunes local branches that no longer exist on origin, so the
    // feature branch must exist remotely to survive the sync.
    await git(["push", "-q", "origin", "feature"], { cwd: work });
    await commitAll(pusher, "remote work", { "remote.txt": "remote\n" });
    await git(["push", "-q", "origin", "main"], { cwd: pusher });

    const summary = await syncRepo({ name: "restore", path: work });

    expect(summary.success).toBe(true);
    expect(summary.initialBranch).toBe("feature");
    expect(summary.targetBranch).toBe("main");
    expect(summary.isBranchPruned).toBe(false);
    expect(summary.behindBy).toBe(1);
    // target branch was fast-forwarded to the remote state
    const mainSha = await git(["rev-parse", "main"], { cwd: work });
    const originMainSha = await git(["rev-parse", "origin/main"], { cwd: work });
    expect(mainSha.stdout.trim()).toBe(originMainSha.stdout.trim());
    // and the user is back on the initial branch
    expect((await git(["branch", "--show-current"], { cwd: work })).stdout.trim()).toBe("feature");
  });

  it("computes how far the initial branch is behind the target", async () => {
    const base = tmpDir("sync-all");
    const { pusher, work } = await setupPair(base, "behind");

    await git(["checkout", "-q", "-b", "feature"], { cwd: work });
    await git(["push", "-q", "origin", "feature"], { cwd: work });
    await commitAll(pusher, "c1", { "c1.txt": "1\n" });
    await commitAll(pusher, "c2", { "c2.txt": "2\n" });
    await git(["push", "-q", "origin", "main"], { cwd: pusher });

    const summary = await syncRepo({ name: "behind", path: work });

    expect(summary.success).toBe(true);
    expect(summary.behindBy).toBe(2);
  });

  it("reports zero behind when the initial branch is up to date", async () => {
    const base = tmpDir("sync-all");
    const { work } = await setupPair(base, "uptodate");

    const summary = await syncRepo({ name: "uptodate", path: work });
    expect(summary.success).toBe(true);
    expect(summary.behindBy).toBe(0);
  });

  it("flags the initial branch as pruned when it no longer exists on origin", async () => {
    const base = tmpDir("sync-all");
    const { pusher, work } = await setupPair(base, "pruned");

    await git(["branch", "feature"], { cwd: work });
    await git(["push", "-q", "origin", "feature"], { cwd: work });
    await git(["push", "-q", "origin", "--delete", "feature"], { cwd: pusher });
    await git(["checkout", "-q", "feature"], { cwd: work });
    await git(["fetch", "-q", "origin", "--prune"], { cwd: work });

    const summary = await syncRepo({ name: "pruned", path: work });

    expect(summary.success).toBe(true);
    expect(summary.initialBranch).toBe("feature");
    expect(summary.isBranchPruned).toBe(true);
    // stays on the target branch after a pruned branch
    expect((await git(["branch", "--show-current"], { cwd: work })).stdout.trim()).toBe("main");
    expect(await git(["show-ref", "--verify", "refs/heads/feature"], { cwd: work, allowFail: true }))
      .toMatchObject({ stdout: "" });
  });

  it("stashes dirty changes and restores them on the initial branch", async () => {
    const base = tmpDir("sync-all");
    const { pusher, work } = await setupPair(base, "stash");

    await git(["checkout", "-q", "-b", "feature"], { cwd: work });
    await git(["push", "-q", "origin", "feature"], { cwd: work });
    await commitAll(pusher, "remote work", { "remote.txt": "remote\n" });
    await git(["push", "-q", "origin", "main"], { cwd: pusher });
    await makeDirty(work);

    const summary = await syncRepo({ name: "stash", path: work });

    expect(summary.success).toBe(true);
    expect(summary.stashed).toBe(true);
    // stash was popped back on the initial branch: local changes are present again
    expect((await git(["status", "--porcelain"], { cwd: work })).stdout).not.toBe("");
    expect(fs.readFileSync(path.join(work, "README.md"), "utf8")).toContain("modified");
    expect((await git(["branch", "--show-current"], { cwd: work })).stdout.trim()).toBe("feature");
  });

  it("fails when there is no main or master branch", async () => {
    const base = tmpDir("sync-all");
    const work = path.join(base, "trunkonly");
    fs.mkdirSync(work, { recursive: true });
    await git(["init", "-q", "-b", "trunk"], { cwd: work });
    await git(["config", "user.email", "test@example.com"], { cwd: work });
    await git(["config", "user.name", "Test"], { cwd: work });
    await commitAll(work, "init", { "README.md": "test\n" });

    const summary = await syncRepo({ name: "trunkonly", path: work });

    expect(summary.success).toBe(false);
    expect(summary.error).toBe("No main or master branch found");
  });

  it("fails with git's stderr when origin is missing", async () => {
    const base = tmpDir("sync-all");
    const work = path.join(base, "noorigin");
    fs.mkdirSync(work, { recursive: true });
    await git(["init", "-q", "-b", "main"], { cwd: work });
    await git(["config", "user.email", "test@example.com"], { cwd: work });
    await git(["config", "user.name", "Test"], { cwd: work });
    await commitAll(work, "init", { "README.md": "test\n" });

    const summary = await syncRepo({ name: "noorigin", path: work });

    expect(summary.success).toBe(false);
    expect(summary.error).toContain("origin");
  });
});
