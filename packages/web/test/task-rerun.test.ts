import type { TaskStatus } from "@ekatools/shared";
import { describe, expect, it } from "vitest";
import { ApiError } from "../src/lib/api";
import {
  BOARD_COLUMNS,
  canRerunRunStatus,
  canRerunTask,
  groupBoardTasks,
  rerunAttemptLabel,
  rerunErrorMessage,
  rerunRunPath,
} from "../src/lib/task-rerun";

describe("task rerun helpers", () => {
  it("allows rerun only for failed and interrupted run statuses", () => {
    expect(canRerunRunStatus("failed")).toBe(true);
    expect(canRerunRunStatus("interrupted")).toBe(true);
    for (const status of ["queued", "running", "succeeded", "cancelled"]) {
      expect(canRerunRunStatus(status)).toBe(false);
    }
  });

  it("allows rerun for failed tasks when the latest run is eligible or unknown", () => {
    expect(canRerunTask({ status: "failed" })).toBe(true);
    expect(canRerunTask({ status: "failed", latestRunStatus: "failed" })).toBe(true);
    expect(canRerunTask({ status: "failed", latestRunStatus: "interrupted" })).toBe(true);
    expect(canRerunTask({ status: "failed", latestRunStatus: "succeeded" })).toBe(false);
    expect(canRerunTask({ status: "failed", latestRunStatus: "running" })).toBe(false);
    expect(canRerunTask({ status: "failed", latestRunStatus: "cancelled" })).toBe(false);
    expect(canRerunTask({ status: "failed", latestRunStatus: null })).toBe(false);
    for (const status of ["ready", "running", "blocked", "done", "cancelled"]) {
      expect(canRerunTask({ status, latestRunStatus: "failed" })).toBe(false);
    }
  });

  it("builds rerun paths and attempt labels", () => {
    expect(rerunRunPath("prj_1", "T-01", "run_2")).toBe("/p/prj_1/tasks/T-01/run/run_2");
    expect(rerunAttemptLabel({ attempt: 1, parentRunId: null })).toBe("Attempt 1");
    expect(rerunAttemptLabel({ attempt: 2, parentRunId: "run_parent" })).toBe(
      "Attempt 2 · retry of run_parent",
    );
    expect(rerunAttemptLabel({ attempt: 3, parentRunId: null })).toBe("Attempt 3");
  });

  it("formats actionable rerun errors", () => {
    const conflict = new ApiError("Task already has a running run", {
      code: "CONFLICT_TASK_RUNNING",
      remediation: "Cancel the active run first.",
    });
    expect(rerunErrorMessage(conflict)).toBe(
      "Task already has a running run Cancel the active run first.",
    );
    expect(rerunErrorMessage(new Error("nope"))).toBe("nope");
    expect(rerunErrorMessage("plain")).toBe("Could not rerun task.");
  });

  it("groups failed tasks only into the dedicated Failed column and backlog/cancelled into Other", () => {
    const statuses: TaskStatus[] = [
      "backlog",
      "ready",
      "running",
      "review",
      "changes",
      "done",
      "blocked",
      "failed",
      "cancelled",
    ];
    const tasks = statuses.map((boardStatus, index) => ({ id: `T-${index}`, boardStatus }));
    const grouped = groupBoardTasks(tasks);
    expect(grouped.map((entry) => entry.column.key)).toEqual(
      BOARD_COLUMNS.map((entry) => entry.key),
    );
    const byKey = new Map(grouped.map((entry) => [entry.column.key, entry.tasks]));

    expect(byKey.get("failed")?.map((task) => task.boardStatus)).toEqual(["failed"]);
    expect(byKey.get("other")?.map((task) => task.boardStatus)).toEqual(["backlog", "cancelled"]);
    expect(byKey.get("blocked")?.map((task) => task.boardStatus)).toEqual(["blocked"]);
    expect(byKey.get("ready")?.map((task) => task.boardStatus)).toEqual(["ready"]);
    expect(byKey.get("active")?.map((task) => task.boardStatus)).toEqual([
      "running",
      "review",
      "changes",
    ]);
    expect(byKey.get("done")?.map((task) => task.boardStatus)).toEqual(["done"]);
    const seen = grouped.flatMap((entry) => entry.tasks.map((task) => task.id));
    expect(seen).toHaveLength(statuses.length);
    expect(new Set(seen).size).toBe(statuses.length);
  });
});
