import process from "node:process";
import chalk from "chalk";
import cliTruncate from "cli-truncate";
import Table from "cli-table3";
import { DefaultRenderer, Listr, LISTR_DEFAULT_RENDERER_STYLE, SimpleRenderer } from "listr2";
import logSymbols from "log-symbols";

export type TaskState = "ok" | "warn" | "fail" | "skip";

export interface RepoProgress {
  start(): void;
  startRepo(name: string, note?: string): void;
  finishRepo(name: string, state: TaskState, line: string): void;
  /** Await this before writing anything to stdout: it drains the live renderer
   * and restores the stdout→stderr redirect (stderr mode). */
  stop(): Promise<void>;
}

export function stateLine(state: TaskState, name: string, detail?: string): string {
  const icon =
    state === "ok"
      ? logSymbols.success
      : state === "warn"
        ? logSymbols.warning
        : state === "fail"
          ? logSymbols.error
          : logSymbols.info;
  const label = state === "skip" ? chalk.dim.bold(name) : chalk.bold(name);
  const rest = detail ? ` ${chalk.dim(detail)}` : "";
  return `${icon} ${label}${rest}`;
}

/**
 * listr2's own completion icons are blanked out for finished tasks so the
 * permanent line is exactly `stateLine(...)` (log-symbols icon + bold name +
 * dim detail) instead of a double icon. Pending tasks keep listr2's spinner.
 */
const RENDERER_STYLE = {
  icon: {
    ...LISTR_DEFAULT_RENDERER_STYLE.icon,
    COMPLETED: "",
    FAILED: "",
    SKIPPED_WITH_COLLAPSE: "",
    SKIPPED_WITHOUT_COLLAPSE: "",
  },
  color: { ...LISTR_DEFAULT_RENDERER_STYLE.color },
};

interface RepoTask {
  title(text: string): void;
  output(msg: string): void;
  resolve(): void;
  reject(error: Error): void;
}

interface FinishRecord {
  state: TaskState;
  line: string;
}

/**
 * Build a display-only repo progress controller on top of listr2.
 *
 * One listr task per repo. listr2 cannot execute or render tasks added after
 * its run started (verified against listr2 v8: `Listr#add()` post-run is dead
 * for both), so tasks are pre-created for every repo registered via
 * `startRepo()`. Registrations are batched with a setTimeout(0) flush, so a
 * synchronous `startRepo()` loop turns into ONE listr listing every repo;
 * `startRepo` calls after the flush are not rendered live (their `finishRepo`
 * line is still printed at `stop()`).
 *
 * Task bodies only await their `finishRepo()` signal — commands drive the
 * actual work and the concurrency pool; listr-side concurrency is harmless.
 *
 * listr2 renders to stdout by default. Commands that must keep stdout clean
 * (e.g. branch-search piping machine-readable output) pass `stderr: true`;
 * listr2 v8 exposes no renderer-wide stream override we can use, so we
 * temporarily redirect `process.stdout.write` to stderr for the run duration
 * and restore it in `stop()`.
 */
