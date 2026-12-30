import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LlmClientFactory } from "@ekatools/core";
import { runCli } from "../src/index";

const dirs: string[] = [];

export function tempDir(prefix = "ekatools-cli-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

export function cleanupDirs(): void {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface CliRunOptions {
  cwd: string;
  homeDir?: string;
  env?: Record<string, string | undefined>;
  llmFactory?: LlmClientFactory;
  fetchImpl?: typeof fetch;
  openBrowser?: (url: string) => void;
  stdin?: NodeJS.ReadableStream;
  runStarter?: (input: {
    taskId: string;
    runId: string;
    agent?: string;
    model?: string;
    budgetTokens?: number;
    signal: AbortSignal;
    emit: (event: import("@ekatools/shared").RunEvent) => void;
  }) => Promise<{ status: string; exitCode: number }>;
}

export interface CliRunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export async function runEka(argv: string[], opts: CliRunOptions): Promise<CliRunResult> {
  let stdout = "";
  let stderr = "";
  const code = await runCli(argv, {
    stdout: (chunk) => {
      stdout += chunk;
    },
    stderr: (chunk) => {
      stderr += chunk;
    },
    env: opts.env ?? {},
    cwd: opts.cwd,
    homeDir: opts.homeDir ?? opts.cwd,
    ...(opts.llmFactory ? { llmFactory: opts.llmFactory } : {}),
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
    ...(opts.openBrowser ? { openBrowser: opts.openBrowser } : {}),
    ...(opts.runStarter ? { runStarter: opts.runStarter } : {}),
    ...(opts.stdin ? { stdin: opts.stdin } : {}),
  });
  return { code, stdout, stderr };
}

export function parseJsonOutput<T>(stdout: string): T {
  return JSON.parse(stdout) as T;
}

export interface ErrorOutput {
  error: {
    code: string;
    message: string;
    details?: unknown;
    remediation?: string;
  };
}

export function parseErrorOutput(stderr: string): ErrorOutput {
  return JSON.parse(stderr) as ErrorOutput;
}
