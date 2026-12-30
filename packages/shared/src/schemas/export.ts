import { z } from "zod";
import { prdContentSchema, stackSchema, tasksArtifactSchema } from "./artifacts";
import { requirementIdSchema, taskIdSchema, taskStatusSchema } from "./common";

const nonEmptyString = z.string().trim().min(1);

export const planExportBundleSchema = z.strictObject({
  schemaVersion: z.literal(1),
  project: z.strictObject({
    id: z.string().min(1),
    name: nonEmptyString,
    baseBranch: nonEmptyString,
    outputLanguage: z.enum(["en", "id"]),
  }),
  artifacts: z.strictObject({
    prd: prdContentSchema,
    stack: stackSchema,
    tasks: tasksArtifactSchema,
  }),
  tasksGraph: z.strictObject({
    order: z.array(taskIdSchema),
    nodes: z.array(
      z.strictObject({
        id: taskIdSchema,
        title: nonEmptyString,
        dependsOn: z.array(taskIdSchema),
        requirementIds: z.array(requirementIdSchema),
        status: taskStatusSchema,
        stale: z.boolean(),
      }),
    ),
  }),
  exportedAt: z.iso.datetime(),
});

export type PlanExportBundle = z.infer<typeof planExportBundleSchema>;
