import { Database as SqliteDatabase } from "bun:sqlite";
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

/** Physically restore a freshly initialized project database to schema version 12. */
export function downgradeVerificationWorkflowSchema(root: string): void {
  const raw = new SqliteDatabase(join(root, ".ekatools", "state.db"));
  try {
    raw.exec("PRAGMA busy_timeout = 5000;");
    raw.exec("PRAGMA foreign_keys = OFF;");
    raw.exec(`
      DROP TABLE verification_evidence;
      DROP TABLE task_checks;
      DROP TABLE verification_runs;
      DROP TABLE review_comments;
      DROP TABLE task_locks;
      DROP TABLE merge_queue;
      DROP TABLE checkpoints;
      DROP TABLE plan_variants;
      DROP TABLE adrs;
      ALTER TABLE tasks DROP COLUMN risk;
      ALTER TABLE tasks DROP COLUMN complexity;
      UPDATE settings SET value = '12' WHERE key = 'schema_version';
    `);
    raw.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  } finally {
    raw.close();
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
