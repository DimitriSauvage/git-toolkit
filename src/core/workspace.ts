import fs from "node:fs";
import path from "node:path";
import { execa } from "execa";
import chalk from "chalk";
import { TOOLKIT_DIR_NAME } from "./config.js";

export interface RepoRef {
  name: string;
  path: string;
}

export function discoverRepos(baseDir: string): RepoRef[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(baseDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const repos: RepoRef[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name === TOOLKIT_DIR_NAME) continue;
    const repoPath = path.join(baseDir, entry.name);
    if (fs.existsSync(path.join(repoPath, ".git"))) {
      repos.push({ name: entry.name, path: repoPath });
    }
  }
  return repos.sort((a, b) => a.name.localeCompare(b.name));
}

export interface GhAccount {
  host: string;
  username: string;
}

export interface GhRepo {
  host: string;
  account: string;
  name: string;
  nameWithOwner: string;
  sshUrl: string;
  url: string;
  isArchived: boolean;
  isPrivate: boolean;
}

const ANSI_RE = /\x1b\[[0-9;]*m/g;

/**
 * Pure parser for `gh auth status` output (stdout + "\n" + stderr combined by
 * the caller). Port of getAuthenticatedAccounts from git-clone-all.ts.
 */
export function parseGhAuthStatus(output: string): GhAccount[] {
  const accounts: GhAccount[] = [];
  const lines = output.replace(ANSI_RE, "").split(/\r?\n/);
  let currentHost: string | null = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (
      !line.startsWith(" ") &&
      !line.startsWith("\t") &&
      /^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(trimmed)
    ) {
      currentHost = trimmed;
      continue;
    }

    if (currentHost) {
      const match = trimmed.match(/Logged in to .+ account ([^\s(]+)/i);
      if (match) {
        const username = match[1]!;
        const exists = accounts.some((a) => a.host === currentHost && a.username === username);
        if (!exists) {
          accounts.push({ host: currentHost, username });
        }
      }
    }
  }

  return accounts;
}

export async function ghAccounts(): Promise<GhAccount[]> {
  let output: string;
  try {
    const res = await execa("gh", ["auth", "status"]);
    output = `${res.stdout}\n${res.stderr}`;
  } catch (error) {
    // `gh auth status` exits non-zero when one host fails even if others are valid
    const e = error as { stdout?: string; stderr?: string };
    output = `${e?.stdout ?? ""}\n${e?.stderr ?? ""}`;
  }
  return parseGhAuthStatus(output);
}

export async function fetchGhRepos(
  accounts: readonly GhAccount[],
  opts: { org?: string; includeArchived: boolean },
): Promise<GhRepo[]> {
  const results: GhRepo[] = [];

  for (const account of accounts) {
    const endpoint = opts.org
      ? `orgs/${opts.org}/repos?per_page=100`
      : "user/repos?affiliation=owner,collaborator,organization_member&per_page=100";

    const jqFilter = opts.includeArchived
      ? ".[] | {name: .name, nameWithOwner: .full_name, sshUrl: .ssh_url, url: .html_url, isArchived: .archived, isPrivate: .private}"
      : ".[] | select(.archived == false) | {name: .name, nameWithOwner: .full_name, sshUrl: .ssh_url, url: .html_url, isArchived: .archived, isPrivate: .private}";

    try {
      const { stdout } = await execa("gh", ["api", "--paginate", endpoint, "--jq", jqFilter], {
        env: { ...process.env, GH_HOST: account.host },
        maxBuffer: 20 * 1024 * 1024,
      });
      if (!stdout.trim()) continue;
      for (const line of stdout.trim().split(/\r?\n/)) {
        if (!line) continue;
        const repo = JSON.parse(line) as Omit<GhRepo, "host" | "account">;
        results.push({ ...repo, host: account.host, account: account.username });
      }
    } catch (error) {
      const e = error as { stderr?: string; message?: string };
      console.warn(
        chalk.yellow(
          `⚠ Skipping '${account.username}' (${account.host}): ${(e?.stderr ?? "").trim() || e?.message || "gh api failed"}`,
        ),
      );
    }
  }

  return results;
}
