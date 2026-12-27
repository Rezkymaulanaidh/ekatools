import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { EkaError } from "@ekatools/shared";
import { redactSecrets } from "../export/secret-scan";
import type { CommandRunner } from "../sandbox/command-runner";
import { runGit } from "../workspace/git";
import type { AgentTool, AgentToolResult } from "./runner";

export type { AgentToolResult } from "./runner";

const READ_FILE_CAP_BYTES = 200 * 1024;
const READ_FILES_PER_STEP = 20;
const LIST_DIR_MAX_ENTRIES = 500;
const SEARCH_MAX_MATCHES = 100;
const WRITE_FILE_CAP_BYTES = 1024 * 1024;
const EDIT_DIFF_CAP_BYTES = 200 * 1024;
const COMMAND_OUTPUT_CAP_BYTES = 1024 * 1024;
const COMMAND_TIMEOUT_MAX_SECONDS = 300;
const TESTS_TIMEOUT_SECONDS = 600;
const TESTS_TIMEOUT_CAP_SECONDS = 600;

const IGNORED_DIRS = new Set(["node_modules", ".git", ".ekatools", "dist", "coverage", ".next"]);

export function resolveInsideWorktree(worktree: string, relPath: string): string {
  if (relPath.includes("\0")) {
    throw new EkaError("POLICY_DENIED", "Path contains a NUL byte", {
      details: { path: "<redacted>" },
    });
  }
  if (relPath.includes("\\")) {
    throw new EkaError("POLICY_DENIED", "Path must use forward slashes", {
      details: { path: "<redacted>" },
    });
  }
  if (relPath.startsWith("/") || /^[A-Za-z]:/.test(relPath)) {
    throw new EkaError("POLICY_DENIED", "Absolute paths are not allowed", {
      details: { path: "<redacted>" },
    });
  }
  const root = resolve(worktree);
  const target = resolve(root, relPath);
  const rel = relative(root, target);
  if (rel.startsWith("..") || rel.startsWith("/") || isAbsolute(rel)) {
    throw new EkaError("POLICY_DENIED", "Path escapes the worktree", {
      details: { path: "<redacted>" },
    });
  }
  let realRoot: string;
  try {
    realRoot = realpathSync(root);
  } catch {
    realRoot = root;
  }
  const parts = rel.split("/").filter((part) => part.length > 0 && part !== ".");
  let cursor = root;
  for (const part of parts) {
    cursor = resolve(cursor, part);
    let stats: ReturnType<typeof lstatSync>;
    try {
      stats = lstatSync(cursor);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") break;
      throw new EkaError("POLICY_DENIED", "Path cannot be resolved inside the worktree", {
        details: { path: "<redacted>" },
      });
    }
    if (!stats.isSymbolicLink()) continue;
    let realCursor: string;
    try {
      realCursor = realpathSync(cursor);
    } catch {
      throw new EkaError("POLICY_DENIED", "Path escapes the worktree through a dangling symlink", {
        details: { path: "<redacted>" },
      });
    }
    const realRel = relative(realRoot, realCursor);
    if (realRel.startsWith("..") || realRel.startsWith("/")) {
      throw new EkaError("POLICY_DENIED", "Path escapes the worktree through a symlink", {
        details: { path: "<redacted>" },
      });
    }
    cursor = realCursor;
  }
  return target;
}

