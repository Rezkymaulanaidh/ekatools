import type { ArtifactKind, ChatToolName, TaskStatus } from "@ekatools/shared";
import type { Generated } from "kysely";

export interface ProjectsTable {
  id: string;
  name: string;
  rootPath: string;
  baseBranch: Generated<string>;
  outputLanguage: Generated<string>;
  agentDefault: Generated<string>;
  modelDefault: string | null;
  budgetTokens: Generated<number>;
  autoApprove: Generated<number>;
  archivedAt: string | null;
  createdAt: Generated<string>;
  updatedAt: Generated<string>;
}

export interface ArtifactsTable {
  id: string;
  projectId: string;
  kind: ArtifactKind;
  currentVersion: Generated<number>;
  createdAt: Generated<string>;
  updatedAt: Generated<string>;
}

export interface ArtifactVersionsTable {
  id: string;
  artifactId: string;
  version: number;
  content: string;
  source: "model" | "user" | "import";
  model: string | null;
  promptHash: string | null;
  createdAt: Generated<string>;
}

export interface TasksTable {
  id: string;
  projectId: string;
  title: string;
  description: string;
  acceptance: string;
  status: Generated<TaskStatus>;
  priority: Generated<number>;
  estimateRuns: Generated<number>;
  requirementIds: Generated<string>;
  filesHint: Generated<string>;
  branch: string | null;
  worktreePath: string | null;
  baseSha: string | null;
  stale: Generated<number>;
  createdAt: Generated<string>;
  updatedAt: Generated<string>;
}

export interface TaskDependenciesTable {
  taskId: string;
  dependsOnId: string;
}

export interface RunsTable {
  id: string;
  taskId: string;
  agent: string;
  model: string | null;
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled" | "interrupted";
  attempt: Generated<number>;
  parentRunId: string | null;
  promptTokens: Generated<number>;
  outputTokens: Generated<number>;
  costUsd: Generated<number>;
  steps: Generated<number>;
  exitCode: number | null;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  summary: string | null;
  pinned: Generated<number>;
  queueSource: Generated<"manual" | "continuous">;
  cancelReason: "user" | "continuous_stop" | null;
  budgetTokens: number | null;
  createdAt: Generated<string>;
}

export interface ContinuousStateTable {
  projectId: string;
  paused: Generated<number>;
  updatedAt: string;
}

export interface RunEventsTable {
  id: Generated<number>;
  runId: string;
  seq: number;
  type: string;
  payload: string;
  createdAt: Generated<string>;
}

export interface ToolCallsTable {
  id: string;
  runId: string;
  seq: number;
  tool: string;
  input: string;
  decision: "allow" | "deny" | "ask" | "auto";
  reason: string | null;
  output: string | null;
  exitCode: number | null;
  durationMs: number | null;
  createdAt: Generated<string>;
}

export interface FileChangesTable {
  id: string;
  runId: string;
  path: string;
  change: "added" | "modified" | "deleted" | "renamed";
  additions: Generated<number>;
  deletions: Generated<number>;
  approved: number | null;
  createdAt: Generated<string>;
}

export interface ApprovalsTable {
  id: string;
  taskId: string;
  runId: string | null;
  scope: string;
  decision: "approved" | "rejected" | "partial";
  notes: string | null;
  mergeSha: string | null;
  createdAt: Generated<string>;
}

export interface AuditEventsTable {
  id: string;
  projectId: string;
  taskId: string | null;
  type: string;
  payload: string;
  createdAt: Generated<string>;
}

export interface PreviewsTable {
  id: string;
  projectId: string;
  taskId: string | null;
  rootPath: string;
  command: string;
  port: number;
  status: "starting" | "ready" | "crashed" | "stopped";
  pid: number | null;
  startedAt: string;
  stoppedAt: string | null;
}

export interface DeploymentsTable {
  id: string;
  projectId: string;
  provider: "vercel" | "netlify" | "cloudflare";
  environment: Generated<string>;
  branch: string;
  commitSha: string;
  url: string | null;
  providerId: string | null;
  status: "queued" | "building" | "ready" | "failed" | "cancelled";
  logPath: string | null;
  rollbackOf: string | null;
  createdAt: Generated<string>;
  finishedAt: string | null;
}

export interface EnvVarsTable {
  id: string;
  projectId: string;
  key: string;
  valueEnc: string;
  scope: Generated<string>;
  provider: string | null;
  environment: string | null;
  createdAt: Generated<string>;
  updatedAt: Generated<string>;
}

export interface AgentProfilesTable {
  id: string;
  name: string;
  kind: "builtin" | "external";
  adapter: string | null;
  command: string | null;
  args: string | null;
  available: Generated<number>;
  version: string | null;
  checkedAt: string | null;
}

export interface SettingsTable {
  key: string;
  value: string;
  updatedAt: Generated<string>;
}

export interface UsageDailyTable {
  day: string;
  promptTokens: Generated<number>;
  outputTokens: Generated<number>;
  costUsd: Generated<number>;
  runs: Generated<number>;
}

export interface ChatSessionsTable {
  id: string;
  projectId: string | null;
  title: string;
  archivedAt: string | null;
  createdAt: Generated<string>;
  updatedAt: Generated<string>;
}

export interface PlanningSessionsTable {
  id: string;
  projectId: string;
  messages: string;
  promptDraft: string;
  createdAt: Generated<string>;
  updatedAt: Generated<string>;
}

export interface ChatMessagesTable {
  id: string;
  sessionId: string;
  role: "user" | "assistant";
  content: string;
  thinking: string | null;
  status: "streaming" | "complete" | "error" | "cancelled";
  usageJson: string | null;
  createdAt: Generated<string>;
  updatedAt: Generated<string>;
}

export interface AnalyticsEventsTable {
  id: Generated<number>;
  type: string;
  payload: string;
  createdAt: Generated<string>;
}

export interface ChatToolCallsTable {
  id: string;
  sessionId: string;
  messageId: string;
  toolName: ChatToolName;
  inputJson: string;
  scope: "inside_project" | "outside_project";
  riskWarning: string | null;
  decision: "pending" | "approved" | "denied";
  status: "pending" | "approved" | "running" | "succeeded" | "failed" | "denied" | "cancelled";
  resultText: string | null;
  errorText: string | null;
  createdAt: Generated<string>;
  decidedAt: string | null;
  finishedAt: string | null;
}

export interface Database {
  projects: ProjectsTable;
  artifacts: ArtifactsTable;
  artifactVersions: ArtifactVersionsTable;
  tasks: TasksTable;
  taskDependencies: TaskDependenciesTable;
  runs: RunsTable;
  continuousState: ContinuousStateTable;
  runEvents: RunEventsTable;
  toolCalls: ToolCallsTable;
  fileChanges: FileChangesTable;
  approvals: ApprovalsTable;
  auditEvents: AuditEventsTable;
  previews: PreviewsTable;
  deployments: DeploymentsTable;
  envVars: EnvVarsTable;
  agentProfiles: AgentProfilesTable;
  settings: SettingsTable;
  usageDaily: UsageDailyTable;
  chatSessions: ChatSessionsTable;
  planningSessions: PlanningSessionsTable;
  chatMessages: ChatMessagesTable;
  chatToolCalls: ChatToolCallsTable;
  analyticsEvents: AnalyticsEventsTable;
}
