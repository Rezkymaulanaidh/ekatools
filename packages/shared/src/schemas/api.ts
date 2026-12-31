import { z } from "zod";
import { PLANNING_MESSAGE_MAX_LENGTH, PLANNING_PROMPT_MAX_LENGTH } from "../constants";
import type { StudioHostMode } from "../host";
import { projectCategorySchema, projectTagsSchema } from "../project-categories";
import { PROJECT_TEMPLATE_IDS } from "../templates";
import { visionOverrideSchema } from "../vision";
import {
  modelStringSchema,
  prioritySchema,
  requirementIdSchema,
  taskIdSchema,
  taskStatusSchema,
} from "./common";
import { designInputSchema } from "./design";
import { sandboxConfigPatchSchema } from "./project";
import { taskDtoSchema } from "./workspace";

const nonEmptyString = z.string().trim().min(1);

export const createProjectRequestSchema = z.strictObject({
  path: z.string().min(1).optional(),
  name: nonEmptyString,
  idea: z.string().optional(),
  outputLanguage: z.enum(["en", "id", "auto"]).optional(),
  template: z.enum(PROJECT_TEMPLATE_IDS).optional(),
  category: projectCategorySchema.optional(),
  tags: projectTagsSchema.optional(),
  design: designInputSchema.optional(),
});

export const serverNetworkInfoSchema = z.object({
  host: z.string().min(1),
  mode: z.enum(["loopback", "private"]),
  port: z.number().int().min(0).max(65535),
  urls: z.array(
    z.object({
      url: z.string().url(),
      kind: z.enum(["local", "private"]),
    }),
  ),
});

export const planRequestSchema = z.strictObject({
  model: modelStringSchema.optional(),
  regenerate: z.boolean().optional(),
  idea: z.string().optional(),
  mode: z.enum(["auto", "custom"]).optional(),
  prompt: z.string().trim().min(1).max(2_000_000).optional(),
  longForm: z.boolean().optional(),
});

export const planningMessageSchema = z.strictObject({
  id: z.string().min(1),
  role: z.enum(["user", "assistant"]),
  content: z.string(),
  createdAt: z.string().min(1),
});

