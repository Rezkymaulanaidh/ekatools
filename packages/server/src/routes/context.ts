import type { AdapterInfo, DbHandle, LlmClientFactory } from "@ekatools/core";
import type { PreviewDto, RunDto } from "@ekatools/shared";
import type { PreviewLookup } from "../preview/proxy";

export type AppDatabase = DbHandle["db"];

/** Minimal contract the preview routes need; the real manager satisfies it. */
export interface PreviewManagerLike {
  start(input: {
    taskId: string;
    worktree: string;
    command?: string[];
    installFirst?: boolean;
  }): Promise<PreviewDto>;
  stop(id: string): Promise<{ status: string }>;
  get(id: string): PreviewDto | undefined;
  list(taskId?: string): PreviewDto[];
  log(id: string, lines?: string): string;
}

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
  previewManager?: PreviewManagerLike;
  previewLookup?: PreviewLookup;
}
