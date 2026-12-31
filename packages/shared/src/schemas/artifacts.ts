import { z } from "zod";
import { jobIdSchema, prioritySchema, requirementIdSchema, taskIdSchema } from "./common";

const nonEmptyString = z.string().trim().min(1);

function addDuplicateIssues(ids: string[], ctx: z.RefinementCtx, field: string): void {
  const seen = new Set<string>();
  for (const [index, id] of ids.entries()) {
    if (seen.has(id)) {
      ctx.addIssue({ code: "custom", message: `Duplicate id: ${id}`, path: [field, index] });
    }
    seen.add(id);
  }
}

export const prdSchema = z
  .strictObject({
    version: z.number().int().min(1),
    problem: nonEmptyString,
    users: z
      .array(
        z.strictObject({
          persona: nonEmptyString,
          needs: z.array(nonEmptyString).min(1),
        }),
      )
      .min(1),
    jobs: z
      .array(
        z.strictObject({
          id: jobIdSchema,
          statement: nonEmptyString,
        }),
      )
      .min(1),
    requirements: z
      .array(
        z.strictObject({
          id: requirementIdSchema,
          statement: nonEmptyString,
          acceptance: z.array(nonEmptyString).min(1),
          priority: prioritySchema,
        }),
      )
      .min(1),
    non_goals: z.array(z.string()),
    open_questions: z.array(z.string()),
  })
  .superRefine((prd, ctx) => {
    addDuplicateIssues(
      prd.jobs.map((job) => job.id),
      ctx,
      "jobs",
    );
    addDuplicateIssues(
      prd.requirements.map((requirement) => requirement.id),
      ctx,
      "requirements",
    );
  });

export const MAX_PRD_MARKDOWN_CHARS = 5_000_000;

export const prdDocumentSchema = z
  .string()
  .max(MAX_PRD_MARKDOWN_CHARS, `PRD Markdown must be at most ${MAX_PRD_MARKDOWN_CHARS} characters`)
  .refine((value) => value.trim().length > 0, "PRD Markdown must not be empty");

export const prdContentSchema = z.union([prdSchema, prdDocumentSchema]);

export const stackSchema = z.strictObject({
  version: z.number().int().min(1),
  primary: z.strictObject({
    runtime: nonEmptyString,
    framework: nonEmptyString,
    ui: nonEmptyString,
    db: nonEmptyString,
    deploy: nonEmptyString,
  }),
  rationale: z
    .array(
      z.strictObject({
        choice: nonEmptyString,
        why: nonEmptyString,
      }),
    )
    .min(1),
  alternatives: z
    .array(
      z.strictObject({
        choice: nonEmptyString,
        why_not: nonEmptyString,
      }),
    )
    .min(1),
  risks: z.array(z.string()),
  install: z.array(z.string()),
});

export const taskSchema = z
  .strictObject({
    id: taskIdSchema,
    title: nonEmptyString,
    description: nonEmptyString,
    dependsOn: z.array(taskIdSchema),
    requirementIds: z.array(requirementIdSchema),
    acceptance: z.array(nonEmptyString).min(1),
    filesHint: z.array(z.string()),
    priority: prioritySchema,
    estimateRuns: z.number().int().min(1),
    risk: z.enum(["low", "medium", "high"]).nullable().optional(),
    complexity: z.enum(["low", "medium", "high"]).nullable().optional(),
  })
  .superRefine((task, ctx) => {
    if (task.dependsOn.includes(task.id)) {
      ctx.addIssue({
        code: "custom",
        message: "Task cannot depend on itself",
        path: ["dependsOn"],
      });
    }
  });

export const tasksArtifactSchema = z
  .strictObject({
    version: z.number().int().min(1),
    tasks: z.array(taskSchema).min(1),
  })
  .superRefine((artifact, ctx) => {
    addDuplicateIssues(
      artifact.tasks.map((task) => task.id),
      ctx,
      "tasks",
    );
  });

export const artifactKindSchema = z.enum(["prd", "stack", "tasks", "notes"]);

export const artifactContentSchemas = {
  prd: prdContentSchema,
  stack: stackSchema,
  tasks: tasksArtifactSchema,
} as const;

export type ArtifactKind = z.infer<typeof artifactKindSchema>;
export type PrdArtifact = z.infer<typeof prdSchema>;
export type PrdContent = z.infer<typeof prdContentSchema>;
export type StackArtifact = z.infer<typeof stackSchema>;
export type TaskArtifact = z.infer<typeof taskSchema>;
export type TasksArtifact = z.infer<typeof tasksArtifactSchema>;

export type ArtifactValidationResult =
  { success: true; data: unknown } | { success: false; issues: string[] };

export function validateArtifactContent(
  kind: "prd" | "stack" | "tasks",
  content: unknown,
): ArtifactValidationResult {
  const result = artifactContentSchemas[kind].safeParse(content);
  if (result.success) {
    return { success: true, data: result.data };
  }
  return {
    success: false,
    issues: result.error.issues.map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
      return `${path}: ${issue.message}`;
    }),
  };
}
