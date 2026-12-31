import { join } from "node:path";
import { errorHttpStatus, type TaskStatus } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../src/db/client";
import { runMigrations } from "../src/db/migrations";
import { createRun, updateRunStatus } from "../src/db/repositories/runs";
import { updateTask } from "../src/db/repositories/tasks";
import { compareTaskModelRuns, planTaskRerun } from "../src/runs/rerun";
import { makeTempDir, removeDir } from "./helpers";

const tempDirs: string[] = [];
const handles: DbHandle[] = [];

function freshHandle(): DbHandle {
  const dir = makeTempDir();
  tempDirs.push(dir);
  const handle = createDb(join(dir, "state.db"));
  handles.push(handle);
  runMigrations(handle.raw);
  return handle;
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of tempDirs.splice(0)) removeDir(dir);
});

function seedTask(handle: DbHandle, taskId: string, status: TaskStatus = "failed"): void {
  handle.raw.exec(`
    INSERT OR IGNORE INTO projects (id, name, root_path, base_branch, output_language, agent_default, created_at, updated_at)
    VALUES ('prj_1', 'Demo', '/tmp/demo', 'main', 'en', 'builtin', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z');
    INSERT INTO tasks (id, project_id, title, description, acceptance, status, created_at, updated_at)
    VALUES ('${taskId}', 'prj_1', 'Task one', 'Do it', '["works"]', '${status}', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z');
  `);
}

