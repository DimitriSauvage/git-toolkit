import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const TOOLKIT_DIR_NAME = "git-toolkit";

export function workspaceFolder(): string {
  const fromEnv = process.env.DEV_FOLDER;
  if (fromEnv && fromEnv.trim()) return fromEnv.trim();
  return path.join(os.homedir(), "projects");
}

export function ensureWorkspaceFolder(): string {
  const dir = workspaceFolder();
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function concurrencyDefault(fallback: number): number {
  const raw = process.env.GIT_TOOLKIT_CONCURRENCY;
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) return fallback;
  return n;
}

export function protocolDefault(): "ssh" | "https" {
  return process.env.GIT_TOOLKIT_PROTOCOL === "https" ? "https" : "ssh";
}
