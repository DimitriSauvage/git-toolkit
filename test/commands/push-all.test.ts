import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { planPushes, executePushes } from "../../src/commands/push-all.js";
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

/** Clone a bare remote into a working repo with origin set up. */
async function cloneRepo(base: string, remote: string, name = "repo"): Promise<string> {
  const repo = path.join(base, name);
  await git(["clone", "-q", remote, repo], { cwd: base });
  await git(["config", "user.email", "test@example.com"], { cwd: repo });
  await git(["config", "user.name", "Test"], { cwd: repo });
  return repo;
}

function ref(repo: string): { name: string; path: string } {
  return { name: path.basename(repo), path: repo };
}

async function remoteTip(remote: string, branch = "main"): Promise<string> {
  const out = await git(["rev-parse", branch], { cwd: remote });
  return out.stdout.trim();
}

describe("planPushes", () => {
  it("marks a diverged branch as force-with-lease with diverged detail", async () => {
    const base = freshDir("push-diverged");
    const remote = await makeBareRemote(base);
    const origin = await makeRepo(path.join(base, "origin"));
    await git(["remote", "add", "origin", remote], { cwd: origin });
    await git(["push", "-q", "origin", "main"], { cwd: origin });

    const repo = await cloneRepo(base, remote);
    // Remote side advances.
    await git(["clone", "-q", remote, path.join(base, "other")], { cwd: base });
    const other = path.join(base, "other");
    await git(["config", "user.email", "test@example.com"], { cwd: other });
    await git(["config", "user.name", "Test"], { cwd: other });
    await commitAll(other, "remote-side commit", { "r.txt": "r\n" });
    await git(["push", "-q", "origin", "main"], { cwd: other });
    await git(["fetch", "-q", "origin"], { cwd: repo });
    // Local side rewrites its own last commit → diverged.
    await commitAll(repo, "local commit", { "l.txt": "l\n" });
    await git(["commit", "-q", "--amend", "-m", "local commit amended"], { cwd: repo });

    const plan = await planPushes([ref(repo)]);
    expect(plan).toHaveLength(1);
    expect(plan[0]!.action).toBe("force-with-lease");
    expect(plan[0]!.reason).toContain("diverged");
  });

  it("skips a repo in an in-progress operation", async () => {
    const base = freshDir("push-inprogress");
    const remote = await makeBareRemote(base);
    const origin = await makeRepo(path.join(base, "origin"));
    await git(["remote", "add", "origin", remote], { cwd: origin });
    await git(["push", "-q", "origin", "main"], { cwd: origin });
    const repo = await cloneRepo(base, remote);
    await commitAll(repo, "base for conflict", { "c.txt": "one\n" });
    await git(["push", "-q", "origin", "main"], { cwd: repo });
    await git(["fetch", "-q", "origin"], { cwd: repo });

    // Start a cherry-pick that conflicts and leave it in progress.
    await git(["checkout", "-q", "-b", "side"], { cwd: repo });
    await commitAll(repo, "side change", { "c.txt": "two\n" });
    await git(["checkout", "-q", "main"], { cwd: repo });
    await commitAll(repo, "conflicting main change", { "c.txt": "three\n" });
    await git(["cherry-pick", "side"], { cwd: repo, allowFail: true });
    expect(fs.existsSync(path.join(repo, ".git", "CHERRY_PICK_HEAD"))).toBe(true);

    const plan = await planPushes([ref(repo)]);
    expect(plan[0]!.action).toBe("force-with-lease");
    expect(plan[0]!.reason).toContain("in-progress");
  });

  it("skips up-to-date and detached-HEAD repos", async () => {
    const base = freshDir("push-skip");
    const remote = await makeBareRemote(base);
    const origin = await makeRepo(path.join(base, "origin"));
    await git(["remote", "add", "origin", remote], { cwd: origin });
    await git(["push", "-q", "origin", "main"], { cwd: origin });
    const uptodate = await cloneRepo(base, remote, "uptodate");
    const detached = await cloneRepo(base, remote, "detached");
    await git(["checkout", "-q", "--detach"], { cwd: detached });

    const plan = await planPushes([ref(uptodate), ref(detached)]);
    const byName = new Map(plan.map((p) => [p.repo.name, p]));
    expect(byName.get("uptodate")!.action).toBe("skip");
    expect(byName.get("uptodate")!.reason).toContain("up to date");
    expect(byName.get("detached")!.action).toBe("skip");
    expect(byName.get("detached")!.reason).toContain("detached");
  });
});