function capOutput(text: string, limit = COMMAND_OUTPUT_CAP_BYTES): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n...[truncated]`;
}

export function capToolOutput(text: string, limit = 32_000): string {
  return capOutput(text, limit);
}

function redact(text: string): string {
  return redactSecrets(text);
}

function toolError(summary: string): AgentToolResult {
  return { ok: false, summary };
}

function countMatches(content: string, pattern: string): number {
  return content.split(pattern).length - 1;
}

export function beginStep(tools: AgentTool[]): void {
  const state = (tools as AgentTool[] & { __stepState?: { reads: number } }).__stepState;
  if (state) state.reads = 0;
}

function isTextBuffer(buffer: Buffer): boolean {
  const sample = buffer.subarray(0, Math.min(buffer.length, 8000));
  return !sample.includes(0);
}

export function walkFiles(
  root: string,
  dir: string,
  depth: number,
  out: string[],
  maxEntries: number,
): void {
  if (out.length >= maxEntries || depth < 0) return;
  let entries: string[];
  try {
    entries = readdirSync(dir).sort();
  } catch {
    return;
  }
  for (const entry of entries) {
    if (out.length >= maxEntries) return;
    const full = join(dir, entry);
    let stats: import("node:fs").Stats;
    try {
      stats = lstatSync(full);
    } catch {
      continue;
    }
    // Never traverse or expose symlinks: they can point outside the worktree.
    if (stats.isSymbolicLink()) continue;
    if (stats.isDirectory()) {
      if (depth > 0 && !IGNORED_DIRS.has(entry)) {
        out.push(`${full}/`);
        walkFiles(root, full, depth - 1, out, maxEntries);
      }
    } else if (stats.isFile()) {
      out.push(full);
    }
  }
}

export function matchesGlob(path: string, glob: string | undefined): boolean {
  if (!glob) return true;
  const NUL = "\u0000";
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, NUL)
    .replace(/\*/g, "[^/]*")
    .split(NUL)
    .join(".*")
    .replace(/\?/g, ".");
  return new RegExp(`(^|/)${escaped}$`).test(path);
}

async function readStreamCapped(
  stream: ReadableStream<Uint8Array>,
  limit: number,
): Promise<Buffer> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let kept = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value === undefined || value.length === 0 || kept >= limit) continue;
      const remaining = limit - kept;
      const slice = value.length <= remaining ? value : value.subarray(0, remaining);
      chunks.push(slice);
      kept += slice.length;
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(
    chunks.map((chunk) => Buffer.from(chunk)),
    kept,
  );
}

function quoteShellArgument(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function spawnCommand(opts: {
  command: string;
  cwd: string;
  timeoutSeconds: number;
  signal?: AbortSignal;
}): Promise<AgentToolResult> {
  const timeoutMs = Math.min(opts.timeoutSeconds, COMMAND_TIMEOUT_MAX_SECONDS) * 1000;
  return new Promise((resolvePromise) => {
    try {
      const proc = Bun.spawn(["/bin/sh", "-c", opts.command], {
        cwd: opts.cwd,
        stdout: "pipe",
        stderr: "pipe",
        stdin: "ignore",
        detached: true,
        env: {
          PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
          HOME: process.env.HOME ?? "/tmp",
        },
      });
      const pid = proc.pid;
      const killGroup = (signalName: NodeJS.Signals) => {
        try {
          process.kill(-pid, signalName);
        } catch {
          // process group may have already exited
        }
      };
      const stdoutPromise = readStreamCapped(proc.stdout, COMMAND_OUTPUT_CAP_BYTES);
      const stderrPromise = readStreamCapped(proc.stderr, COMMAND_OUTPUT_CAP_BYTES);
      const exitPromise = proc.exited;
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        killGroup("SIGTERM");
        const killTimer = setTimeout(() => killGroup("SIGKILL"), 5000);
        killTimer.unref();
      }, timeoutMs);
      timer.unref();
      const onAbort = () => {
        timedOut = true;
        killGroup("SIGKILL");
      };
      opts.signal?.addEventListener("abort", onAbort, { once: true });
      void exitPromise.finally(() => {
        clearTimeout(timer);
        opts.signal?.removeEventListener("abort", onAbort);
      });
      void (async () => {
        const [stdoutBuffer, stderrBuffer, exitCode] = await Promise.all([
          stdoutPromise,
          stderrPromise,
          exitPromise,
        ]);
        const stdout = stdoutBuffer.toString("utf8");
        const stderr = stderrBuffer.toString("utf8");
        resolvePromise({
          ok: exitCode === 0 && !timedOut,
          summary: opts.signal?.aborted
            ? "Command cancelled"
            : timedOut
              ? `Command timed out after ${timeoutMs / 1000}s`
              : `Command exited with code ${exitCode}`,
          output: capOutput(redact(`${stdout}${stderr.length > 0 ? `\n${stderr}` : ""}`)),
          exitCode: exitCode ?? -1,
        });
      })();
    } catch (error) {
      resolvePromise({
        ok: false,
        summary: `Failed to spawn command: ${error instanceof Error ? error.message : String(error)}`,
        exitCode: -1,
      });
    }
  });
}

function detectTestCommand(worktree: string): string | null {
  const pkgPath = join(worktree, "package.json");
  if (!existsSync(pkgPath)) return null;
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
      scripts?: Record<string, string>;
    };
    const script = pkg.scripts?.test;
    if (typeof script === "string" && script.trim().length > 0) return script.trim();
  } catch {
    // fall through
  }
  if (
    existsSync(join(worktree, "vitest.config.ts")) ||
    existsSync(join(worktree, "vitest.config.mts"))
  ) {
    return "bun test";
  }
  return null;
}

export function createAgentTools(opts: {
  worktree: string;
  testCommand?: string;
  signal?: AbortSignal;
  commandRunner?: CommandRunner;
}): AgentTool[] {
  const worktree = resolve(opts.worktree);
  const state = { reads: 0 };
  const signal = opts.signal;
  const commandRunner = opts.commandRunner;

  const runShellCommand = async (
    command: string,
    cwd: string,
    timeoutSeconds: number,
  ): Promise<AgentToolResult> => {
    if (!commandRunner) {
      return spawnCommand({ command, cwd, timeoutSeconds, signal });
    }
    const result = await commandRunner({
      command,
      cwd,
      timeoutSeconds,
      ...(signal !== undefined ? { signal } : {}),
    });
    const effectiveTimeout = Math.min(timeoutSeconds, COMMAND_TIMEOUT_MAX_SECONDS);
    const summary = signal?.aborted
      ? "Command cancelled"
      : result.timedOut
        ? `Command timed out after ${effectiveTimeout}s`
        : result.exitCode === null
          ? "Command failed to start"
          : `Command exited with code ${result.exitCode}`;
    return {
      ok: result.ok,
      summary,
      output: capOutput(redact(result.output)),
      ...(result.exitCode !== null ? { exitCode: result.exitCode } : {}),
    };
  };

  const read_file: AgentTool = {
    name: "read_file",
    inputSchema: {} as never,
    async execute(raw): Promise<AgentToolResult> {
      const input = raw as { path: string; startLine?: number; endLine?: number };
      state.reads += 1;
      if (state.reads > READ_FILES_PER_STEP) {
        return toolError(`read_file limit exceeded: max ${READ_FILES_PER_STEP} files per step`);
      }
      let target: string;
      try {
        target = resolveInsideWorktree(worktree, input.path);
      } catch (error) {
        return toolError(error instanceof Error ? error.message : String(error));
      }
      let stats: import("node:fs").Stats;
      try {
        stats = lstatSync(target);
      } catch {
        return toolError(`File not found: ${input.path}`);
      }
      if (stats.size > READ_FILE_CAP_BYTES) {
        return toolError(
          `File too large: ${input.path} is ${stats.size} bytes (cap ${READ_FILE_CAP_BYTES} bytes)`,
        );
      }
      let content: string;
      try {
        const buffer = readFileSync(target);
        if (!isTextBuffer(buffer)) {
          return toolError(`File appears to be binary: ${input.path}`);
        }
        content = buffer.toString("utf8");
      } catch (error) {
        return toolError(
          `Cannot read ${input.path}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      const lines = content.split("\n");
      const start = Math.max(1, input.startLine ?? 1);
      const end = Math.min(lines.length, input.endLine ?? lines.length);
      const selected = lines
        .slice(start - 1, end)
        .map((line, index) => `${start + index}: ${redact(line)}`);
      return {
        ok: true,
        summary: `Read ${input.path} lines ${start}-${end}`,
        output: selected.join("\n"),
      };
    },
  };

  const list_dir: AgentTool = {
    name: "list_dir",
    inputSchema: {} as never,
    async execute(raw): Promise<AgentToolResult> {
      const input = raw as { path: string; depth: number };
      let target: string;
      try {
        target = resolveInsideWorktree(worktree, input.path);
      } catch (error) {
        return toolError(error instanceof Error ? error.message : String(error));
      }
      if (!existsSync(target)) return toolError(`Directory not found: ${input.path}`);
      const entries: string[] = [];
      walkFiles(worktree, target, input.depth, entries, LIST_DIR_MAX_ENTRIES + 1);
      const truncated = entries.length > LIST_DIR_MAX_ENTRIES;
      const shown = entries.slice(0, LIST_DIR_MAX_ENTRIES);
      const rel = shown.map((entry) => relative(worktree, entry) || ".");
      const output = rel.map((entry) => (entry.endsWith("/") ? `${entry}` : entry)).join("\n");
      return {
        ok: true,
        summary: truncated
          ? `Listed ${LIST_DIR_MAX_ENTRIES}+ entries under ${input.path} (capped at ${LIST_DIR_MAX_ENTRIES})`
          : `Listed ${rel.length} entries under ${input.path}`,
        output: truncated ? `${output}\n...[truncated at ${LIST_DIR_MAX_ENTRIES} entries]` : output,
      };
    },
  };

  const search: AgentTool = {
    name: "search",
    inputSchema: {} as never,
    async execute(raw): Promise<AgentToolResult> {
      const input = raw as { pattern: string; glob?: string; maxResults: number };
      const max = Math.min(input.maxResults, SEARCH_MAX_MATCHES);
      const files: string[] = [];
      walkFiles(worktree, worktree, 8, files, 20_000);
      const matches: string[] = [];
      for (const file of files) {
        if (matches.length >= max) break;
        const relPath = relative(worktree, file);
        if (!matchesGlob(relPath, input.glob)) continue;
        let buffer: Buffer;
        try {
          buffer = readFileSync(file);
        } catch {
          continue;
        }
        if (buffer.length > 2_000_000 || !isTextBuffer(buffer)) continue;
        const lines = buffer.toString("utf8").split("\n");
        for (let index = 0; index < lines.length; index += 1) {
          if (matches.length >= max) break;
          const line = lines[index];
          if (line === undefined) continue;
          if (line.includes(input.pattern)) {
            matches.push(`${relPath}:${index + 1}: ${redact(line.trim()).slice(0, 200)}`);
          }
        }
      }
      if (matches.length === 0) {
        return { ok: true, summary: `No matches for pattern`, output: "" };
      }
      return {
        ok: true,
        summary: `Found ${matches.length}${matches.length >= max ? `+ (capped at ${max})` : ""} matches`,
        output: matches.join("\n"),
      };
    },
  };

  const write_file: AgentTool = {
    name: "write_file",
    inputSchema: {} as never,
    async execute(raw): Promise<AgentToolResult> {
      const input = raw as { path: string; content: string };
      if (Buffer.byteLength(input.content, "utf8") > WRITE_FILE_CAP_BYTES) {
        return toolError(`Content too large: cap is ${WRITE_FILE_CAP_BYTES} bytes`);
      }
      let target: string;
      try {
        target = resolveInsideWorktree(worktree, input.path);
      } catch (error) {
        return toolError(error instanceof Error ? error.message : String(error));
      }
      try {
        mkdirSync(join(target, ".."), { recursive: true });
        writeFileSync(target, input.content);
      } catch (error) {
        return toolError(
          `Cannot write ${input.path}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return { ok: true, summary: `Wrote ${input.path} (${input.content.length} chars)` };
    },
  };

  const edit_file: AgentTool = {
    name: "edit_file",
    inputSchema: {} as never,
    async execute(raw): Promise<AgentToolResult> {
      const input = raw as { path: string; old: string; new: string };
      if (Buffer.byteLength(input.new, "utf8") > EDIT_DIFF_CAP_BYTES) {
        return toolError(`Replacement too large: cap is ${EDIT_DIFF_CAP_BYTES} bytes`);
      }
      let target: string;
      try {
        target = resolveInsideWorktree(worktree, input.path);
      } catch (error) {
        return toolError(error instanceof Error ? error.message : String(error));
      }
      let content: string;
      try {
        content = readFileSync(target, "utf8");
      } catch {
        return toolError(`File not found or unreadable: ${input.path}`);
      }
      const occurrences = countMatches(content, input.old);
      if (occurrences === 0) {
        return toolError(
          `old string not found in ${input.path}: ${JSON.stringify(input.old.slice(0, 80))}`,
        );
      }
      const updated = content.replace(input.old, input.new);
      try {
        writeFileSync(target, updated);
      } catch (error) {
        return toolError(
          `Cannot write ${input.path}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return {
        ok: true,
        summary: `Edited ${input.path} (1 replacement, ${occurrences} occurrence(s) present)`,
      };
    },
  };

  const run_command: AgentTool = {
    name: "run_command",
    inputSchema: {} as never,
    async execute(raw): Promise<AgentToolResult> {
      const input = raw as { command: string; cwd?: string; timeout?: number };
      let cwd = worktree;
      if (input.cwd !== undefined) {
        try {
          cwd = resolveInsideWorktree(worktree, input.cwd);
        } catch (error) {
          return toolError(error instanceof Error ? error.message : String(error));
        }
        if (!existsSync(cwd)) return toolError(`cwd not found: ${input.cwd}`);
      }
      const requested = input.timeout ?? 120;
      return runShellCommand(input.command, cwd, Math.min(requested, COMMAND_TIMEOUT_MAX_SECONDS));
    },
  };

  const run_tests: AgentTool = {
    name: "run_tests",
    inputSchema: {} as never,
    async execute(raw): Promise<AgentToolResult> {
      const input = raw as { filter?: string };
      const detected = opts.testCommand ?? detectTestCommand(worktree);
      if (!detected) {
        return toolError(
          "No test command detected: no package.json test script and no test config",
        );
      }
      if (input.filter?.includes("\0")) {
        return toolError("Invalid test filter");
      }
      const command = input.filter ? `${detected} ${quoteShellArgument(input.filter)}` : detected;
      return runShellCommand(command, worktree, TESTS_TIMEOUT_SECONDS);
    },
  };

  const git_status: AgentTool = {
    name: "git_status",
    inputSchema: {} as never,
    async execute(): Promise<AgentToolResult> {
      const status = runGit(["status", "--porcelain=v1"], { cwd: worktree });
      const diffStat = runGit(["diff", "--stat"], { cwd: worktree });
      const output =
        `${status.stdout}${diffStat.stdout.trim().length > 0 ? `\n${diffStat.stdout}` : ""}`.trim();
      return {
        ok: status.ok,
        summary: status.ok ? "git status retrieved" : "git status failed",
        output: redact(output),
      };
    },
  };

  const finish: AgentTool = {
    name: "finish",
    inputSchema: {} as never,
    async execute(raw): Promise<AgentToolResult> {
      const input = raw as { summary: string; testsRun: boolean; risks: string[] };
      const risks = input.risks.length > 0 ? ` Risks: ${input.risks.join("; ")}` : "";
      return {
        ok: true,
        summary: `${input.summary}${input.testsRun ? " (tests run)" : " (tests not run)"}${risks}`,
      };
    },
  };

  const tools: AgentTool[] = [
    read_file,
    list_dir,
    search,
    write_file,
    edit_file,
    run_command,
    run_tests,
    git_status,
    finish,
  ];
  Object.defineProperty(tools, "__stepState", { value: state, enumerable: false, writable: true });
  return tools;
}

export function getTool(tools: AgentTool[], name: string): AgentTool | undefined {
  return tools.find((tool) => tool.name === name);
}

export const TOOL_LIMITS = {
  readFileCapBytes: READ_FILE_CAP_BYTES,
  readFilesPerStep: READ_FILES_PER_STEP,
  listDirMaxEntries: LIST_DIR_MAX_ENTRIES,
  searchMaxMatches: SEARCH_MAX_MATCHES,
  writeFileCapBytes: WRITE_FILE_CAP_BYTES,
  editDiffCapBytes: EDIT_DIFF_CAP_BYTES,
  commandOutputCapBytes: COMMAND_OUTPUT_CAP_BYTES,
  commandTimeoutMaxSeconds: COMMAND_TIMEOUT_MAX_SECONDS,
  testsTimeoutSeconds: TESTS_TIMEOUT_CAP_SECONDS,
} as const;
