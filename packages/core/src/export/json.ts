import {
  type ArtifactDto,
  type PlanExportBundle,
  planExportBundleSchema,
  prdContentSchema,
  stackSchema,
  type TaskDto,
  tasksArtifactSchema,
} from "@ekatools/shared";
import type { ProjectRow } from "../db/repositories/projects";
import { topologicalOrder } from "../planning/graph";

export interface BuildPlanExportBundleInput {
  project: ProjectRow;
  prd: ArtifactDto;
  stack: ArtifactDto;
  tasks: ArtifactDto;
  taskRows: TaskDto[];
  exportedAt: string;
}

export function buildPlanExportBundle(input: BuildPlanExportBundleInput): PlanExportBundle {
  const prd = prdContentSchema.parse(input.prd.content);
  const stack = stackSchema.parse(input.stack.content);
  const tasks = tasksArtifactSchema.parse(input.tasks.content);

  const nodes = input.taskRows.map((task) => ({
    id: task.id,
    title: task.title,
    dependsOn: [...task.dependsOn],
    requirementIds: [...task.requirementIds],
    status: task.status,
    stale: task.stale,
  }));
  const order = topologicalOrder(input.taskRows);

  return planExportBundleSchema.parse({
    schemaVersion: 1,
    project: {
      id: input.project.id,
      name: input.project.name,
      baseBranch: input.project.baseBranch,
      outputLanguage: input.project.outputLanguage,
    },
    artifacts: { prd, stack, tasks },
    tasksGraph: { order, nodes },
    exportedAt: input.exportedAt,
  });
}
