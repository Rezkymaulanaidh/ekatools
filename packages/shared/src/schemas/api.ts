import { z } from "zod";
import {
  modelStringSchema,
  prioritySchema,
  requirementIdSchema,
  taskIdSchema,
  taskStatusSchema,
} from "./common";

const nonEmptyString = z.string().trim().min(1);

export const createProjectRequestSchema = z.strictObject({
  path: z.string().min(1).optional(),
  name: nonEmptyString,
  idea: z.string().optional(),
  outputLanguage: z.enum(["en", "id", "auto"]).optional(),
});

export const planRequestSchema = z.strictObject({
  model: modelStringSchema.optional(),
  regenerate: z.boolean().optional(),
  idea: z.string().optional(),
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
});

export const updateConfigRequestSchema = z.strictObject({
  name: nonEmptyString.optional(),
  baseBranch: nonEmptyString.optional(),
  outputLanguage: z.enum(["en", "id", "auto"]).optional(),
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
      provider: z.enum(["vercel", "netlify", "cloudflare"]).nullable().optional(),
      buildCommand: z.string().nullable().optional(),
      outputDir: z.string().nullable().optional(),
    })
    .optional(),
  contextPolicy: z.enum(["minimal", "standard", "full"]).optional(),
});

export const patchProjectRequestSchema = z.strictObject({
  name: nonEmptyString.optional(),
  baseBranch: nonEmptyString.optional(),
  outputLanguage: z.enum(["en", "id", "auto"]).optional(),
  model: z
    .strictObject({
      planner: z.string().nullable().optional(),
      executor: z.string().nullable().optional(),
    })
    .optional(),
});

export const startRunRequestSchema = z.strictObject({
  agent: nonEmptyString.optional(),
  model: modelStringSchema.optional(),
  budgetTokens: z.number().int().positive().optional(),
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
  command: z.array(nonEmptyString).optional(),
  installFirst: z.boolean().optional(),
});

export const previewStatusSchema = z.enum(["starting", "ready", "stopping", "stopped", "crashed"]);

export const previewDtoSchema = z.strictObject({
  id: z.string().min(1),
  taskId: z.string().min(1),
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

export interface StartPreviewResponse {
  preview: PreviewDto;
}

export type StartPreviewRequest = z.infer<typeof startPreviewRequestSchema>;
export type PreviewStatus = z.infer<typeof previewStatusSchema>;
export type PreviewDto = z.infer<typeof previewDtoSchema>;
export type ListPreviewsQuery = z.infer<typeof listPreviewsQuerySchema>;

export type CreateProjectRequest = z.infer<typeof createProjectRequestSchema>;
export type PlanRequest = z.infer<typeof planRequestSchema>;
export type UpdateArtifactRequest = z.infer<typeof updateArtifactRequestSchema>;
export type RegenerateArtifactRequest = z.infer<typeof regenerateArtifactRequestSchema>;
export type CreateTaskRequest = z.infer<typeof createTaskRequestSchema>;
export type UpdateTaskRequest = z.infer<typeof updateTaskRequestSchema>;
export type ExportRequest = z.infer<typeof exportRequestSchema>;
export type UpdateConfigRequest = z.infer<typeof updateConfigRequestSchema>;
export type PatchProjectRequest = z.infer<typeof patchProjectRequestSchema>;
export type StartRunRequest = z.infer<typeof startRunRequestSchema>;
export type ListRunsQuery = z.infer<typeof listRunsQuerySchema>;
export type AdapterInfoDto = z.infer<typeof adapterInfoSchema>;
export type ListAdaptersResponse = z.infer<typeof listAdaptersResponseSchema>;
export type AdapterAckRequest = z.infer<typeof adapterAckRequestSchema>;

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