export const planningSessionSchema = z.strictObject({
  id: z.string().min(1),
  projectId: z.string().min(1),
  messages: z.array(planningMessageSchema),
  promptDraft: z.string().max(PLANNING_PROMPT_MAX_LENGTH),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

export const sendPlanningMessageRequestSchema = z.strictObject({
  content: nonEmptyString.max(PLANNING_MESSAGE_MAX_LENGTH),
});

export const draftPlanningPromptRequestSchema = z.strictObject({
  instruction: nonEmptyString.max(4000).optional(),
});

export const updateArtifactRequestSchema = z.strictObject({
  content: z.unknown(),
});

export const regenerateArtifactRequestSchema = z.strictObject({
  model: modelStringSchema.optional(),
});

export const createTaskRequestSchema = z.strictObject({
  title: nonEmptyString,
  description: nonEmptyString,
  requirementIds: z.array(requirementIdSchema),
  acceptance: z.array(nonEmptyString).min(1),
  dependsOn: z.array(taskIdSchema).default([]),
  filesHint: z.array(z.string()).default([]),
  priority: prioritySchema.default(2),
  estimateRuns: z.number().int().min(1).default(1),
});

export const updateTaskRequestSchema = z.strictObject({
  title: nonEmptyString.optional(),
  description: nonEmptyString.optional(),
  acceptance: z.array(nonEmptyString).min(1).optional(),
  priority: prioritySchema.optional(),
  estimateRuns: z.number().int().min(1).optional(),
  requirementIds: z.array(requirementIdSchema).optional(),
  filesHint: z.array(z.string()).optional(),
  dependsOn: z.array(taskIdSchema).optional(),
  status: taskStatusSchema.optional(),
});

export const exportRequestSchema = z.strictObject({
  format: z.enum(["markdown", "json"]),
  outDir: z.string().optional(),
  dryRun: z.boolean().optional(),
  projectId: z.string().min(1).optional(),
});

export const updateConfigRequestSchema = z.strictObject({
  name: nonEmptyString.optional(),
  baseBranch: nonEmptyString.optional(),
  outputLanguage: z.enum(["en", "id", "auto"]).optional(),
  category: projectCategorySchema.optional(),
  tags: projectTagsSchema.optional(),
  model: z
    .strictObject({
      planner: z.string().nullable().optional(),
      executor: z.string().nullable().optional(),
    })
    .optional(),
  budget: z
    .strictObject({
      tokensPerRun: z.number().int().positive().optional(),
      usdPerDay: z.number().positive().optional(),
    })
    .optional(),
  agent: z
    .strictObject({
      default: nonEmptyString.optional(),
      fallback: z.array(nonEmptyString).optional(),
    })
    .optional(),
  policy: z
    .strictObject({
      mode: z.enum(["strict", "standard", "permissive"]).optional(),
      allow: z.array(z.string()).optional(),
      deny: z.array(z.string()).optional(),
      requireConfirmation: z.array(z.string()).optional(),
    })
    .optional(),
  preview: z
    .strictObject({
      command: z.string().nullable().optional(),
      port: z.number().int().nullable().optional(),
      idleTimeoutMinutes: z.number().int().positive().optional(),
    })
    .optional(),
  deploy: z
    .strictObject({
      provider: z
        .string()
        .trim()
        .regex(/^[a-z0-9][a-z0-9_-]{0,47}$/)
        .nullable()
        .optional(),
      buildCommand: z.string().nullable().optional(),
      outputDir: z.string().nullable().optional(),
    })
    .optional(),
  contextPolicy: z.enum(["minimal", "standard", "full"]).optional(),
  notifications: z
    .strictObject({
      desktop: z.boolean().optional(),
    })
    .optional(),
  continuous: z
    .strictObject({
      enabled: z.boolean().optional(),
      autoApprove: z.boolean().optional(),
    })
    .optional(),
  liveScreen: z
    .strictObject({
      visionOverride: visionOverrideSchema.optional(),
    })
    .optional(),
  sandbox: sandboxConfigPatchSchema.optional(),
});

export const restoreProjectBackupRequestSchema = z.strictObject({
  targetPath: nonEmptyString.optional(),
});

export const patchProjectRequestSchema = z.strictObject({
  name: nonEmptyString.optional(),
  baseBranch: nonEmptyString.optional(),
  outputLanguage: z.enum(["en", "id", "auto"]).optional(),
  category: projectCategorySchema.optional(),
  tags: projectTagsSchema.optional(),
  model: z
    .strictObject({
      planner: z.string().nullable().optional(),
      executor: z.string().nullable().optional(),
    })
    .optional(),
  liveScreen: z
    .strictObject({
      visionOverride: visionOverrideSchema.optional(),
    })
    .optional(),
});

export const createPullRequestRequestSchema = z.strictObject({
  confirm: z.boolean(),
  title: nonEmptyString.max(256).optional(),
  body: z.string().max(20000).optional(),
  draft: z.boolean().optional(),
  base: nonEmptyString.max(256).optional(),
});

export const startRunRequestSchema = z.strictObject({
  agent: nonEmptyString.optional(),
  model: modelStringSchema.optional(),
  budgetTokens: z.number().int().positive().optional(),
});

export const rerunTaskRequestSchema = z.strictObject({
  model: modelStringSchema.optional(),
});

export const rerunTaskResponseSchema = z.strictObject({
  runId: nonEmptyString,
  taskId: nonEmptyString,
  attempt: z.number().int().positive(),
  parentRunId: nonEmptyString,
  status: nonEmptyString,
  eventsUrl: nonEmptyString,
});

export const listRunsQuerySchema = z.strictObject({
  taskId: z.string().min(1).optional(),
  projectId: z.string().min(1).optional(),
});

export const adapterInfoSchema = z.object({
  id: nonEmptyString,
  binary: nonEmptyString,
  available: z.boolean(),
  version: z.string().nullable(),
  installHint: nonEmptyString,
});

export const listAdaptersResponseSchema = z.object({
  adapters: z.array(adapterInfoSchema),
});

export const adapterAckRequestSchema = z.strictObject({
  acknowledged: z.boolean(),
});

export const startPreviewRequestSchema = z.strictObject({
  appId: nonEmptyString.optional(),
  command: z.array(nonEmptyString).optional(),
  confirmCommand: z.boolean().optional(),
  installFirst: z.boolean().optional(),
  envOptIn: z.boolean().optional(),
});

export const previewAppSchema = z.object({
  id: nonEmptyString,
  label: nonEmptyString,
  dir: nonEmptyString,
  framework: nonEmptyString,
  command: z.array(nonEmptyString).min(1),
  defaultPort: z.number().int().min(1).max(65535),
});

export const previewAppsResponseSchema = z.object({
  apps: z.array(previewAppSchema),
});

export const previewStatusSchema = z.enum(["starting", "ready", "stopping", "stopped", "crashed"]);

export const previewDtoSchema = z.strictObject({
  id: z.string().min(1),
  taskId: z.string().min(1),
  appId: z.string().nullable().optional(),
  appLabel: z.string().nullable().optional(),
  appDir: z.string().nullable().optional(),
  port: z.number().int().positive(),
  url: z.string().min(1),
  status: previewStatusSchema,
  framework: z.string().min(1),
  startedAt: z.string().min(1),
  lastActivityAt: z.string().min(1),
});

export const listPreviewsQuerySchema = z.strictObject({
  taskId: z.string().min(1).optional(),
});

export const deployProviderSchema = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9_-]{0,47}$/, "Deploy provider must be a lowercase slug");

