import { z } from "zod";
import { taskStatusSchema } from "./common";

const nonEmptyString = z.string().trim().min(1);
const countSchema = z.number().int().nonnegative();

export function isSafeRelativePath(path: string): boolean {
  if (path.length === 0 || path.includes("\0") || path.includes("\\")) return false;
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) return false;
  const segments = path.split("/");
  return segments.every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

const safeRelativePathSchema = z.string().superRefine((value, ctx) => {
  if (!isSafeRelativePath(value)) {
    ctx.addIssue({
      code: "custom",
      message:
        "Path must be a safe relative path without '..', absolute prefixes, backslashes or NUL bytes",
    });
  }
});

export const hunkIdSchema = z
  .string()
  .regex(/^h_[0-9a-f]{12}$/, "Hunk id must be h_ followed by 12 lowercase hex characters");

export const approvalDecisionSchema = z.strictObject({
  path: safeRelativePathSchema,
  hunks: z.union([z.literal("all"), z.array(hunkIdSchema)]),
});

const decisionsSchema = z.array(approvalDecisionSchema).superRefine((decisions, ctx) => {
  const seen = new Set<string>();
  decisions.forEach((decision, index) => {
    if (seen.has(decision.path)) {
      ctx.addIssue({
        code: "custom",
        path: [index, "path"],
        message: `Duplicate approval decision for path: ${decision.path}`,
      });
    }
    seen.add(decision.path);
  });
});

export const mergeStrategySchema = z.enum(["squash", "merge", "rebase", "patch-only"]);

export const pullRequestOptionsSchema = z.strictObject({
  title: nonEmptyString.max(256).optional(),
  body: z.string().max(20000).optional(),
  draft: z.boolean().optional(),
  base: nonEmptyString.max(256).optional(),
});

export const approveTaskRequestSchema = z.strictObject({
  decisions: decisionsSchema.optional(),
  mergeStrategy: mergeStrategySchema.optional(),
  deleteWorktree: z.boolean().optional(),
  deleteBranch: z.boolean().optional(),
  message: nonEmptyString.optional(),
  createPullRequest: z.boolean().optional(),
  pullRequest: pullRequestOptionsSchema.optional(),
});

export const rejectTaskRequestSchema = z.strictObject({
  note: z.string().max(4000).optional(),
  deleteBranch: z.boolean().optional(),
});

export const requestChangesRequestSchema = z.strictObject({
  notes: z.array(nonEmptyString).min(1),
});

export const startTaskRequestSchema = z.strictObject({
  base: nonEmptyString.optional(),
});

export const createReviewCommentRequestSchema = z.strictObject({
  filePath: safeRelativePathSchema,
  hunkId: hunkIdSchema.nullable().optional(),
  line: z.number().int().nonnegative().nullable().optional(),
  body: nonEmptyString.max(4000),
  author: nonEmptyString.max(120).optional(),
});

export const updateReviewCommentRequestSchema = z
  .strictObject({
    body: nonEmptyString.max(4000).optional(),
    resolved: z.boolean().optional(),
  })
  .refine((value) => value.body !== undefined || value.resolved !== undefined, {
    message: "At least one of body or resolved is required",
  });

export const workspacePrepareRequestSchema = z.strictObject({
  base: nonEmptyString.optional(),
});

export const diffHunkSchema = z.strictObject({
  id: hunkIdSchema,
  header: z.string().min(1),
  oldStart: countSchema,
  oldLines: countSchema,
  newStart: countSchema,
  newLines: countSchema,
  lines: z.array(z.string()),
});

export const diffFileSchema = z.strictObject({
  path: z.string().min(1),
  oldPath: z.string().min(1).nullable(),
  change: z.enum(["added", "modified", "deleted", "renamed"]),
  binary: z.boolean(),
  sizeBytes: countSchema.nullable(),
  additions: countSchema,
  deletions: countSchema,
  hunks: z.array(diffHunkSchema),
});

export const taskDiffSchema = z.strictObject({
  taskId: z.string().min(1),
  branch: z.string().min(1),
  baseSha: z.string().min(1),
  targetBranch: z.string().min(1),
  targetSha: z.string().min(1),
  targetMoved: z.boolean(),
  files: z.array(diffFileSchema),
  additions: countSchema,
  deletions: countSchema,
});

export const taskDtoSchema = z.strictObject({
  id: z.string().min(1),
  projectId: z.string().min(1),
  title: z.string(),
  description: z.string(),
  acceptance: z.array(z.string()),
  status: taskStatusSchema,
  priority: countSchema,
  estimateRuns: z.number().int().min(1),
  requirementIds: z.array(z.string()),
  filesHint: z.array(z.string()),
  dependsOn: z.array(z.string()),
  branch: z.string().nullable(),
  worktreePath: z.string().nullable(),
  baseSha: z.string().nullable(),
  stale: z.boolean(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

export const taskBoardItemSchema = taskDtoSchema.extend({
  boardStatus: taskStatusSchema,
  blockedBy: z.array(
    z.strictObject({
      id: z.string().min(1),
      title: z.string(),
      status: taskStatusSchema,
    }),
  ),
});

const boardCountsSchema = z.strictObject({
  backlog: countSchema,
  ready: countSchema,
  running: countSchema,
  review: countSchema,
  changes: countSchema,
  done: countSchema,
  blocked: countSchema,
  failed: countSchema,
  cancelled: countSchema,
});

export const taskBoardSchema = z.strictObject({
  projectId: z.string().min(1),
  counts: boardCountsSchema,
  progress: z.strictObject({
    done: countSchema,
    total: countSchema,
    percent: countSchema,
  }),
  tasks: z.array(taskBoardItemSchema),
});

export const auditEventSchema = z.strictObject({
  id: z.string().min(1),
  projectId: z.string().min(1),
  taskId: z.string().min(1).nullable(),
  type: z.string().min(1),
  payload: z.unknown(),
  createdAt: z.string().min(1),
});
