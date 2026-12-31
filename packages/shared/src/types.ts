import type { ProjectCategory } from "./project-categories";

export interface ProjectDto {
  id: string;
  name: string;
  rootPath: string;
  baseBranch: string;
  outputLanguage: "en" | "id";
  category: ProjectCategory;
  tags: string[];
  agentDefault: string;
  modelDefault: string | null;
  budgetTokens: number;
  autoApprove: boolean;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DetectionReport {
  git: {
    isRepo: boolean;
    branch: string | null;
    headSha: string | null;
    dirty: boolean;
  };
  packageManager: "bun" | "npm" | "pnpm" | "yarn" | null;
  framework: "next" | "astro" | "remix" | "sveltekit" | "vite" | "hono" | "unknown";
  testRunner: "vitest" | "jest" | null;
  packageJson: boolean;
}

export interface ArtifactVersionMeta {
  id: string;
  artifactId: string;
  version: number;
  source: "model" | "user" | "import";
  model: string | null;
  promptHash: string | null;
  createdAt: string;
}

export interface ArtifactDto {
  id: string;
  projectId: string;
  kind: "prd" | "stack" | "tasks" | "notes";
  currentVersion: number;
  content: unknown;
  createdAt: string;
  updatedAt: string;
}

export type TaskStatus =
  | "backlog"
  | "ready"
  | "running"
  | "review"
  | "changes"
  | "done"
  | "blocked"
  | "failed"
  | "cancelled";

export type RunStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled" | "interrupted";

export interface RunDto {
  id: string;
  taskId: string;
  agent: string;
  model: string | null;
  status: RunStatus;
  attempt: number;
  parentRunId: string | null;
  promptTokens: number;
  outputTokens: number;
  costUsd: number;
  steps: number;
  exitCode: number | null;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  queueSource: "manual" | "continuous";
  cancelReason: "user" | "continuous_stop" | null;
}

export interface ContinuousStatusDto {
  projectId: string;
  state: "stopped" | "running" | "paused";
  enabled: boolean;
  paused: boolean;
  autoApprove: boolean;
  maxConcurrentRuns: number;
  activeRunIds: string[];
  queuedRunIds: string[];
  readyTaskIds: string[];
}

export interface ContinuousActionResponse {
  status: ContinuousStatusDto;
}

export type TaskRisk = "low" | "medium" | "high";
export type TaskComplexity = "low" | "medium" | "high";

export interface TaskDto {
  id: string;
  projectId: string;
  title: string;
  description: string;
  acceptance: string[];
  status: TaskStatus;
  priority: number;
  estimateRuns: number;
  requirementIds: string[];
  filesHint: string[];
  dependsOn: string[];
  branch: string | null;
  worktreePath: string | null;
  baseSha: string | null;
  stale: boolean;
  risk?: TaskRisk | null;
  complexity?: TaskComplexity | null;
  createdAt: string;
  updatedAt: string;
}

export interface UsageSummary {
  promptTokens: number;
  outputTokens: number;
  costUsd: number | null;
  calls: number;
}

export interface PlanResult {
  projectId: string;
  model: string;
  artifacts: {
    prd: ArtifactDto;
    stack: ArtifactDto;
    tasks: ArtifactDto;
  };
  tasks: TaskDto[];
  topologicalOrder: string[];
  staleTaskIds: string[];
  usage: UsageSummary;
  generated: boolean;
}

export interface ExportFile {
  path: string;
  bytes: number;
}

export interface ExportResult {
  format: "markdown" | "json";
  files: ExportFile[];
  dryRun: boolean;
}

export type ProviderProtocol = "openai-compatible" | "anthropic";

export interface ProviderInfo {
  id: string;
  label: string;
  custom: boolean;
  protocol: ProviderProtocol;
  overridden: boolean;
  envKey: string;
  keyRequired: boolean;
  baseUrl: string | null;
  validatePath: string;
  configured: boolean;
  source: "env" | "project" | "user" | "keychain" | "missing";
  masked: string | null;
  defaultModels: string[];
}

export interface AgentCheck {
  id: string;
  available: boolean;
  version: string | null;
  installHint: string;
}

export interface DoctorCheck {
  id: string;
  label: string;
  status: "ok" | "warn" | "fail";
  detail: string;
  remediation?: string;
}

export interface DoctorReport {
  ok: boolean;
  version: string;
  checks: DoctorCheck[];
  fixes?: string[];
}

export type MergeStrategy = "squash" | "merge" | "rebase" | "patch-only";

export interface DiffHunk {
  id: string;
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
}

export interface DiffFile {
  path: string;
  oldPath: string | null;
  change: "added" | "modified" | "deleted" | "renamed";
  binary: boolean;
  sizeBytes: number | null;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
}

export interface TaskDiff {
  taskId: string;
  branch: string;
  baseSha: string;
  targetBranch: string;
  targetSha: string;
  targetMoved: boolean;
  files: DiffFile[];
  additions: number;
  deletions: number;
}

export interface WorkspaceInfo {
  rootPath: string;
  isGitRepo: boolean;
  baseBranch: string;
  baseSha: string;
  headSha: string;
  dirty: boolean;
  dirtyFiles: string[];
  warnings: string[];
}

export interface TaskWorktreeInfo {
  taskId: string;
  branch: string;
  worktreePath: string;
  baseSha: string;
  created: boolean;
}

export interface TaskVerificationSummary {
  runId: string;
  status: VerificationRunStatus;
  passed: number;
  failed: number;
  total: number;
  dodOk: boolean;
  updatedAt: string;
}

export interface TaskBoardItem extends TaskDto {
  boardStatus: TaskStatus;
  blockedBy: Array<{ id: string; title: string; status: TaskStatus }>;
  verification?: TaskVerificationSummary | null;
}

export interface TaskBoard {
  projectId: string;
  counts: Record<TaskStatus, number>;
  progress: { done: number; total: number; percent: number };
  tasks: TaskBoardItem[];
}

export interface AuditEventDto {
  id: string;
  projectId: string;
  taskId: string | null;
  type: string;
  payload: unknown;
  createdAt: string;
}

export interface ApprovalDecision {
  path: string;
  hunks: "all" | string[];
}

export interface PullRequestOptions {
  title?: string;
  body?: string;
  draft?: boolean;
  base?: string;
}

export interface PullRequestDto {
  taskId: string;
  provider: "github";
  owner: string;
  repo: string;
  number: number;
  url: string;
  title: string;
  baseBranch: string;
  headBranch: string;
  draft: boolean;
  alreadyExisted: boolean;
  createdAt: string;
}

export interface CreatePullRequestRequest extends PullRequestOptions {
  confirm: boolean;
}

export interface ApproveTaskRequest {
  decisions?: ApprovalDecision[];
  mergeStrategy?: MergeStrategy;
  deleteWorktree?: boolean;
  deleteBranch?: boolean;
  message?: string;
  createPullRequest?: boolean;
  pullRequest?: PullRequestOptions;
}

export interface ApproveTaskResponse {
  taskId: string;
  status: TaskStatus;
  mergeSha: string | null;
  rejected: string[];
  strategy: MergeStrategy;
  branchDeleted: boolean;
  worktreeRemoved: boolean;
  patchPath?: string;
  pullRequest?: PullRequestDto;
  alreadyApproved?: boolean;
}

export interface RejectTaskRequest {
  note?: string;
  deleteBranch?: boolean;
}

export interface RejectTaskResponse {
  taskId: string;
  status: TaskStatus;
  branchDeleted: boolean;
  worktreeRemoved: boolean;
}

export interface RequestChangesRequest {
  notes: string[];
}

export interface RequestChangesResponse {
  taskId: string;
  status: TaskStatus;
  notes: string[];
  iteration: number;
}

export interface StartTaskRequest {
  base?: string;
}

export interface StartTaskResponse {
  task: TaskDto;
  worktree: TaskWorktreeInfo;
  warnings: string[];
}

export interface WorkspacePrepareResponse {
  workspace: WorkspaceInfo;
}

export type VerificationRunStatus = "pending" | "running" | "passed" | "failed" | "skipped";
export type VerificationStatus = "passed" | "failed" | "skipped" | "error";
export type TaskCheckStatus = "pending" | "passed" | "failed" | "skipped" | "error";
export type VerificationCheckKind = "lint" | "typecheck" | "test" | "build" | "custom";

export interface VerificationRunDto {
  id: string;
  projectId: string;
  taskId: string;
  runId: string | null;
  status: VerificationRunStatus;
  coverage: unknown | null;
  changedFilesCount: number;
  additions: number;
  deletions: number;
  summary: string;
  createdAt: string;
}

export interface VerificationEvidenceDto {
  id: string;
  projectId: string;
  taskId: string;
  runId: string | null;
  verificationRunId: string | null;
  kind: string;
  command: string | null;
  status: VerificationStatus;
  exitCode: number | null;
  durationMs: number | null;
  summary: string;
  output: string;
  createdAt: string;
}

export interface TaskCheckDto {
  id: string;
  taskId: string;
  requirementId: string | null;
  criterion: string;
  checkKind: string;
  command: string | null;
  status: TaskCheckStatus;
  lastEvidenceId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReviewCommentDto {
  id: string;
  taskId: string;
  filePath: string;
  hunkId: string | null;
  line: number | null;
  body: string;
  author: string;
  resolved: boolean;
  stale: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CreateReviewCommentRequest {
  filePath: string;
  hunkId?: string | null;
  line?: number | null;
  body: string;
  author?: string;
}

export interface UpdateReviewCommentRequest {
  body?: string;
  resolved?: boolean;
}

export interface ReviewCommentsResponse {
  comments: ReviewCommentDto[];
}

export interface ReviewCommentResponse {
  comment: ReviewCommentDto;
}

export interface DeleteReviewCommentResponse {
  deleted: true;
  id: string;
}

export interface TaskLockDto {
  taskId: string;
  owner: string;
  runId: string | null;
  acquiredAt: string;
  expiresAt: string;
}

export type MergeQueueStatus = "queued" | "running" | "merged" | "failed" | "cancelled";

export interface MergeQueueItemDto {
  id: string;
  projectId: string;
  taskId: string;
  status: MergeQueueStatus;
  position: number;
  strategy: string;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
}

export interface CheckpointDto {
  id: string;
  projectId: string;
  taskId: string | null;
  runId: string | null;
  label: string;
  kind: string;
  ref: string;
  metadata: string;
  createdAt: string;
}

export type PlanVariantStatus = "draft" | "selected" | "archived";

export interface PlanVariantDto {
  id: string;
  projectId: string;
  name: string;
  label: string | null;
  status: PlanVariantStatus;
  prd: string | null;
  stack: string | null;
  tasks: string | null;
  summary: string;
  createdAt: string;
  updatedAt: string;
  selectedAt: string | null;
}

export type AdrStatus = "proposed" | "accepted" | "rejected" | "superseded";

export interface AdrDto {
  id: string;
  projectId: string;
  title: string;
  status: AdrStatus;
  context: string;
  decision: string;
  consequences: string;
  taskId: string | null;
  createdAt: string;
  updatedAt: string;
}