describe("task rerun planner", () => {
  it("stores explicit attempt and parent run when creating a run", async () => {
    const handle = freshHandle();
    seedTask(handle, "T-01");
    const parent = await createRun(handle.db, { taskId: "T-01", agent: "builtin", attempt: 2 });
    const child = await createRun(handle.db, {
      taskId: "T-01",
      agent: "builtin",
      parentRunId: parent.id,
      attempt: 3,
    });

    expect(parent.attempt).toBe(2);
    expect(child.attempt).toBe(3);
    expect(child.parentRunId).toBe(parent.id);
  });

  it("plans a rerun for a failed task with the latest failed or interrupted run", async () => {
    const handle = freshHandle();
    seedTask(handle, "T-01");
    const first = await createRun(handle.db, {
      taskId: "T-01",
      agent: "builtin",
      attempt: 2,
      now: "2026-12-22T00:00:00.000Z",
    });
    const latest = await createRun(handle.db, {
      taskId: "T-01",
      agent: "builtin",
      attempt: 5,
      now: "2026-12-22T00:01:00.000Z",
    });
    await updateRunStatus(handle.db, latest.id, { status: "failed" });

    const plan = await planTaskRerun(handle.db, "T-01");
    expect(plan.task.id).toBe("T-01");
    expect(plan.previousRun.id).toBe(latest.id);
    expect(plan.previousRun.id).not.toBe(first.id);
    expect(plan.nextAttempt).toBe(6);

    await updateRunStatus(handle.db, latest.id, { status: "interrupted" });
    const interrupted = await planTaskRerun(handle.db, "T-01");
    expect(interrupted.previousRun.id).toBe(latest.id);
    expect(interrupted.nextAttempt).toBe(6);
  });

  it("uses the newest run and breaks ties by highest attempt then id", async () => {
    const handle = freshHandle();
    seedTask(handle, "T-01");
    const low = await createRun(handle.db, {
      taskId: "T-01",
      agent: "builtin",
      attempt: 2,
      now: "2026-12-22T00:00:00.000Z",
    });
    const high = await createRun(handle.db, {
      taskId: "T-01",
      agent: "builtin",
      attempt: 7,
      now: "2026-12-22T00:00:00.000Z",
    });
    await updateRunStatus(handle.db, low.id, { status: "interrupted" });
    await updateRunStatus(handle.db, high.id, { status: "failed" });

    const plan = await planTaskRerun(handle.db, "T-01");
    expect(plan.previousRun.id).toBe(high.id);
    expect(plan.nextAttempt).toBe(8);
  });

  it("rejects tasks that are not failed with a 409 rerun conflict", async () => {
    const handle = freshHandle();
    const statuses: TaskStatus[] = [
      "backlog",
      "ready",
      "running",
      "review",
      "changes",
      "done",
      "blocked",
      "cancelled",
    ];
    let index = 0;
    for (const status of statuses) {
      const taskId = `T-${index}`;
      index += 1;
      seedTask(handle, taskId, status);
      await expect(planTaskRerun(handle.db, taskId)).rejects.toMatchObject({
        code: "CONFLICT_TASK_NOT_RERUNNABLE",
        httpStatus: 409,
      });
    }
    expect(errorHttpStatus("CONFLICT_TASK_NOT_RERUNNABLE")).toBe(409);
  });

  it("rejects a failed task whose latest run is missing or not failed", async () => {
    const handle = freshHandle();
    seedTask(handle, "T-01");
    await expect(planTaskRerun(handle.db, "T-01")).rejects.toMatchObject({
      code: "CONFLICT_TASK_NOT_RERUNNABLE",
    });

    for (const status of ["queued", "running", "succeeded", "cancelled"] as const) {
      const taskId = `T-${status}`;
      seedTask(handle, taskId);
      const run = await createRun(handle.db, { taskId, agent: "builtin" });
      await updateRunStatus(handle.db, run.id, { status });
      await expect(planTaskRerun(handle.db, taskId)).rejects.toMatchObject({
        code: "CONFLICT_TASK_NOT_RERUNNABLE",
        httpStatus: 409,
      });
    }
  });

  it("throws not found for a missing task", async () => {
    const handle = freshHandle();
    seedTask(handle, "T-01");
    await updateTask(handle.db, "T-01", { status: "done" });
    await expect(planTaskRerun(handle.db, "T-999")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("accepts a valid model override and rejects an invalid one", async () => {
    const handle = freshHandle();
    seedTask(handle, "T-01");
    const latest = await createRun(handle.db, {
      taskId: "T-01",
      agent: "builtin",
      model: "openai/gpt-4.1",
      attempt: 1,
    });
    await updateRunStatus(handle.db, latest.id, { status: "failed" });
    const plan = await planTaskRerun(handle.db, "T-01", "anthropic/claude-sonnet-4-5");
    expect(plan.previousRun.id).toBe(latest.id);
    expect(plan.nextAttempt).toBe(2);
    await expect(planTaskRerun(handle.db, "T-01", "bad model")).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
  });

  it("compares model runs by speed, cost, and reliability", async () => {
    const handle = freshHandle();
    seedTask(handle, "T-01");
    const fast = await createRun(handle.db, {
      taskId: "T-01",
      agent: "builtin",
      model: "fast/model",
      attempt: 1,
      now: "2026-12-22T00:00:00.000Z",
    });
    await updateRunStatus(handle.db, fast.id, {
      status: "succeeded",
      costUsd: 0.05,
      steps: 4,
      startedAt: "2026-12-22T00:00:00.000Z",
      finishedAt: "2026-12-22T00:00:02.000Z",
    });
    const cheap = await createRun(handle.db, {
      taskId: "T-01",
      agent: "builtin",
      model: "cheap/model",
      attempt: 2,
      now: "2026-12-22T00:01:00.000Z",
    });
    await updateRunStatus(handle.db, cheap.id, {
      status: "succeeded",
      costUsd: 0.01,
      steps: 3,
      startedAt: "2026-12-22T00:01:00.000Z",
      finishedAt: "2026-12-22T00:01:10.000Z",
    });
    const failed = await createRun(handle.db, {
      taskId: "T-01",
      agent: "builtin",
      model: "cheap/model",
      attempt: 3,
      now: "2026-12-22T00:02:00.000Z",
    });
    await updateRunStatus(handle.db, failed.id, {
      status: "failed",
      costUsd: 0.02,
      steps: 5,
      startedAt: "2026-12-22T00:02:00.000Z",
      finishedAt: "2026-12-22T00:02:30.000Z",
    });

    const comparison = await compareTaskModelRuns(handle.db, "T-01");
    expect(comparison.taskId).toBe("T-01");
    expect(comparison.runs).toHaveLength(3);
    expect(comparison.models.map((model) => model.model)).toEqual(["cheap/model", "fast/model"]);
    const cheapModel = comparison.models.find((model) => model.model === "cheap/model");
    expect(cheapModel).toMatchObject({
      runs: 2,
      succeeded: 1,
      failed: 1,
      successRate: 0.5,
      totalCostUsd: 0.03,
      fastestDurationMs: 10_000,
    });
    expect(comparison.winners).toEqual({
      fastestModel: "fast/model",
      cheapestModel: "cheap/model",
      mostReliableModel: "fast/model",
    });
    await expect(compareTaskModelRuns(handle.db, "T-999")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});
