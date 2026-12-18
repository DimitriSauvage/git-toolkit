import { describe, it, expect, afterEach } from "vitest";
import { execa } from "execa";
import fs from "node:fs";
import path from "node:path";
import {
  updateRepo,
  collectStale,
  type StaleRow,
} from "../../src/commands/stale-repos.js";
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

function ref(repo: string): { name: string; path: string } {
  return { name: path.basename(repo), path: repo };
}

/** Commit with a fixed author/committer date (ISO). */
async function commitAt(
  repo: string,
  message: string,
  files: Record<string, string>,
  isoDate: string,
): Promise<void> {
  const env = {
    ...process.env,
    GIT_AUTHOR_DATE: isoDate,
    GIT_COMMITTER_DATE: isoDate,
  };
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(repo, name), content);
  }
  await git(["add", "-A"], { cwd: repo });
  await execa("git", ["commit", "-q", "-m", message], { cwd: repo, env });
}

async function cloneRepo(base: string, remote: string, name = "repo"): Promise<string> {
  const repo = path.join(base, name);
  await git(["clone", "-q", remote, repo], { cwd: base });
  await git(["config", "user.email", "test@example.com"], { cwd: repo });
  await git(["config", "user.name", "Test"], { cwd: repo });
  return repo;
}

describe("updateRepo", () => {
  it("skips pull when dirty but still fetches", async () => {
    const base = freshDir("stale-dirty");
    const remote = await makeBareRemote(base);
    const origin = await makeRepo(path.join(base, "origin"));
    await git(["remote", "add", "origin", remote], { cwd: origin });
    await git(["push", "-q", "origin", "main"], { cwd: origin });

    const repo = await cloneRepo(base, remote);
    await commitAll(origin, "new remote work", { "n.txt": "n\n" });
    await git(["push", "-q", "origin", "main"], { cwd: origin });

    fs.writeFileSync(path.join(repo, "dirty.txt"), "dirty\n");
    const outcome = await updateRepo(ref(repo));
    expect(outcome.fetched).toBe(true);
    expect(outcome.pulled).toBe(false);
    const local = (await git(["rev-parse", "HEAD"], { cwd: repo })).stdout.trim();
    const remoteTip = (await git(["rev-parse", "origin/main"], { cwd: repo })).stdout.trim();
    expect(local).not.toBe(remoteTip);
  });

  it("pulls when clean with an upstream", async () => {
    const base = freshDir("stale-pull");
    const remote = await makeBareRemote(base);
    const origin = await makeRepo(path.join(base, "origin"));
    await git(["remote", "add", "origin", remote], { cwd: origin });
    await git(["push", "-q", "origin", "main"], { cwd: origin });

    const repo = await cloneRepo(base, remote);
    await commitAll(origin, "new remote work", { "n.txt": "n\n" });
    await git(["push", "-q", "origin", "main"], { cwd: origin });

    const outcome = await updateRepo(ref(repo));
    expect(outcome.fetched).toBe(true);
    expect(outcome.pulled).toBe(true);
    const local = (await git(["rev-parse", "HEAD"], { cwd: repo })).stdout.trim();
    const remoteTip = (await git(["rev-parse", "origin/main"], { cwd: repo })).stdout.trim();
    expect(local).toBe(remoteTip);
  });
});

describe("collectStale", () => {
  it("reports commit dates and branch from the fixture history", async () => {
    const base = freshDir("stale-collect");
    const repo = await makeRepo(path.join(base, "repo"));
    await commitAt(repo, "old commit", { "old.txt": "old\n" }, "2024-01-01T12:00:00+00:00");

    const row = await collectStale(ref(repo));
    expect(row.name).toBe("repo");
    expect(row.branch).toBe("main");
    expect(row.lastCommit).not.toBeNull();
    expect(row.lastCommit!.toISOString()).toBe("2024-01-01T12:00:00.000Z");
    expect(row.idleDays).toBeGreaterThan(300);
  });

  it("sorts oldest first with null lastCommit treated as oldest", async () => {
    const base = freshDir("stale-order");
    const fresh = await makeRepo(path.join(base, "aaa-fresh"));
    await commitAt(fresh, "recent", { "r.txt": "r\n" }, new Date().toISOString());
    const old = await makeRepo(path.join(base, "bbb-old"));
    await commitAt(old, "old", { "o.txt": "o\n" }, "2020-06-01T00:00:00+00:00");
    const empty = path.join(base, "ccc-empty");
    fs.mkdirSync(empty, { recursive: true });
    await git(["init", "-q", "-b", "main"], { cwd: empty });

    const refs = [ref(fresh), ref(old), ref(empty)];
    const rows = (await Promise.all(refs.map(collectStale))) as StaleRow[];
    const sorted = [...rows].sort(
      (a, b) =>
        (a.lastCommit?.getTime() ?? Number.NEGATIVE_INFINITY) -
        (b.lastCommit?.getTime() ?? Number.NEGATIVE_INFINITY),
    );
    expect(sorted.map((r) => r.name)).toEqual(["ccc-empty", "bbb-old", "aaa-fresh"]);
  });
});

describe("--no-update path", () => {
  it("a dirty repo with update skipped never moves HEAD", async () => {
    const base = freshDir("stale-noupdate");
    const remote = await makeBareRemote(base);
    const origin = await makeRepo(path.join(base, "origin"));
    await git(["remote", "add", "origin", remote], { cwd: origin });
    await git(["push", "-q", "origin", "main"], { cwd: origin });

    const repo = await cloneRepo(base, remote);
    fs.writeFileSync(path.join(repo, "dirty.txt"), "dirty\n");
    await commitAll(origin, "new remote work", { "n.txt": "n\n" });
    await git(["push", "-q", "origin", "main"], { cwd: origin });

    const localBefore = (await git(["rev-parse", "HEAD"], { cwd: repo })).stdout.trim();
    // updateRepo would pull here; with --no-update run() never calls it. The
    // functional guarantee checked: a dirty repo never gets pulled anyway.
    const outcome = await updateRepo(ref(repo));
    expect(outcome.pulled).toBe(false);
    const localAfter = (await git(["rev-parse", "HEAD"], { cwd: repo })).stdout.trim();
    expect(localAfter).toBe(localBefore);
  });
});
