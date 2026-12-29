import type { ArtifactKind, TaskDto } from "@ekatools/shared";
import type { Kysely } from "kysely";
import { getArtifactByKind, listArtifacts } from "../db/repositories/artifacts";
import { getProjectById } from "../db/repositories/projects";
import { listRunsByTask } from "../db/repositories/runs";
import { getTaskById, listTasks } from "../db/repositories/tasks";
import type { Database } from "../db/schema";
import { readDesignFile } from "../design/design-md";
import { readProjectConfig } from "../projects/config";

export type InspectableArtifactKind = Extract<ArtifactKind, "prd" | "stack" | "tasks">;

export interface ProjectSummary {
  name: string;
  category: string;
  tags: string[];
  rootPath: string;
  hasDesignGuide: boolean;
  artifacts: Array<{ kind: ArtifactKind; currentVersion: number; updatedAt: string }>;
  tasksByStatus: Record<string, number>;
  recentRuns: Array<{
    id: string;
    taskId: string;
    status: string;
    attempt: number;
    createdAt: string;
  }>;
}

export interface ProjectArtifactContent {
  kind: InspectableArtifactKind;
  currentVersion: number;
  updatedAt: string;
  content: string;
}

export interface ProjectTaskRunSummary {
  id: string;
  status: string;
  attempt: number;
  parentRunId: string | null;
  model: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface ProjectTaskDetails {
  task: TaskDto;
  runs: ProjectTaskRunSummary[];
}

export async function collectProjectSummary(
  db: Kysely<Database>,
  projectId: string,
): Promise<ProjectSummary | null> {
  const project = await getProjectById(db, projectId);
  if (!project) return null;

  let category = "other";
  let tags: string[] = [];
  try {
    const config = readProjectConfig(project.rootPath);
    category = config.category;
    tags = config.tags;
  } catch {
    // Summary remains available even when project.json is unreadable.
  }

  let hasDesignGuide = false;
  try {
    hasDesignGuide = readDesignFile(project.rootPath).exists;
  } catch {
    hasDesignGuide = false;
  }

  const [artifacts, tasks] = await Promise.all([
    listArtifacts(db, projectId),
    listTasks(db, projectId),
  ]);

  const tasksByStatus: Record<string, number> = {};
  for (const task of tasks) {
    tasksByStatus[task.status] = (tasksByStatus[task.status] ?? 0) + 1;
  }

  const allRuns = [];
  for (const task of tasks) {
    allRuns.push(...(await listRunsByTask(db, task.id)));
  }
  allRuns.sort((a, b) => {
    const byTime = b.createdAt.localeCompare(a.createdAt);
    return byTime !== 0 ? byTime : b.id.localeCompare(a.id);
  });

  return {
    name: project.name,
    category,
    tags,
    rootPath: project.rootPath,
    hasDesignGuide,
    artifacts: artifacts.map((artifact) => ({
      kind: artifact.kind,
      currentVersion: artifact.currentVersion,
      updatedAt: artifact.updatedAt,
    })),
    tasksByStatus,
    recentRuns: allRuns.slice(0, 5).map((run) => ({
      id: run.id,
      taskId: run.taskId,
      status: run.status,
      attempt: run.attempt,
      createdAt: run.createdAt,
    })),
  };
}

export async function readProjectArtifact(
  db: Kysely<Database>,
  projectId: string,
  kind: InspectableArtifactKind,
): Promise<ProjectArtifactContent | null> {
  const artifact = await getArtifactByKind(db, projectId, kind);
  if (!artifact) return null;
  return {
    kind,
    currentVersion: artifact.currentVersion,
    updatedAt: artifact.updatedAt,
    content: JSON.stringify(artifact.content, null, 2),
  };
}

export async function getProjectTaskDetails(
  db: Kysely<Database>,
  projectId: string,
  taskId: string,
): Promise<ProjectTaskDetails | null> {
  const task = await getTaskById(db, taskId);
  if (!task || task.projectId !== projectId) return null;
  const runs = await listRunsByTask(db, task.id);
  return {
    task,
    runs: runs.map((run) => ({
      id: run.id,
      status: run.status,
      attempt: run.attempt,
      parentRunId: run.parentRunId,
      model: run.model,
      createdAt: run.createdAt,
      finishedAt: run.finishedAt,
    })),
  };
}
