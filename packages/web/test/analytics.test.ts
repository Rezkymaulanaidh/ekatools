import type { AnalyticsOverview } from "@ekatools/shared";
import { describe, expect, it } from "vitest";
import {
  analyticsBarPercent,
  analyticsExportFilename,
  formatAnalyticsCost,
  formatAnalyticsNumber,
  formatAnalyticsPayload,
  maxDailyEvents,
  maxEventTypeCount,
} from "../src/lib/analytics";

const sampleOverview: AnalyticsOverview = {
  enabled: true,
  generatedAt: "2026-12-28T10:00:00.000Z",
  totals: {
    projects: 1,
    archivedProjects: 0,
    tasks: 2,
    runs: 3,
    succeededRuns: 2,
    failedRuns: 1,
    promptTokens: 1000,
    outputTokens: 500,
    costUsd: 0.0123,
    chatSessions: 1,
    chatMessages: 4,
    events: 5,
  },
  daily: [
    { day: "2026-12-27", events: 2, runs: 1, promptTokens: 0, outputTokens: 0, costUsd: 0 },
    { day: "2026-12-28", events: 3, runs: 2, promptTokens: 0, outputTokens: 0, costUsd: 0 },
  ],
  eventTypes: [
    { type: "app_open", count: 1 },
    { type: "page_view", count: 4 },
  ],
  recentEvents: [],
};

describe("analytics web helpers", () => {
  it("names local export files by format and date", () => {
    expect(analyticsExportFilename("json", new Date("2026-12-28T10:00:00.000Z"))).toBe(
      "ekatools-analytics-2026-12-28.json",
    );
    expect(analyticsExportFilename("csv", new Date("2026-12-28T10:00:00.000Z"))).toBe(
      "ekatools-analytics-2026-12-28.csv",
    );
  });

  it("computes bounded chart bars and max values", () => {
    expect(analyticsBarPercent(0, 10)).toBe(0);
    expect(analyticsBarPercent(5, 10)).toBe(50);
    expect(analyticsBarPercent(1, 1000)).toBe(4);
    expect(analyticsBarPercent(20, 10)).toBe(100);
    expect(analyticsBarPercent(5, 0)).toBe(0);
    expect(maxDailyEvents(sampleOverview)).toBe(5);
    expect(maxEventTypeCount(sampleOverview)).toBe(4);
  });

  it("formats event payloads, numbers, and cost for evidence views", () => {
    expect(formatAnalyticsPayload({})).toBe("—");
    expect(formatAnalyticsPayload({ page: "settings", count: 2, ok: true })).toBe(
      "page=settings · count=2 · ok=true",
    );
    expect(formatAnalyticsNumber(12345)).toBe("12,345");
    expect(formatAnalyticsCost(0)).toBe("$0.00");
    expect(formatAnalyticsCost(0.0042)).toBe("$0.0042");
    expect(formatAnalyticsCost(12.345)).toBe("$12.35");
  });
});
