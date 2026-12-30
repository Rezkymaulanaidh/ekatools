import type {
  AdapterInfo,
  DbHandle,
  DesktopNotificationInput,
  LlmClientFactory,
  PluginRegistry,
  RunChatTurnInput,
  RunChatTurnResult,
} from "@ekatools/core";
import type {
  DeploymentDto,
  DeploymentStatus,
  DeployPreflightDto,
  DeployProvider,
  EnvVarDto,
  PreviewDto,
  RunDto,
  ServerNetworkInfo,
  SetEnvVarRequest,
} from "@ekatools/shared";
import type { PreviewLookup } from "../preview/proxy";

export type AppDatabase = DbHandle["db"];

/** Minimal contract the preview routes need; the real manager satisfies it. */
export interface PreviewManagerLike {
  start(input: {
    taskId: string;
    worktree: string;
    projectRoot?: string;
    projectId?: string;
    appId?: string;
    previewConfig?: import("@ekatools/shared").ProjectConfig["preview"];
    command?: string[];
    installFirst?: boolean;
    envOptIn?: boolean;
  }): Promise<PreviewDto>;
  stop(id: string): Promise<{ status: string }>;
  get(id: string): PreviewDto | undefined;
  list(taskId?: string): PreviewDto[];
  log(id: string, lines?: string): string;
}

export type DeployEnvironment = "production" | "preview" | "development";

export interface DeployPreflightInput {
  projectId: string;
  projectRoot?: string;
  provider: DeployProvider;
  environment?: DeployEnvironment;
  branch?: string;
  commitSha?: string;
  buildCommand?: string[];
  outputDir?: string;
}

export interface DeployInput extends DeployPreflightInput {
  confirm: boolean;
}

export type DeployEvent =
  | { type: "deploy.log"; deploymentId: string; line: string; at: string }
  | { type: "deploy.status"; deploymentId: string; status: DeploymentStatus; at: string };

export type DeployEmit = (event: DeployEvent) => void;

/**
 * Minimal contract the deployment routes need; the real core `DeployEngine`
 * adapter satisfies it. `deploy` resolves once the deployment record exists
 * with the build still running in the background, emitting log/status events.
 */
export interface DeployEngineLike {
  preflight(input: DeployPreflightInput): Promise<DeployPreflightDto>;
  deploy(input: DeployInput, emit: DeployEmit): Promise<DeploymentDto>;
  getDeployment(id: string): Promise<DeploymentDto | undefined>;
  listDeployments(query?: { projectId?: string }): Promise<DeploymentDto[]>;
  cancelDeployment(id: string): Promise<DeploymentDto>;
  rollbackDeployment(id: string): Promise<DeploymentDto>;
  /** Full or tailed deploy log; falls back to reading `logPath` when absent. */
  log?(id: string, lines?: number): string;
  setEnvVar(input: { projectId: string } & SetEnvVarRequest): Promise<EnvVarDto>;
  listEnvVars(projectId: string): Promise<EnvVarDto[]>;
  deleteEnvVar(id: string): Promise<boolean>;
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
  queueSource?: "manual" | "continuous";
  parentRunId?: string;
  attempt?: number;
}

export type ChatRunner = (input: RunChatTurnInput) => Promise<RunChatTurnResult>;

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
  pluginRegistry: PluginRegistry;
  network?: ServerNetworkInfo;
  runStarter?: RunStarter;
  createRunRecord?: (input: CreateRunRecordInput) => Promise<RunDto>;
  adapterDetector?: () => Promise<AdapterInfo[]>;
  previewManager?: PreviewManagerLike;
  previewLookup?: PreviewLookup;
  deployEngine?: DeployEngineLike;
  notifyDesktop?: (input: DesktopNotificationInput) => Promise<unknown>;
  chatRunner?: ChatRunner;
}
