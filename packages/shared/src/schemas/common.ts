import { z } from "zod";

export const PRIORITY_MIN = 1;
export const PRIORITY_MAX = 3;

export const idPatterns = {
  requirement: /^R-\d{2,}$/,
  job: /^J-\d{2,}$/,
  task: /^T-\d{2,}$/,
} as const;

export const requirementIdSchema = z
  .string()
  .regex(idPatterns.requirement, "Requirement id must match R-<number>");

export const jobIdSchema = z.string().regex(idPatterns.job, "Job id must match J-<number>");

export const taskIdSchema = z.string().regex(idPatterns.task, "Task id must match T-<number>");

export const prioritySchema = z.union([z.literal(1), z.literal(2), z.literal(3)]);

export type Priority = z.infer<typeof prioritySchema>;

export const taskStatusSchema = z.enum([
  "backlog",
  "ready",
  "running",
  "review",
  "changes",
  "done",
  "blocked",
  "failed",
  "cancelled",
]);

export const modelStringSchema = z
  .string()
  .min(1)
  .regex(/^\S+\/\S+$/, "Model must be a provider/model string without whitespace");
