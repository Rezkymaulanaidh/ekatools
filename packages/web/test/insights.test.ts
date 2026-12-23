import { describe, expect, it } from "vitest";
import {
  formatPercent,
  graphQueryPath,
  INSIGHTS_TABS,
  type InsightsTab,
  nextTab,
  progressBarWidth,
  statusChips,
} from "../src/lib/insights";

describe("insights helpers", () => {
  it("exposes the three tabs in order", () => {
    expect(INSIGHTS_TABS.map((tab) => tab.id)).toEqual(["task", "module", "progress"]);
    expect(INSIGHTS_TABS.map((tab) => tab.label)).toEqual(["Task graph", "Module map", "Progress"]);
  });

  it("builds the graph query path with a kind filter", () => {
    expect(graphQueryPath("prj_1", "task")).toBe("/projects/prj_1/graph?kind=task");
    expect(graphQueryPath("prj_1", "module")).toBe("/projects/prj_1/graph?kind=module");
    expect(graphQueryPath("prj_1", "both")).toBe("/projects/prj_1/graph?kind=both");
    expect(graphQueryPath("prj 1", "task")).toBe("/projects/prj%201/graph?kind=task");
  });

  it("formats percentages as whole numbers clamped to 0..100", () => {
    expect(formatPercent(0)).toBe("0%");
    expect(formatPercent(33.9)).toBe("33%");
    expect(formatPercent(100)).toBe("100%");
    expect(formatPercent(-5)).toBe("0%");
    expect(formatPercent(140)).toBe("100%");
    expect(formatPercent(Number.NaN)).toBe("0%");
  });

  it("computes progress bar widths clamped to 0..100", () => {
    expect(progressBarWidth(0)).toBe("0%");
    expect(progressBarWidth(42)).toBe("42%");
    expect(progressBarWidth(150)).toBe("100%");
    expect(progressBarWidth(-1)).toBe("0%");
  });

  it("turns counts into non-zero status chips in a stable order", () => {
    const chips = statusChips({
      backlog: 0,
      ready: 2,
      running: 1,
      review: 0,
      changes: 0,
      done: 3,
      blocked: 1,
      failed: 0,
      cancelled: 0,
    });
    expect(chips).toEqual([
      { status: "blocked", count: 1 },
      { status: "ready", count: 2 },
      { status: "running", count: 1 },
      { status: "done", count: 3 },
    ]);
  });

  it("returns no chips when every count is zero", () => {
    expect(
      statusChips({
        backlog: 0,
        ready: 0,
        running: 0,
        review: 0,
        changes: 0,
        done: 0,
        blocked: 0,
        failed: 0,
        cancelled: 0,
      }),
    ).toEqual([]);
  });

  it("cycles tabs forward and backward", () => {
    const tabs: InsightsTab[] = ["task", "module", "progress"];
    expect(nextTab("task", 1)).toBe("module");
    expect(nextTab("module", 1)).toBe("progress");
    expect(nextTab("progress", 1)).toBe("task");
    expect(nextTab("task", -1)).toBe("progress");
    expect(nextTab("progress", -1)).toBe("module");
    expect(tabs).toHaveLength(3);
  });
});
