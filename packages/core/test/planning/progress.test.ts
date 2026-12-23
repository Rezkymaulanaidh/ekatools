import type { TaskDto, TaskStatus } from "@ekatools/shared";
import { describe, expect, it } from "vitest";
import { progressSummary } from "../../src/planning/module-map";

function task(id: string, status: TaskStatus, priority = 2): TaskDto {
  return {
    id,
    projectId: "prj_1",
    title: `Task ${id}`,
    description: "",
    acceptance: [],
    status,
    priority,
    estimateRuns: 1,
    requirementIds: [],
    filesHint: [],
    dependsOn: [],
    branch: null,
    worktreePath: null,
    baseSha: null,
    stale: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("progressSummary", () => {
  it("counts statuses and computes floored percent", () => {
    const summary = progressSummary([
      task("T-01", "done"),
      task("T-02", "done"),
      task("T-03", "ready"),
      task("T-04", "blocked"),
      task("T-05", "running"),
    ]);
    expect(summary.counts).toMatchObject({ done: 2, ready: 1, blocked: 1, running: 1 });
    expect(summary.total).toBe(5);
    expect(summary.done).toBe(2);
    expect(summary.percent).toBe(40);
    expect(summary.blocked).toBe(1);
    expect(summary.ready).toBe(1);
  });

  it("returns an empty summary for no tasks", () => {
    const summary = progressSummary([]);
    expect(summary.total).toBe(0);
    expect(summary.percent).toBe(0);
    expect(summary.nextTask).toBeNull();
    expect(summary.counts).toMatchObject({
      backlog: 0,
      ready: 0,
      running: 0,
      review: 0,
      changes: 0,
      done: 0,
      blocked: 0,
      failed: 0,
      cancelled: 0,
    });
  });

  it("floors partial percentages", () => {
    const summary = progressSummary([task("T-01", "done"), task("T-02", "ready")]);
    expect(summary.percent).toBe(50);
    const third = progressSummary([
      task("T-01", "done"),
      task("T-02", "ready"),
      task("T-03", "running"),
    ]);
    expect(third.percent).toBe(33);
  });

  it("picks the next ready task by priority then id", () => {
    const summary = progressSummary([
      task("T-03", "ready", 2),
      task("T-02", "ready", 1),
      task("T-01", "done"),
      task("T-04", "backlog"),
    ]);
    expect(summary.nextTask?.id).toBe("T-02");
  });

  it("prefers the lowest id among equal-priority ready tasks", () => {
    const summary = progressSummary([task("T-05", "ready", 1), task("T-02", "ready", 1)]);
    expect(summary.nextTask?.id).toBe("T-02");
  });

  it("returns null next task when nothing is ready", () => {
    expect(progressSummary([task("T-01", "done"), task("T-02", "blocked")]).nextTask).toBeNull();
  });
});
