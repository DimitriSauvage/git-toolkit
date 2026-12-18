import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  classifyCloneDestination,
  dryRunList,
  effectiveAccounts,
} from "../../src/commands/clone-all.js";
import type { GhAccount, GhRepo } from "../../src/core/workspace.js";
import { makeRepo, tmpDir } from "../helpers/fixture.js";

const accounts: GhAccount[] = [
  { host: "github.com", username: "alice" },
  { host: "github.com", username: "bob" },
];

function ghRepo(name: string, owner = "alice"): GhRepo {
  return {
    host: "github.com",
    account: owner,
    name,
    nameWithOwner: `${owner}/${name}`,
    sshUrl: `git@github.com:${owner}/${name}.git`,
    url: `https://github.com/${owner}/${name}`,
    isArchived: false,
    isPrivate: false,
  };
}

describe("effectiveAccounts", () => {
  it("uses the --user flag over everything else (case-insensitive)", () => {
    const result = effectiveAccounts(accounts, {
      user: "ALICE",
      all: true,
      dryRun: false,
      envUser: "bob",
    });
    expect(result.target).toEqual([accounts[0]]);
    expect(result.forcedDryRun).toBe(false);
    expect(result.unknownUser).toBeUndefined();
  });

  it("reports an unknown user", () => {
    const result = effectiveAccounts(accounts, { user: "nobody", all: false, dryRun: false });
    expect(result.unknownUser).toBe("nobody");
    expect(result.target).toEqual([]);
  });

  it("falls back to GITHUB_DEFAULT_USERNAME when no user flag and no --all/--dry-run", () => {
    const result = effectiveAccounts(accounts, { all: false, dryRun: false, envUser: "bob" });
    expect(result.target).toEqual([accounts[1]]);
    expect(result.forcedDryRun).toBe(false);
  });

  it("ignores the env user with --all", () => {
    const result = effectiveAccounts(accounts, { all: true, dryRun: false, envUser: "bob" });
    expect(result.target).toEqual(accounts);
  });

  it("ignores the env user with --dry-run", () => {
    const result = effectiveAccounts(accounts, { all: false, dryRun: true, envUser: "bob" });
    expect(result.target).toEqual(accounts);
    expect(result.forcedDryRun).toBe(false);
  });

  it("forces a dry run for several accounts with no disambiguation", () => {
    const result = effectiveAccounts(accounts, { all: false, dryRun: false });
    expect(result.forcedDryRun).toBe(true);
    expect(result.target).toEqual(accounts);
  });

  it("does not force a dry run for a single account", () => {
    const result = effectiveAccounts([accounts[0]!], { all: false, dryRun: false });
    expect(result.forcedDryRun).toBe(false);
    expect(result.target).toEqual([accounts[0]]);
  });
});

describe("classifyCloneDestination", () => {
  it("classifies an existing git repository directory", async () => {
    const base = tmpDir("clone-all");
    const repo = await makeRepo(path.join(base, "repo"));
    expect(classifyCloneDestination(repo)).toBe("exists-repo");
  });

  it("classifies a plain (non-git) directory", () => {
    const base = tmpDir("clone-all");
    const plain = path.join(base, "plain");
    fs.mkdirSync(plain, { recursive: true });
    expect(classifyCloneDestination(plain)).toBe("exists-dir");
  });

  it("classifies a free path as cloneable", () => {
    const base = tmpDir("clone-all");
    expect(classifyCloneDestination(path.join(base, "fresh"))).toBe("clone");
  });
});

describe("dryRunList", () => {
  it("lists to-clone and to-skip repos with counts", async () => {
    const base = tmpDir("clone-all");
    const workspace = path.join(base, "ws");
    fs.mkdirSync(workspace, { recursive: true });
    await makeRepo(path.join(workspace, "existing"));
    fs.mkdirSync(path.join(workspace, "clash"));

    const { lines, toClone, toSkip } = dryRunList(
      [ghRepo("existing"), ghRepo("clash"), ghRepo("fresh"), ghRepo("other", "bob")],
      workspace,
      "ssh",
    );

    expect(toClone).toBe(2);
    expect(toSkip).toBe(2);

    const text = lines.join("\n");
    // existing repo → skip with "already exists"
    expect(text).toContain("− github.com/alice/existing (already exists)");
    // plain dir → skip with "directory exists"
    expect(text).toContain("− github.com/alice/clash (directory exists, not a git repo)");
    // cloneable → `+ label → ssh url`
    expect(text).toContain("+ github.com/alice/fresh");
    expect(text).toContain("→ git@github.com:alice/fresh.git");
    expect(text).toContain("+ github.com/bob/other");
    expect(text).toContain("Would clone: 2");
    expect(text).toContain("Would skip: 2");
  });

  it("uses the HTTPS url when protocol is https", () => {
    const { lines } = dryRunList([ghRepo("fresh")], "/nowhere/ws", "https");
    expect(lines.join("\n")).toContain("→ https://github.com/alice/fresh.git");
  });
});
