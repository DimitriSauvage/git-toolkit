import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  concurrencyDefault,
  ensureWorkspaceFolder,
  protocolDefault,
  workspaceFolder,
} from "../../src/core/config.js";

const ENV_KEYS = ["DEV_FOLDER", "GIT_TOOLKIT_CONCURRENCY", "GIT_TOOLKIT_PROTOCOL"] as const;
let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = {};
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key]!;
  }
});

describe("workspaceFolder", () => {
  it("defaults to ~/projects", () => {
    expect(workspaceFolder()).toBe(path.join(os.homedir(), "projects"));
  });

  it("honors DEV_FOLDER", () => {
    process.env.DEV_FOLDER = "/custom/workspace";
    expect(workspaceFolder()).toBe("/custom/workspace");
  });
});

describe("ensureWorkspaceFolder", () => {
  it("creates a missing folder and returns it", () => {
    process.env.DEV_FOLDER = path.join(os.tmpdir(), `gtk-ensure-${Date.now()}-x/y`);
    const dir = ensureWorkspaceFolder();
    expect(dir).toBe(process.env.DEV_FOLDER);
  });
});

describe("concurrencyDefault", () => {
  it("returns the fallback without env", () => {
    expect(concurrencyDefault(8)).toBe(8);
  });

  it("uses a valid env override", () => {
    process.env.GIT_TOOLKIT_CONCURRENCY = "12";
    expect(concurrencyDefault(8)).toBe(12);
  });

  it("rejects invalid values and keeps the fallback", () => {
    for (const bad of ["0", "-3", "abc", "3.5", ""]) {
      process.env.GIT_TOOLKIT_CONCURRENCY = bad;
      expect(concurrencyDefault(8)).toBe(8);
    }
  });
});

describe("protocolDefault", () => {
  it("defaults to ssh", () => {
    expect(protocolDefault()).toBe("ssh");
  });

  it("honors GIT_TOOLKIT_PROTOCOL=https", () => {
    process.env.GIT_TOOLKIT_PROTOCOL = "https";
    expect(protocolDefault()).toBe("https");
  });

  it("treats anything but https as ssh", () => {
    process.env.GIT_TOOLKIT_PROTOCOL = "SSH";
    expect(protocolDefault()).toBe("ssh");
  });
});