export const deploymentStatusSchema = z.enum([
  "queued",
  "building",
  "ready",
  "failed",
  "cancelled",
]);

export const deploymentDtoSchema = z.strictObject({
  id: z.string().min(1),
  projectId: z.string().min(1),
  provider: deployProviderSchema,
  environment: z.string().min(1),
  branch: z.string().min(1),
  commitSha: z.string().min(1),
  url: z.string().min(1).nullable(),
  providerId: z.string().min(1).nullable(),
  status: deploymentStatusSchema,
  logPath: z.string().min(1).nullable(),
  rollbackOf: z.string().min(1).nullable(),
  createdAt: z.string().min(1),
  finishedAt: z.string().min(1).nullable(),
});

export const deployPreflightDtoSchema = z.strictObject({
  provider: deployProviderSchema,
  tokenPresent: z.boolean(),
  tokenMasked: z.string().nullable(),
  cliAvailable: z.boolean(),
  branch: z.string().min(1),
  commitSha: z.string().min(1),
  buildCommand: z.array(z.string().min(1)),
  outputDir: z.string().min(1),
  missingEnvKeys: z.array(z.string().min(1)),
  dirtyTree: z.boolean(),
  warnings: z.array(z.string().min(1)),
});

export const startDeploymentRequestSchema = z.strictObject({
  provider: deployProviderSchema,
  environment: z.enum(["production", "preview", "development"]).optional(),
  branch: z.string().min(1).optional(),
  commitSha: z.string().min(1).optional(),
  buildCommand: z.array(z.string().min(1)).optional(),
  outputDir: z.string().min(1).optional(),
  confirm: z.boolean(),
});

export const envVarDtoSchema = z.strictObject({
  id: z.string().min(1),
  key: z.string().min(1),
  provider: z.string().min(1).nullable(),
  environment: z.string().min(1).nullable(),
  maskedValue: z.string().min(1),
  updatedAt: z.string().min(1),
});

export const setEnvVarRequestSchema = z.strictObject({
  key: nonEmptyString,
  value: z.string(),
  provider: nonEmptyString.optional(),
  environment: z.enum(["production", "preview", "development"]).optional(),
});

export const rollbackDeploymentRequestSchema = z.strictObject({
  confirm: z.boolean(),
});

const graphCountSchema = z.number().int().nonnegative();

export const graphKindSchema = z.enum(["task", "module", "both"]);

export const graphProgressSchema = z.strictObject({
  counts: z.strictObject({
    backlog: graphCountSchema,
    ready: graphCountSchema,
    running: graphCountSchema,
    review: graphCountSchema,
    changes: graphCountSchema,
    done: graphCountSchema,
    blocked: graphCountSchema,
    failed: graphCountSchema,
    cancelled: graphCountSchema,
  }),
  total: graphCountSchema,
  done: graphCountSchema,
  percent: graphCountSchema,
  blocked: graphCountSchema,
  ready: graphCountSchema,
  nextTask: taskDtoSchema.nullable(),
});

export const graphResponseSchema = z.strictObject({
  task: z
    .strictObject({
      mermaid: z.string(),
      progress: graphProgressSchema,
    })
    .optional(),
  module: z
    .strictObject({
      mermaid: z.string(),
      nodeCount: graphCountSchema,
      edgeCount: graphCountSchema,
      truncated: z.boolean(),
    })
    .optional(),
});

export interface StartDeploymentResponse {
  deployment: DeploymentDto;
}

export interface StartPreviewResponse {
  preview: PreviewDto;
}

export type StartPreviewRequest = z.infer<typeof startPreviewRequestSchema>;
export type PreviewStatus = z.infer<typeof previewStatusSchema>;
export type PreviewDto = z.infer<typeof previewDtoSchema>;
export type PreviewApp = z.infer<typeof previewAppSchema>;
export type PreviewAppsResponse = z.infer<typeof previewAppsResponseSchema>;
export type ListPreviewsQuery = z.infer<typeof listPreviewsQuerySchema>;

