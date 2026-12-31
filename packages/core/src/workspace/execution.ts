import {
  EkaError,
  type MergeQueueItemDto,
  type MergeStrategy,
  type ProjectConfig,
  type TaskDto,
  type TaskLockDto,
} from "@ekatools/shared";
import type { Kysely } from "kysely";
import { recordAuditEvent } from "../db/repositories/audit";
import {
  acquireTaskLock,
  getTaskLock,
  listTaskLocks,
  releaseExpiredLocks,
  releaseTaskLock,
} from "../db/repositories/locks";
import {
  enqueueMerge,
  listMergeQueue,
  nextQueuedMerge,
  updateMergeQueueItem,
} from "../db/repositories/merge-queue";
import type { ProjectRow } from "../db/repositories/projects";
import { getTaskById, listTasks } from "../db/repositories/tasks";
import type { Database } from "../db/schema";
import { approveTaskChanges } from "./approval";
import { runGit } from "./git";

const WIP_STATUSES = new Set(["running", "changes"]);
const MERGE_STRATEGIES: readonly MergeStrategy[] = ["squash", "merge", "rebase", "patch-only"];

export async function acquireExecutionLock(input: {
  db: Kysely<Database>;
  project: ProjectRow;
  task: TaskDto;
  owner: string;
  runId?: string | null;
  config: ProjectConfig;
  now?: Date;
}): Promise<TaskLockDto> {
  await releaseExpiredLocks(input.db, input.now);
  const lock = await acquireTaskLock(input.db, {
    taskId: input.task.id,
    owner: input.owner,
    ...(input.runId !== undefined ? { runId: input.runId } : {}),
    ttlMinutes: input.config.execution.lockTtlMinutes,
    ...(input.now !== undefined ? { now: input.now } : {}),
  });
  await recordAuditEvent(input.db, {
    projectId: input.project.id,
    taskId: input.task.id,
    type: "task.lock_acquired",
    payload: {
      taskId: input.task.id,
      owner: lock.owner,
      runId: lock.runId,
      expiresAt: lock.expiresAt,
    },
  });
  return lock;
}

export async function releaseExecutionLock(
  db: Kysely<Database>,
  taskId: string,
  owner?: string,
): Promise<boolean> {
  return releaseTaskLock(db, taskId, owner);
}

export async function assertWipCapacity(input: {
  db: Kysely<Database>;
  project: ProjectRow;
  taskId: string;
  config: ProjectConfig;
}): Promise<void> {
  const tasks = await listTasks(input.db, input.project.id);
  const active = tasks.filter((task) => task.id !== input.taskId && WIP_STATUSES.has(task.status));
  if (active.length >= input.config.execution.maxWipTasks) {
    throw new EkaError(
      "CONFLICT_WIP_LIMIT",
      `Project ${input.project.id} already has ${active.length} tasks in progress (limit ${input.config.execution.maxWipTasks})`,
      {
        details: {
          projectId: input.project.id,
          maxWipTasks: input.config.execution.maxWipTasks,
          activeTaskIds: active.map((task) => task.id),
        },
        remediation:
          "Finish or reject an in-progress task, or raise execution.maxWipTasks in .ekatools/project.json.",
      },
    );
  }
}