export function createRepoProgress(
  title: string,
  total: number,
  opts?: { stderr?: boolean },
): RepoProgress {
  void title; // rendered by commands via startRepo lines; kept for API shape
  void total; // informational; listr2 renders per-repo lines as they come

  const registered: Array<{ name: string; note?: string }> = [];
  const wrappers = new Map<string, RepoTask>();
  const pendingFinish = new Map<string, FinishRecord>();
  let listr: Listr<any, typeof DefaultRenderer, typeof SimpleRenderer> | null = null;
  let runPromise: Promise<unknown> | null = null;
  let flushTimer: NodeJS.Timeout | null = null;
  let stopped = false;
  let savedStdoutWrite: ((...args: unknown[]) => boolean) | null = null;

  const settle = (name: string, record: FinishRecord) => {
    const line = stateLine(record.state, name, record.line.trim() || undefined);
    const wrapper = wrappers.get(name);
    if (!wrapper) {
      pendingFinish.set(name, record);
      return;
    }
    wrappers.delete(name);
    wrapper.title(line);
    if (record.state === "fail") {
      // Task fails (FAILED icon is blanked); our title carries the ✖ line and
      // showErrorMessage:false keeps the rejection message out of the output.
      wrapper.reject(new Error(line));
    } else {
      wrapper.resolve();
    }
  };

  const hijackStdout = () => {
    if (!opts?.stderr || savedStdoutWrite) return;
    const original = process.stdout.write.bind(process.stdout) as (...args: unknown[]) => boolean;
    process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write;
    savedStdoutWrite = original;
  };

  const flush = () => {
    flushTimer = null;
    if (listr || stopped || registered.length === 0) return;
    hijackStdout();
    const batch = registered.splice(0, registered.length);
    const created = new Listr<any, typeof DefaultRenderer, typeof SimpleRenderer>(
      batch.map(({ name, note }) => ({
        title: name,
        task: (_ctx, task) => {
          if (stopped) return;
          let resolve!: () => void;
          let reject!: (error: Error) => void;
          const promise = new Promise<void>((res, rej) => {
            resolve = res;
            reject = rej;
          });
          const wrapper: RepoTask = {
            title: (text) => {
              task.title = text;
            },
            output: (msg) => {
              task.output = msg;
            },
            resolve,
            reject,
          };
          wrappers.set(name, wrapper);
          if (note) task.output = note;
          const pending = pendingFinish.get(name);
          if (pending) {
            pendingFinish.delete(name);
            settle(name, pending);
          }
          return promise;
        },
      })),
      {
        concurrent: true,
        exitOnError: false,
        // Runtime-added tasks render only through the default renderer; when
        // any stream is a terminal, force it so the live view is not silently
        // dropped by the non-TTY fallback renderer.
        forceTTY: Boolean(process.stdout.isTTY || process.stderr.isTTY),
        rendererOptions: {
          ...RENDERER_STYLE,
          showErrorMessage: false,
        },
        // The non-TTY SimpleRenderer fallback prefixes every state log with
        // its own icon; task titles already carry the stateLine icon, so
        // blank the logger icons to avoid doubled ✔/✖ in piped output.
        fallbackRendererOptions: {
          icon: {
            COMPLETED: "",
            FAILED: "",
            SKIPPED: "",
          },
        },
      },
    );
    listr = created;
    runPromise = created.run().catch(() => undefined);
  };

  const start = () => {
    // Rendering starts on the first flush (startRepo registration or a
    // finishRepo before it); start() itself has nothing to commit yet.
  };

  const stop = async () => {
    stopped = true;
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    for (const wrapper of wrappers.values()) wrapper.resolve();
    wrappers.clear();
    // Finish records without a rendered task (never flushed, or repos
    // registered after the flush) print as plain permanent lines.
    for (const [name, record] of pendingFinish) {
      console.log(stateLine(record.state, name, record.line.trim() || undefined));
    }
    pendingFinish.clear();
    listr = null;
    if (runPromise) await runPromise;
    runPromise = null;
    if (savedStdoutWrite) {
      process.stdout.write = savedStdoutWrite as typeof process.stdout.write;
      savedStdoutWrite = null;
    }
  };

  return {
    start,
    startRepo: (name, note) => {
      if (stopped) return;
      registered.push({ name, note });
      const pending = pendingFinish.get(name);
      if (pending) {
        pendingFinish.delete(name);
        settle(name, pending);
        return;
      }
      if (!flushTimer && listr === null) {
        flushTimer = setTimeout(flush, 0);
      }
    },
    finishRepo: (name, state, line) => {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      if (listr === null && !stopped) flush();
      settle(name, { state, line });
    },
  stop: () => stop(),
  };
}

// Registry so the CLI wrapper can stop rendering on SIGINT before exiting 130.
let activeProgress: RepoProgress | null = null;

export function setActiveProgress(progress: RepoProgress | null): void {
  activeProgress = progress;
}

export function stopActiveProgress(): void {
  activeProgress?.stop();
  activeProgress = null;
}

export function printSummaryBox(rows: Array<[string, number]>): void {
  const colored = rows.map(([label, count]) => {
    const key = label.toLowerCase();
    const coloredLabel =
      key.includes("fail") || key.includes("error")
        ? chalk.red(label)
        : key.includes("skip")
          ? chalk.dim(label)
          : key.includes("ok") || key.includes("clone") || key.includes("success")
            ? chalk.green(label)
            : label;
    return `${coloredLabel}: ${count}`;
  });
  console.log("\n==================================================");
  console.log(`  ${colored.join("   ")}`);
  console.log("==================================================");
}

export function printTable(
  headers: string[],
  rows: string[][],
  opts?: { colorFor?: (row: string[], col: number) => string | undefined },
): void {
  const table = new Table({
    head: headers.map((h) => chalk.bold(h)),
    chars: {
      top: "-",
      "top-mid": "+",
      "top-left": "+",
      "top-right": "+",
      bottom: "-",
      "bottom-mid": "+",
      "bottom-left": "+",
      "bottom-right": "+",
      left: "|",
      "left-mid": "+",
      mid: "-",
      "mid-mid": "+",
      right: "|",
      "right-mid": "+",
      middle: "|",
    },
    style: { head: [], border: [] },
  });
  for (const row of rows) {
    table.push(
      row.map((cell, col) => {
        // colorFor returns a chalk color NAME (e.g. "red"); undefined = plain.
        const colorName = opts?.colorFor?.(row, col);
        if (!colorName) return cell;
        const colorize = (chalk as unknown as Record<string, ((text: string) => string) | undefined>)[
          colorName
        ];
        return typeof colorize === "function" ? colorize(cell) : cell;
      }),
    );
  }
  console.log(table.toString());
}

export function fit(text: string, columns?: number): string {
  const width = columns ?? process.stdout.columns ?? 80;
  return cliTruncate(text, Math.max(1, width));
}
