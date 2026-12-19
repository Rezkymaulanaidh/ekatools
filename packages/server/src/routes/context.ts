import type { DbHandle, LlmClientFactory } from "@ekatools/core";

export type AppDatabase = DbHandle["db"];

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
}