function branchChangedFiles(rootPath: string, branch: string, baseSha: string): string[] {
  const result = runGit(["diff", "--name-only", `${baseSha}...${branch}`], {
    cwd: rootPath,
    allowFailure: true,
  });
  if (!result.ok) return [];
  return result.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export async function detectTaskConflictWarnings(input: {
  db: Kysely<Database>;
  project: ProjectRow;
  task: TaskDto;
  config?: ProjectConfig;
}): Promise<string[]> {
  const tasks = await listTasks(input.db, input.project.id);
  const active = tasks.filter(
    (task) =>
      task.id !== input.task.id &&
      (task.status === "running" || task.status === "review" || task.status === "changes"),
  );
  if (active.length === 0) return [];
  const currentFiles = new Set(input.task.filesHint);
  if (input.task.branch && input.task.baseSha) {
    for (const file of branchChangedFiles(
      input.project.rootPath,
      input.task.branch,
      input.task.baseSha,
    )) {
      currentFiles.add(file);
    }
  }
  const warnings: string[] = [];
  for (const other of active) {
    const otherFiles = new Set(other.filesHint);
    if (other.branch && other.baseSha) {
      for (const file of branchChangedFiles(input.project.rootPath, other.branch, other.baseSha)) {
        otherFiles.add(file);
      }
    }
    const overlaps = [...currentFiles].filter((file) => otherFiles.has(file));
    if (overlaps.length > 0) {
      warnings.push(
        `Potential conflict with active task ${other.id}: overlapping files ${overlaps.slice(0, 8).join(", ")}`,
      );
    }
  }
  if (input.config?.execution.lockTtlMinutes !== undefined) {
    const lock = await getTaskLock(input.db, input.task.id);
    if (lock && Date.parse(lock.expiresAt) <= Date.now()) {
      warnings.push(`Task lock held by ${lock.owner} has expired and will be reclaimed.`);
    }
  }
  return warnings;
}

export async function getExecutionLocks(db: Kysely<Database>): Promise<TaskLockDto[]> {
  return listTaskLocks(db);
}

export async function enqueueApprovedTask(input: {
  db: Kysely<Database>;
  project: ProjectRow;
  taskId: string;
  strategy?: string;
}): Promise<MergeQueueItemDto> {
  const task = await getTaskById(input.db, input.taskId);
  if (!task || task.projectId !== input.project.id) {
    throw new EkaError(
      "NOT_FOUND",
      `Task ${input.taskId} not found in project ${input.project.id}`,
      {
        remediation: "List tasks and use an existing task id.",
      },
    );
  }
  if (task.status !== "review" && task.status !== "changes") {
    throw new EkaError(
      "CONFLICT_TASK_NOT_REVIEWABLE",
      `Task ${task.id} cannot be queued for merge while its status is ${task.status}`,
      {
        details: { taskId: task.id, status: task.status },
        remediation: "Only tasks awaiting review can be queued for merge.",
      },
    );
  }
  const strategy = input.strategy ?? "squash";
  if (!MERGE_STRATEGIES.includes(strategy as MergeStrategy)) {
    throw new EkaError("VALIDATION_ERROR", `Unknown merge strategy "${strategy}"`, {
      remediation: `Use one of: ${MERGE_STRATEGIES.join(", ")}.`,
    });
  }
  const item = await enqueueMerge(input.db, {
    projectId: input.project.id,
    taskId: task.id,
    strategy,
  });
  await recordAuditEvent(input.db, {
    projectId: input.project.id,
    taskId: task.id,
    type: "merge_queue.enqueued",
    payload: { taskId: task.id, queueId: item.id, position: item.position, strategy },
  });
  return item;
}

export async function getMergeQueue(
  db: Kysely<Database>,
  projectId: string,
): Promise<MergeQueueItemDto[]> {
  return listMergeQueue(db, projectId);
}

export interface MergeQueueProcessResult {
  processed: Array<{
    id: string;
    taskId: string;
    status: "merged" | "failed";
    mergeSha?: string | null;
    error?: string;
  }>;
}

export async function processMergeQueue(input: {
  db: Kysely<Database>;
  project: ProjectRow;
  maxItems?: number;
}): Promise<MergeQueueProcessResult> {
  const processed: MergeQueueProcessResult["processed"] = [];
  const limit = input.maxItems ?? Number.POSITIVE_INFINITY;
  while (processed.length < limit) {
    const next = await nextQueuedMerge(input.db, input.project.id);
    if (!next) break;
    const startedAt = new Date().toISOString();
    await updateMergeQueueItem(input.db, next.id, { status: "running", startedAt });
    try {
      const approval = await approveTaskChanges({
        db: input.db,
        project: input.project,
        taskId: next.taskId,
        request: { mergeStrategy: next.strategy as MergeStrategy },
      });
      await updateMergeQueueItem(input.db, next.id, {
        status: "merged",
        finishedAt: new Date().toISOString(),
        error: null,
      });
      processed.push({
        id: next.id,
        taskId: next.taskId,
        status: "merged",
        mergeSha: approval.mergeSha,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await updateMergeQueueItem(input.db, next.id, {
        status: "failed",
        finishedAt: new Date().toISOString(),
        error: message,
      });
      await recordAuditEvent(input.db, {
        projectId: input.project.id,
        taskId: next.taskId,
        type: "merge_queue.failed",
        payload: { taskId: next.taskId, queueId: next.id, error: message },
      });
      processed.push({ id: next.id, taskId: next.taskId, status: "failed", error: message });
    }
  }
  return { processed };
}