describe("executePushes", () => {
  it("pushes an ahead-only branch normally", async () => {
    const base = freshDir("push-ahead");
    const remote = await makeBareRemote(base);
    const origin = await makeRepo(path.join(base, "origin"));
    await git(["remote", "add", "origin", remote], { cwd: origin });
    await git(["push", "-q", "origin", "main"], { cwd: origin });
    const repo = await cloneRepo(base, remote);
    await commitAll(repo, "ahead commit", { "a.txt": "a\n" });

    const plan = await planPushes([ref(repo)]);
    expect(plan[0]!.action).toBe("push");
    const results = await executePushes(plan, { forceWithLease: false, setUpstream: false });
    expect(results[0]!.ok).toBe(true);
    expect(results[0]!.action).toBe("push");

    const before = await remoteTip(remote);
    await commitAll(repo, "second ahead commit", { "a2.txt": "a2\n" });
    const plan2 = await planPushes([ref(repo)]);
    await executePushes(plan2, { forceWithLease: false, setUpstream: false });
    const after = await remoteTip(remote);
    expect(after).not.toBe(before);
  });

  it("pushes a new branch with -u when setUpstream is requested", async () => {
    const base = freshDir("push-setupstream");
    const remote = await makeBareRemote(base);
    const repo = await makeRepo(path.join(base, "repo"));
    await git(["remote", "add", "origin", remote], { cwd: repo });
    await commitAll(repo, "feature commit", { "f.txt": "f\n" });
    await git(["checkout", "-q", "-b", "feature"], { cwd: repo });
    await commitAll(repo, "feature work", { "g.txt": "g\n" });

    const plan = await planPushes([ref(repo)]);
    expect(plan[0]!.action).toBe("push-set-upstream");
    expect(plan[0]!.branch).toBe("feature");
    const results = await executePushes(plan, { forceWithLease: false, setUpstream: true });
    expect(results[0]!.ok).toBe(true);

    const upstream = await git(["rev-parse", "--abbrev-ref", "feature@{upstream}"], { cwd: repo });
    expect(upstream.stdout.trim()).toBe("origin/feature");
    expect(await remoteTip(remote, "feature")).toBe(
      (await git(["rev-parse", "feature"], { cwd: repo })).stdout.trim(),
    );
  });

  it("skips no-upstream branches when setUpstream is false", async () => {
    const base = freshDir("push-noup");
    const remote = await makeBareRemote(base);
    const repo = await makeRepo(path.join(base, "repo"));
    await git(["remote", "add", "origin", remote], { cwd: repo });

    const plan = await planPushes([ref(repo)]);
    expect(plan[0]!.action).toBe("push-set-upstream");
    const results = await executePushes(plan, { forceWithLease: false, setUpstream: false });
    expect(results[0]!.ok).toBe(true);
    expect(results[0]!.action).toBe("skipped");
    expect(results[0]!.reason).toContain("no upstream");
  });

  it("force-with-lease lands the rewritten history on the remote", async () => {
    const base = freshDir("push-force");
    const remote = await makeBareRemote(base);
    const origin = await makeRepo(path.join(base, "origin"));
    await git(["remote", "add", "origin", remote], { cwd: origin });
    await git(["push", "-q", "origin", "main"], { cwd: origin });
    const repo = await cloneRepo(base, remote);
    await git(["clone", "-q", remote, path.join(base, "other")], { cwd: base });
    const other = path.join(base, "other");
    await git(["config", "user.email", "test@example.com"], { cwd: other });
    await git(["config", "user.name", "Test"], { cwd: other });
    await commitAll(other, "remote-side commit", { "r.txt": "r\n" });
    await git(["push", "-q", "origin", "main"], { cwd: other });
    await git(["fetch", "-q", "origin"], { cwd: repo });
    await commitAll(repo, "to be rewritten", { "x.txt": "x\n" });
    await git(["commit", "-q", "--amend", "-m", "rewritten"], { cwd: repo });

    const plan = await planPushes([ref(repo)]);
    expect(plan[0]!.action).toBe("force-with-lease");
    const results = await executePushes(plan, { forceWithLease: true, setUpstream: false });
    expect(results[0]!.ok).toBe(true);
    expect(results[0]!.action).toBe("force-with-lease");
    expect(await remoteTip(remote)).toBe(
      (await git(["rev-parse", "main"], { cwd: repo })).stdout.trim(),
    );
  });
});
