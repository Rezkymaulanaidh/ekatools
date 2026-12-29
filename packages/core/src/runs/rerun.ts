import { EkaError, type RunDto, type TaskDto } from "@ekatools/shared";
import type { Kysely } from "kysely";
import { listRunsByTask } from "../db/repositories/runs";
import { getTaskById } from "../db/repositories/tasks";
import type { Database } from "../db/schema";

export interface TaskRerunPlan {
  task: TaskDto;
  previousRun: RunDto;
  nextAttempt: number;
}

function compareRuns(a: RunDto, b: RunDto): number {
  const byCreated = a.createdAt.localeCompare(b.createdAt);
  if (byCreated !== 0) return byCreated;
  const byAttempt = a.attempt - b.attempt;
  if (byAttempt !== 0) return byAttempt;
  return a.id.localeCompare(b.id);
}

export async function planTaskRerun(db: Kysely<Database>, taskId: string): Promise<TaskRerunPlan> {
  const task = await getTaskById(db, taskId);
  if (!task) {
    throw new EkaError("NOT_FOUND", `Task ${taskId} was not found.`);
  }
  if (task.status !== "failed") {
    throw new EkaError("CONFLICT_TASK_NOT_RERUNNABLE", "Only failed tasks can be rerun.", {
      remediation: "Wait until the task fails, then rerun the failed attempt.",
    });
  }

  const runs = await listRunsByTask(db, taskId);
  const previousRun = runs.reduce<RunDto | null>(
    (latest, run) => (latest === null || compareRuns(run, latest) > 0 ? run : latest),
    null,
  );
  if (!previousRun || (previousRun.status !== "failed" && previousRun.status !== "interrupted")) {
    throw new EkaError(
      "CONFLICT_TASK_NOT_RERUNNABLE",
      "The latest task run has not failed and cannot be rerun.",
      {
        remediation: "Rerun is available after the latest run fails or is interrupted.",
      },
    );
  }

  const nextAttempt = Math.max(...runs.map((run) => run.attempt), 0) + 1;
  return { task, previousRun, nextAttempt };
}
