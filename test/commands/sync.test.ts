import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { run } from "../../src/commands/sync.js";
import { commitAll, git, makeBareRemote, makeDirty, tmpDir } from "../helpers/fixture.js";

async function cloneFromOrigin(base: string, name: string): Promise<string> {
  const remote = await makeBareRemote(base, "origin.git");
  const work = path.join(base, name);
  await git(["clone", "-q", remote, work]);
  await git(["config", "user.email", "test@example.com"], { cwd: work });
  await git(["config", "user.name", "Test"], { cwd: work });
  await commitAll(work, "initial", { "README.md": "test\n" });
  await git(["push", "-q", "-u", "origin", "main"], { cwd: work });
  return work;
}

function captureConsole() {
  const logs: string[] = [];
  const errors: string[] = [];
  const log = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    logs.push(args.map(String).join(" "));
  });
  const error = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  });
  return {
    logs,
    errors,
    text: () => logs.join("\n"),
    errText: () => errors.join("\n"),
    restore: () => {
      log.mockRestore();
      error.mockRestore();
    },
  };
}

let cwdRestore: (() => void) | undefined;
async function inDir<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const prev = process.cwd();
  process.chdir(dir);
  cwdRestore = () => process.chdir(prev);
  try {
    return await fn();
  } finally {
    process.chdir(prev);
    cwdRestore = undefined;
  }
}

afterEach(() => {
  cwdRestore?.();
  cwdRestore = undefined;
});

describe("gtk sync", () => {
  it("prunes a stale local branch and reports the count", async () => {
    const base = tmpDir("sync-cmd");
    const work = await cloneFromOrigin(base, "clean");
    await git(["branch", "gone"], { cwd: work });

    const out = captureConsole();
    try {
      const exit = await inDir(work, () => run({}));
      expect(exit).toBeUndefined();
      expect(out.text()).toContain("Deleting local branch: gone");
      expect(out.text()).toContain("Sync complete. Removed 1 local branch(es).");
      expect(out.errText()).toBe("");
    } finally {
      out.restore();
    }
  });

  it("reports the ported fetch message", async () => {
    const base = tmpDir("sync-cmd");
    const work = await cloneFromOrigin(base, "fetchmsg");

    const out = captureConsole();
    try {
      await inDir(work, () => run({}));
      expect(out.text()).toContain("Fetching and pruning remote tracking branches...");
    } finally {
      out.restore();
    }
  });

  it("skips the pull when the branch has no upstream configured", async () => {
    const base = tmpDir("sync-cmd");
    const work = await cloneFromOrigin(base, "noupstream");
    await git(["branch", "feature"], { cwd: work });
    // Push WITHOUT -u so the local branch has no upstream tracking config.
    await git(["push", "-q", "origin", "feature"], { cwd: work });
    await git(["checkout", "-q", "feature"], { cwd: work });

    const out = captureConsole();
    try {
      const exit = await inDir(work, () => run({}));
      expect(exit).toBeUndefined();
      expect(out.text()).toContain(
        "Skipping pull: 'feature' has no upstream branch configured.",
      );
    } finally {
      out.restore();
    }
  });

  it("exits 1 when the current branch was deleted remotely and the worktree is dirty", async () => {
    const base = tmpDir("sync-cmd");
    const work = await cloneFromOrigin(base, "deleted");
    await git(["push", "-q", "origin", "main:feature"], { cwd: work });
    await git(["fetch", "-q", "origin"], { cwd: work });
    await git(["checkout", "-q", "-b", "feature", "origin/feature"], { cwd: work });
    await git(["push", "-q", "origin", "--delete", "feature"], { cwd: work });
    await makeDirty(work);

    const out = captureConsole();
    try {
      const exit = await inDir(work, () => run({}));
      expect(exit).toBe(1);
      expect(out.errText()).toContain(
        "Error: Current branch 'feature' was deleted on remote, but you have uncommitted changes.",
      );
      expect(out.errText()).toContain("Please commit or stash your changes before running sync.");
    } finally {
      out.restore();
    }
  });

  it("exits 1 when no default branch can be determined", async () => {
    const base = tmpDir("sync-cmd");
    const remote = await makeBareRemote(base, "origin.git");
    const seed = path.join(base, "seed");
    await makeRepoSeed(seed, remote);
    const work = path.join(base, "work");
    await git(["clone", "-q", remote, work]);
    await git(["config", "user.email", "test@example.com"], { cwd: work });
    await git(["config", "user.name", "Test"], { cwd: work });
    await git(["checkout", "-q", "-b", "trunk", "origin/trunk"], { cwd: work });

    const out = captureConsole();
    try {
      const exit = await inDir(work, () => run({}));
      expect(exit).toBe(1);
      expect(out.errText()).toContain("Could not determine default branch");
    } finally {
      out.restore();
    }
  });
});

async function makeRepoSeed(seed: string, remote: string): Promise<void> {
  fs.mkdirSync(seed, { recursive: true });
  await git(["init", "-q", "-b", "main"], { cwd: seed });
  await git(["config", "user.email", "test@example.com"], { cwd: seed });
  await git(["config", "user.name", "Test"], { cwd: seed });
  await commitAll(seed, "seed", { "README.md": "seed\n" });
  await git(["checkout", "-q", "-b", "trunk"], { cwd: seed });
  await commitAll(seed, "trunk commit", { "trunk.txt": "trunk\n" });
  await git(["remote", "add", "origin", remote], { cwd: seed });
  await git(["push", "-q", "origin", "trunk"], { cwd: seed });
  fs.rmSync(seed, { recursive: true, force: true });
}
