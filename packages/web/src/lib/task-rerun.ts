import type { RunDto, RunStatus, TaskStatus } from "@ekatools/shared";
import { ApiError } from "./api";

export type BoardColumnKey = "blocked" | "ready" | "active" | "failed" | "done" | "other";

export interface BoardColumnDefinition {
  key: BoardColumnKey;
  title: string;
  statuses: readonly TaskStatus[];
}

export const BOARD_COLUMNS: readonly BoardColumnDefinition[] = [
  { key: "blocked", title: "Blocked", statuses: ["blocked"] },
  { key: "ready", title: "Ready", statuses: ["ready"] },
  {
    key: "active",
    title: "In progress",
    statuses: ["running", "review", "changes"],
  },
  { key: "failed", title: "Failed", statuses: ["failed"] },
  { key: "done", title: "Done", statuses: ["done"] },
  { key: "other", title: "Other", statuses: ["backlog", "cancelled"] },
];

export function groupBoardTasks<T extends { boardStatus: TaskStatus }>(
  tasks: readonly T[],
): Array<{ column: BoardColumnDefinition; tasks: T[] }> {
  return BOARD_COLUMNS.map((column) => ({
    column,
    tasks: tasks.filter((task) => column.statuses.includes(task.boardStatus)),
  }));
}

export function canRerunRunStatus(status: RunStatus | string): boolean {
  return status === "failed" || status === "interrupted";
}

export function canRerunTask(task: { status: string; latestRunStatus?: string | null }): boolean {
  if (task.status !== "failed") return false;
  if (task.latestRunStatus === undefined) return true;
  return task.latestRunStatus !== null && canRerunRunStatus(task.latestRunStatus);
}

export function rerunRunPath(projectId: string, taskId: string, runId: string): string {
  return `/p/${projectId}/tasks/${taskId}/run/${runId}`;
}

export function rerunAttemptLabel(run: Pick<RunDto, "attempt" | "parentRunId">): string {
  if (run.attempt > 1 && run.parentRunId) {
    return `Attempt ${run.attempt} · retry of ${run.parentRunId}`;
  }
  return `Attempt ${run.attempt}`;
}

export function rerunErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    return error.remediation ? `${error.message} ${error.remediation}` : error.message;
  }
  if (error instanceof Error) return error.message;
  return "Could not rerun task.";
}
