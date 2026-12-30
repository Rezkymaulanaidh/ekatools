import type { RunEvent } from "@ekatools/shared";
import type { ProcessExecutor } from "../sandbox/executor";

export type BuiltinAdapterId = "opencode" | "claude-code" | "cursor" | "aider";

export type AdapterId = string;

export interface AdapterInfo {
  id: AdapterId;
  binary: string;
  available: boolean;
  version: string | null;
  flags: string[];
  installHint: string;
}

export interface AdapterRunInput {
  taskId: string;
  runId: string;
  worktree: string;
  prompt: string;
  signal: AbortSignal;
  onEvent: (event: RunEvent) => void;
  logDir: string;
  processExecutor?: ProcessExecutor;
}

export interface AdapterRunResult {
  status: "succeeded" | "failed" | "cancelled" | "no_changes";
  exitCode: number;
  durationMs: number;
}

export interface AgentAdapter {
  id: AdapterId;
  binary: string;
  detect(): Promise<AdapterInfo>;
  run(input: AdapterRunInput): Promise<AdapterRunResult>;
}