export const providerProtocolSchema = z.enum(["openai-compatible", "anthropic"]);

export const customProviderInputSchema = z.strictObject({
  id: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9-]*$/, "Use lowercase letters, numbers, or hyphens"),
  label: nonEmptyString.max(80),
  baseUrl: z.string().trim().url(),
  envKey: z
    .string()
    .trim()
    .regex(/^[A-Z][A-Z0-9_]*$/, "Use uppercase letters, numbers, or underscores"),
  keyRequired: z.boolean(),
  defaultModels: z.array(nonEmptyString).min(1).max(20),
  protocol: providerProtocolSchema.optional(),
});

export const builtinProviderOverrideSchema = z.strictObject({
  baseUrl: z.string().trim().url().optional(),
  defaultModels: z.array(nonEmptyString).min(1).max(20).optional(),
});

export const setProviderKeyRequestSchema = z.strictObject({
  key: nonEmptyString,
});

export type CustomProviderInput = z.infer<typeof customProviderInputSchema>;
export type BuiltinProviderOverrideRequest = z.infer<typeof builtinProviderOverrideSchema>;
export type SetProviderKeyRequest = z.infer<typeof setProviderKeyRequestSchema>;

export type DeployProvider = z.infer<typeof deployProviderSchema>;
export type DeploymentStatus = z.infer<typeof deploymentStatusSchema>;
export type DeploymentDto = z.infer<typeof deploymentDtoSchema>;
export type DeployPreflightDto = z.infer<typeof deployPreflightDtoSchema>;
export type StartDeploymentRequest = z.infer<typeof startDeploymentRequestSchema>;
export type RollbackDeploymentRequest = z.infer<typeof rollbackDeploymentRequestSchema>;
export type EnvVarDto = z.infer<typeof envVarDtoSchema>;
export type SetEnvVarRequest = z.infer<typeof setEnvVarRequestSchema>;

export type CreateProjectRequest = z.infer<typeof createProjectRequestSchema>;
export interface ServerNetworkInfo {
  host: string;
  mode: StudioHostMode;
  port: number;
  urls: Array<{ url: string; kind: "local" | "private" }>;
}
export type PlanRequest = z.infer<typeof planRequestSchema>;
export type PlanningMessage = z.infer<typeof planningMessageSchema>;
export type PlanningSessionDto = z.infer<typeof planningSessionSchema>;
export type SendPlanningMessageRequest = z.infer<typeof sendPlanningMessageRequestSchema>;
export type DraftPlanningPromptRequest = z.infer<typeof draftPlanningPromptRequestSchema>;
export type UpdateArtifactRequest = z.infer<typeof updateArtifactRequestSchema>;
export type RegenerateArtifactRequest = z.infer<typeof regenerateArtifactRequestSchema>;
export type CreateTaskRequest = z.infer<typeof createTaskRequestSchema>;
export type UpdateTaskRequest = z.infer<typeof updateTaskRequestSchema>;
export type ExportRequest = z.infer<typeof exportRequestSchema>;
export type UpdateConfigRequest = z.infer<typeof updateConfigRequestSchema>;
export type PatchProjectRequest = z.infer<typeof patchProjectRequestSchema>;
export type StartRunRequest = z.infer<typeof startRunRequestSchema>;
export type RerunTaskRequest = z.infer<typeof rerunTaskRequestSchema>;
export type RerunTaskResponse = z.infer<typeof rerunTaskResponseSchema>;
export type ListRunsQuery = z.infer<typeof listRunsQuerySchema>;
export type AdapterInfoDto = z.infer<typeof adapterInfoSchema>;
export type ListAdaptersResponse = z.infer<typeof listAdaptersResponseSchema>;
export type AdapterAckRequest = z.infer<typeof adapterAckRequestSchema>;
export type GraphKind = z.infer<typeof graphKindSchema>;
export type GraphProgress = z.infer<typeof graphProgressSchema>;
export type GraphResponse = z.infer<typeof graphResponseSchema>;

export interface StartRunResponse {
  runId: string;
  taskId: string;
  status: "queued" | "running";
  eventsUrl: string;
}

export {
  approveTaskRequestSchema,
  rejectTaskRequestSchema,
  requestChangesRequestSchema,
  startTaskRequestSchema,
  workspacePrepareRequestSchema,
} from "./workspace";
