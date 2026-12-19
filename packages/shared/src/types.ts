export interface ProjectDto {
  id: string;
  name: string;
  rootPath: string;
  baseBranch: string;
  outputLanguage: "en" | "id";
  agentDefault: string;
  modelDefault: string | null;
  budgetTokens: number;
  autoApprove: boolean;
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

export interface ProviderInfo {
  id: string;
  envKey: string;
  configured: boolean;
  source: "env" | "project" | "user" | "missing";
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
}
