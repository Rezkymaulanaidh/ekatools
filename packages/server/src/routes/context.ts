import type { AdapterInfo, DbHandle, LlmClientFactory } from "@ekatools/core";
import type { RunDto } from "@ekatools/shared";

export type AppDatabase = DbHandle["db"];

export interface RunStarterInput {
  taskId: string;
  runId: string;
  agent?: string;
  model?: string;
  budgetTokens?: number;
  signal: AbortSignal;
  emit: (event: import("@ekatools/shared").RunEvent) => void;
}

export type RunStarter = (input: RunStarterInput) => Promise<{
  status: "succeeded" | "failed" | "cancelled";
  exitCode: number;
}>;

export interface CreateRunRecordInput {
  taskId: string;
  agent: string;
  model?: string;
  budgetTokens?: number;
}

export interface RouteContext {
  db: AppDatabase;
  projectRoot: string;
  env: Record<string, string | undefined>;
  homeDir: string;
  llmFactory?: LlmClientFactory;
  fetchImpl?: typeof fetch;
  now: () => number;
  token: string;
  csrfToken: string;
  version: string;
  runStarter?: RunStarter;
  createRunRecord?: (input: CreateRunRecordInput) => Promise<RunDto>;
  adapterDetector?: () => Promise<AdapterInfo[]>;
}
