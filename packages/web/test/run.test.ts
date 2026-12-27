import type { RunEvent } from "@ekatools/shared";
import { describe, expect, it } from "vitest";
import {
  budgetPercent,
  formatTokens,
  groupRunEvents,
  isLiveRunStatus,
  runStatusLabel,
  runStatusStyle,
  summarizeRun,
} from "../src/lib/run";

function evt(
  runId: string,
  seq: number,
  type: RunEvent["type"],
  extra: Record<string, unknown> = {},
): RunEvent {
  return { runId, seq, at: "2026-12-22T10:00:00Z", type, ...extra } as RunEvent;
}

describe("formatTokens", () => {
  it("formats counts under 1000 as-is", () => {
    expect(formatTokens(0)).toBe("0");
    expect(formatTokens(999)).toBe("999");
  });

  it("formats thousands and millions compactly", () => {
    expect(formatTokens(41000)).toBe("41k");
    expect(formatTokens(1200000)).toBe("1.2m");
    expect(formatTokens(31000)).toBe("31k");
  });
});

describe("budgetPercent", () => {
  it("clamps to 0..100", () => {
    expect(budgetPercent(0, 200000)).toBe(0);
    expect(budgetPercent(100000, 200000)).toBe(50);
    expect(budgetPercent(300000, 200000)).toBe(100);
    expect(budgetPercent(10, 0)).toBe(100);
  });
});

describe("runStatusStyle", () => {
  it("maps statuses to tailwind class groups", () => {
    expect(runStatusStyle("succeeded")).toContain("status-ok");
    expect(runStatusStyle("failed")).toContain("status-danger");
    expect(runStatusStyle("cancelled")).toContain("status-danger");
    expect(runStatusStyle("running")).toContain("status-info");
    expect(runStatusStyle("queued")).toContain("status-info");
    expect(runStatusStyle("interrupted")).toContain("status-warn");
  });
});

describe("runStatusLabel and live state", () => {
  it("labels queued and terminal statuses consistently", () => {
    expect(runStatusLabel("queued")).toBe("Queued");
    expect(runStatusLabel("running")).toBe("Running");
    expect(runStatusLabel("succeeded")).toBe("Succeeded");
    expect(runStatusLabel("failed")).toBe("Failed");
    expect(runStatusLabel("cancelled")).toBe("Cancelled");
    expect(runStatusLabel("interrupted")).toBe("Interrupted");
  });

  it("treats queued and running runs as live", () => {
    expect(isLiveRunStatus("queued")).toBe(true);
    expect(isLiveRunStatus("running")).toBe(true);
    expect(isLiveRunStatus("succeeded")).toBe(false);
    expect(isLiveRunStatus("failed")).toBe(false);
    expect(isLiveRunStatus("cancelled")).toBe(false);
    expect(isLiveRunStatus("interrupted")).toBe(false);
    expect(isLiveRunStatus(null)).toBe(false);
  });
});

describe("groupRunEvents", () => {
  it("pairs tool.call with its tool.result into steps", () => {
    const events = [
      evt("run_1", 1, "run.started", { agent: "builtin" }),
      evt("run_1", 2, "tool.call", { tool: "write_file", input: { path: "src/a.ts" } }),
      evt("run_1", 3, "tool.result", { tool: "write_file", ok: true, summary: "wrote src/a.ts" }),
      evt("run_1", 4, "usage.updated", { prompt: 1000, output: 500 }),
    ];
    const groups = groupRunEvents(events);
    expect(groups).toHaveLength(3);
    expect(groups[0]?.kind).toBe("run.started");
    expect(groups[1]?.kind).toBe("tool.step");
    expect(groups[1]?.events).toHaveLength(2);
    expect(groups[1]?.seq).toBe(2);
    expect(groups[2]?.kind).toBe("usage.updated");
  });

  it("keeps unmatched tool calls as pending steps", () => {
    const events = [evt("run_1", 1, "tool.call", { tool: "read_file", input: {} })];
    const groups = groupRunEvents(events);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.kind).toBe("tool.step");
    expect(groups[0]?.events).toHaveLength(1);
  });
});

describe("summarizeRun", () => {
  it("returns usage totals and final status", () => {
    const events = [
      evt("run_1", 1, "usage.updated", { prompt: 1000, output: 500 }),
      evt("run_1", 2, "usage.updated", { prompt: 2000, output: 1500 }),
      evt("run_1", 3, "run.finished", {
        status: "done",
        summary: "all good",
        diffStat: { files: 2, additions: 10, deletions: 2 },
      }),
    ];
    const summary = summarizeRun(events);
    expect(summary.prompt).toBe(3000);
    expect(summary.output).toBe(2000);
    expect(summary.finished?.type).toBe("run.finished");
  });

  it("returns nulls when nothing has been recorded yet", () => {
    const summary = summarizeRun([]);
    expect(summary.prompt).toBe(0);
    expect(summary.output).toBe(0);
    expect(summary.finished).toBeUndefined();
  });
});
