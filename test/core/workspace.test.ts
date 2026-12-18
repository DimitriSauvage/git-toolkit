import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { discoverRepos, parseGhAuthStatus } from "../../src/core/workspace.js";
import { tmpDir } from "../helpers/fixture.js";

describe("parseGhAuthStatus", () => {
  it("parses a single host with one account", () => {
    const output = [
      "github.com",
      "  ✓ Logged in to github.com account DimitriSauvage (keyring)",
      "  - Active account: true",
    ].join("\n");
    expect(parseGhAuthStatus(output)).toEqual([
      { host: "github.com", username: "DimitriSauvage" },
    ]);
  });

  it("parses two hosts with one account each", () => {
    const output = [
      "github.com",
      "  ✓ Logged in to github.com account DimitriSauvage (keyring)",
      "beetween.ghe.com",
      "  ✓ Logged in to beetween.ghe.com account dsauvage (keyring)",
    ].join("\n");
    expect(parseGhAuthStatus(output)).toEqual([
      { host: "github.com", username: "DimitriSauvage" },
      { host: "beetween.ghe.com", username: "dsauvage" },
    ]);
  });

  it("strips ANSI escape codes", () => {
    const output =
      "\x1b[36mgithub.com\x1b[m\n\x1b[32m  ✓ Logged in to github.com account alice\x1b[m (keyring)";
    expect(parseGhAuthStatus(output)).toEqual([{ host: "github.com", username: "alice" }]);
  });

  it("keeps other accounts when one host fails (partial output)", () => {
    const output = [
      "github.com",
      "  ✓ Logged in to github.com account alice (keyring)",
      "beetween.ghe.com",
      "  X error fetching account for beetween.ghe.com: HTTP 401",
    ].join("\n");
    expect(parseGhAuthStatus(output)).toEqual([{ host: "github.com", username: "alice" }]);
  });

  it("deduplicates accounts on the same host", () => {
    const output = [
      "github.com",
      "  ✓ Logged in to github.com account alice (keyring)",
      "  ✓ Logged in to github.com account alice (keyring)",
    ].join("\n");
    expect(parseGhAuthStatus(output)).toEqual([{ host: "github.com", username: "alice" }]);
  });
});

describe("discoverRepos", () => {
  it("finds direct subdirectories containing .git, excluding the toolkit itself", () => {
    const base = tmpDir("discover");
    for (const name of ["repo-a", "repo-b", "not-a-repo", "git-toolkit"]) {
      fs.mkdirSync(path.join(base, name), { recursive: true });
    }
    fs.mkdirSync(path.join(base, "repo-a", ".git"), { recursive: true });
    fs.writeFileSync(path.join(base, "repo-b", ".git"), "gitdir: elsewhere\n");
    fs.writeFileSync(path.join(base, "git-toolkit", ".keep"), "");

    const repos = discoverRepos(base);
    expect(repos.map((r) => r.name)).toEqual(["repo-a", "repo-b"]);
    expect(repos[0]!.path).toBe(path.join(base, "repo-a"));
  });

  it("returns [] for a non-existent base directory", () => {
    expect(discoverRepos(path.join(tmpDir("missing"), "nope"))).toEqual([]);
  });
});
