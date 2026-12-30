import type { LlmClientFactory } from "@ekatools/core";
import type { RunEvent } from "@ekatools/shared";

export type RunStarter = (input: {
  taskId: string;
  runId: string;
  agent?: string;
  model?: string;
  budgetTokens?: number;
  signal: AbortSignal;
  emit: (event: RunEvent) => void;
}) => Promise<{ status: string; exitCode: number }>;

export interface CliIO {
  stdin?: NodeJS.ReadableStream;
  stdout: (chunk: string) => void;
  stderr: (chunk: string) => void;
  env: Record<string, string | undefined>;
  cwd: string;
  homeDir: string;
  llmFactory?: LlmClientFactory;
  openBrowser?: (url: string) => void;
  fetchImpl?: typeof fetch;
  runStarter?: RunStarter;
  exit?: (code: number) => never;
}

export interface ResolvedCliIO {
  stdin?: NodeJS.ReadableStream;
  stdout: (chunk: string) => void;
  stderr: (chunk: string) => void;
  env: Record<string, string | undefined>;
  cwd: string;
  homeDir: string;
  llmFactory?: LlmClientFactory;
  openBrowser: (url: string) => void;
  fetchImpl?: typeof fetch;
  runStarter?: RunStarter;
}

export interface CliContext {
  io: ResolvedCliIO;
  json: boolean;
}

export class CliExitError extends Error {
  readonly code: number;

  constructor(code: number, message = "Command exited without errors") {
    super(message);
    this.name = "CliExitError";
    this.code = code;
  }
}

export function writeLine(write: (chunk: string) => void, line: string): void {
  write(`${line}\n`);
}

export function writeJson(ctx: CliContext, value: unknown): void {
  ctx.io.stdout(`${JSON.stringify(value)}\n`);
}

export function writeHuman(ctx: CliContext, line: string): void {
  ctx.io.stdout(`${line}\n`);
}
