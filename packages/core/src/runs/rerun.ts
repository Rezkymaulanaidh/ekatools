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

export async function planTaskRerun(
  db: Kysely<Database>,
  taskId: string,
  modelOverride?: string,
): Promise<TaskRerunPlan> {
  if (modelOverride !== undefined && !/^\S+\/\S+$/.test(modelOverride)) {
    throw new EkaError("VALIDATION_ERROR", `Invalid model override: ${modelOverride}`, {
      remediation: "Use a provider/model string without whitespace.",
    });
  }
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

export interface ModelRunComparisonEntry {
  model: string;
  runs: number;
  succeeded: number;
  failed: number;
  interrupted: number;
  successRate: number;
  totalCostUsd: number;
  averageCostUsd: number;
  totalSteps: number;
  fastestDurationMs: number | null;
  averageDurationMs: number | null;
}

export interface TaskModelRunComparison {
  taskId: string;
  runs: Array<{
    id: string;
    model: string;
    status: RunDto["status"];
    attempt: number;
    parentRunId: string | null;
    costUsd: number;
    steps: number;
    durationMs: number | null;
  }>;
  models: ModelRunComparisonEntry[];
  winners: {
    fastestModel: string | null;
    cheapestModel: string | null;
    mostReliableModel: string | null;
  };
}

function durationBetween(start: string | null, end: string | null): number | null {
  if (!start || !end) return null;
  const startMs = Date.parse(start);
  const endMs = Date.parse(end);
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs < startMs) return null;
  return endMs - startMs;
}

export async function compareTaskModelRuns(
  db: Kysely<Database>,
  taskId: string,
): Promise<TaskModelRunComparison> {
  const task = await getTaskById(db, taskId);
  if (!task) throw new EkaError("NOT_FOUND", `Task ${taskId} was not found.`);
  const runRows = (await listRunsByTask(db, taskId)).sort(compareRuns);
  const runs = runRows.map((run) => ({
    id: run.id,
    model: run.model ?? "default",
    status: run.status,
    attempt: run.attempt,
    parentRunId: run.parentRunId,
    costUsd: run.costUsd,
    steps: run.steps,
    durationMs: durationBetween(run.startedAt ?? run.createdAt, run.finishedAt),
  }));
  const groups = new Map<string, typeof runs>();
  for (const run of runs) {
    const list = groups.get(run.model) ?? [];
    list.push(run);
    groups.set(run.model, list);
  }
  const models: ModelRunComparisonEntry[] = [...groups.entries()]
    .map(([model, entries]) => {
      const succeeded = entries.filter((entry) => entry.status === "succeeded").length;
      const failed = entries.filter((entry) => entry.status === "failed").length;
      const interrupted = entries.filter((entry) => entry.status === "interrupted").length;
      const durations = entries
        .map((entry) => entry.durationMs)
        .filter((duration): duration is number => duration !== null);
      const totalCostUsd = entries.reduce((sum, entry) => sum + entry.costUsd, 0);
      return {
        model,
        runs: entries.length,
        succeeded,
        failed,
        interrupted,
        successRate: entries.length > 0 ? succeeded / entries.length : 0,
        totalCostUsd,
        averageCostUsd: entries.length > 0 ? totalCostUsd / entries.length : 0,
        totalSteps: entries.reduce((sum, entry) => sum + entry.steps, 0),
        fastestDurationMs: durations.length > 0 ? Math.min(...durations) : null,
        averageDurationMs:
          durations.length > 0
            ? durations.reduce((sum, duration) => sum + duration, 0) / durations.length
            : null,
      };
    })
    .sort((a, b) => a.model.localeCompare(b.model));
  const withDuration = models.filter((entry) => entry.fastestDurationMs !== null);
  const fastestModel =
    withDuration.sort(
      (a, b) =>
        (a.fastestDurationMs ?? Number.MAX_SAFE_INTEGER) -
        (b.fastestDurationMs ?? Number.MAX_SAFE_INTEGER),
    )[0]?.model ?? null;
  const cheapestModel =
    [...models].sort((a, b) => a.totalCostUsd - b.totalCostUsd)[0]?.model ?? null;
  const mostReliableModel =
    [...models].sort(
      (a, b) => b.successRate - a.successRate || a.averageCostUsd - b.averageCostUsd,
    )[0]?.model ?? null;
  return {
    taskId,
    runs,
    models,
    winners: { fastestModel, cheapestModel, mostReliableModel },
  };
}
