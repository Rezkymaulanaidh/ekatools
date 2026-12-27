import type { ContinuousStatusDto } from "@ekatools/shared";
import { describe, expect, it } from "vitest";
import {
  continuousStateLabel,
  continuousStopConfirmationMessage,
  describeContinuousStatus,
} from "../src/lib/continuous";

function status(overrides: Partial<ContinuousStatusDto> = {}): ContinuousStatusDto {
  return {
    projectId: "prj_1",
    state: "stopped",
    enabled: false,
    paused: false,
    autoApprove: false,
    maxConcurrentRuns: 2,
    activeRunIds: [],
    queuedRunIds: [],
    readyTaskIds: [],
    ...overrides,
  };
}

describe("continuous helpers", () => {
  it("labels every continuous state", () => {
    expect(continuousStateLabel("stopped")).toBe("Stopped");
    expect(continuousStateLabel("running")).toBe("Running");
    expect(continuousStateLabel("paused")).toBe("Paused");
  });

  it("describes state and queue counts for every state", () => {
    const stopped = describeContinuousStatus(status());
    expect(stopped).toContain("Stopped");
    expect(stopped).toContain("0 active");
    expect(stopped).toContain("0 queued");
    expect(stopped).toContain("0 ready");

    const running = describeContinuousStatus(
      status({
        state: "running",
        enabled: true,
        activeRunIds: ["run_1", "run_2"],
        queuedRunIds: ["run_3"],
        readyTaskIds: ["T-01", "T-02", "T-03"],
      }),
    );
    expect(running).toContain("Running");
    expect(running).toContain("2 active");
    expect(running).toContain("1 queued");
    expect(running).toContain("3 ready");

    const paused = describeContinuousStatus(
      status({
        state: "paused",
        enabled: true,
        paused: true,
        activeRunIds: ["run_1"],
        queuedRunIds: ["run_2"],
        readyTaskIds: ["T-01"],
      }),
    );
    expect(paused).toContain("Paused");
    expect(paused).toContain("1 active");
    expect(paused).toContain("1 queued");
    expect(paused).toContain("1 ready");
  });

  it("explains what Stop does to queued and active runs", () => {
    const message = continuousStopConfirmationMessage("Invoice App");
    expect(message).toContain("Invoice App");
    expect(message).toContain("Queued continuous runs will be cancelled");
    expect(message).toContain("Active runs keep running");
  });
});
