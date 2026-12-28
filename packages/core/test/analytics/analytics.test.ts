import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  analyticsReportToCsv,
  clearAnalyticsEvents,
  createAnalyticsExport,
  getAnalyticsOverview,
  isAnalyticsEnabled,
  listAnalyticsEvents,
  recordAnalyticsEvent,
  sanitizeAnalyticsPayload,
  setAnalyticsEnabled,
} from "../../src/analytics";
import { createDb, type DbHandle } from "../../src/db/client";
import { runMigrations } from "../../src/db/migrations";
import { insertProject } from "../../src/db/repositories/projects";
import { makeTempDir, removeDir } from "../helpers";

const tempDirs: string[] = [];
const handles: DbHandle[] = [];

function openFresh(): DbHandle {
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

describe("local analytics core", () => {
  it("defaults to enabled and records sanitized local events", async () => {
    const { db } = openFresh();
    expect(await isAnalyticsEnabled(db)).toBe(true);

    const now = new Date("2026-12-28T10:00:00.000Z");
    expect(
      await recordAnalyticsEvent(
        db,
        "page_view",
        {
          page: "x".repeat(200),
          count: 3,
          ok: true,
          empty: null,
          bad: Number.NaN as number,
        },
        now,
      ),
    ).toBe(true);

    const events = await listAnalyticsEvents(db);
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe("page_view");
    expect(events[0]?.createdAt).toBe(now.toISOString());
    expect(events[0]?.payload).toEqual({
      page: "x".repeat(120),
      count: 3,
      ok: true,
      empty: null,
    });

    const sanitized = sanitizeAnalyticsPayload({
      ...Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`k${i}`, i])),
      nested: { nope: true },
    });
    expect(Object.keys(sanitized)).toHaveLength(12);
  });

  it("stops recording completely when disabled and resumes when re-enabled", async () => {
    const { db } = openFresh();
    await recordAnalyticsEvent(db, "app_open");
    expect(await setAnalyticsEnabled(db, false)).toBe(false);
    expect(await isAnalyticsEnabled(db)).toBe(false);
    expect(await recordAnalyticsEvent(db, "app_open")).toBe(false);
    expect((await listAnalyticsEvents(db)).length).toBe(1);

    const disabled = await getAnalyticsOverview(db);
    expect(disabled.enabled).toBe(false);
    expect(disabled.totals.events).toBe(1);

    await setAnalyticsEnabled(db, true);
    expect(await recordAnalyticsEvent(db, "app_open")).toBe(true);
    expect((await listAnalyticsEvents(db)).length).toBe(2);
  });

  it("aggregates totals, daily series, event types, and clears events", async () => {
    const { db } = openFresh();
    await insertProject(db, {
      id: "prj_a",
      name: "Analytics Project",
      rootPath: "/tmp/analytics-project",
      baseBranch: "main",
      outputLanguage: "en",
      agentDefault: "builtin",
      modelDefault: null,
      budgetTokens: 200000,
      autoApprove: false,
    });
    const now = new Date("2026-12-28T12:00:00.000Z");
    await recordAnalyticsEvent(db, "app_open", {}, now);
    await recordAnalyticsEvent(db, "page_view", { page: "settings" }, now);

    const overview = await getAnalyticsOverview(db, { now, dailyDays: 3 });
    expect(overview.generatedAt).toBe(now.toISOString());
    expect(overview.totals.projects).toBe(1);
    expect(overview.totals.events).toBe(2);
    expect(overview.daily.map((point) => point.day)).toEqual([
      "2026-12-26",
      "2026-12-27",
      "2026-12-28",
    ]);
    expect(overview.daily.at(-1)?.events).toBe(2);
    expect(overview.eventTypes).toEqual([
      { type: "app_open", count: 1 },
      { type: "page_view", count: 1 },
    ]);
    expect(overview.recentEvents).toHaveLength(2);

    expect(await clearAnalyticsEvents(db)).toBe(2);
    expect((await getAnalyticsOverview(db, { now })).totals.events).toBe(0);
  });

  it("exports a local JSON report and CSV summary", async () => {
    const { db } = openFresh();
    const now = new Date("2026-12-28T06:00:00.000Z");
    await recordAnalyticsEvent(db, "theme_change", { theme: "dark" }, now);

    const report = await createAnalyticsExport(db, { appVersion: "0.4.2", now });
    expect(report.schemaVersion).toBe(1);
    expect(report.appVersion).toBe("0.4.2");
    expect(report.privacy).toContain("never transmitted");
    expect(report.events).toHaveLength(1);
    expect(report.totals.events).toBe(1);

    const csv = analyticsReportToCsv(report);
    expect(csv.split("\n")[0]).toBe("day,events,runs,prompt_tokens,output_tokens,cost_usd");
    expect(csv).toContain("TOTAL,1,");
  });
});
