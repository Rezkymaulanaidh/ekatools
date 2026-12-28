import {
  analyticsReportToCsv,
  clearAnalyticsEvents,
  createAnalyticsExport,
  getAnalyticsOverview,
  isAnalyticsEnabled,
  recordAnalyticsEvent,
  setAnalyticsEnabled,
} from "@ekatools/core";
import {
  recordAnalyticsEventRequestSchema,
  updateAnalyticsSettingsRequestSchema,
} from "@ekatools/shared";
import type { Hono } from "hono";
import type { RouteContext } from "./context";
import { parseJsonBody } from "./helpers";

function exportFilename(format: "json" | "csv"): string {
  const stamp = new Date().toISOString().slice(0, 10);
  return `ekatools-analytics-${stamp}.${format}`;
}

export function registerAnalyticsRoutes(app: Hono, ctx: RouteContext): void {
  app.get("/api/analytics/overview", async (c) => {
    const overview = await getAnalyticsOverview(ctx.db);
    return c.json(overview);
  });

  app.get("/api/analytics/settings", async (c) => {
    return c.json({ enabled: await isAnalyticsEnabled(ctx.db) });
  });

  app.put("/api/analytics/settings", async (c) => {
    const body = await parseJsonBody(c, updateAnalyticsSettingsRequestSchema);
    const enabled = await setAnalyticsEnabled(ctx.db, body.enabled);
    return c.json({ enabled });
  });

  app.post("/api/analytics/events", async (c) => {
    const body = await parseJsonBody(c, recordAnalyticsEventRequestSchema);
    const recorded = await recordAnalyticsEvent(ctx.db, body.type, body.payload ?? {});
    return c.json({ recorded }, 201);
  });

  app.delete("/api/analytics/events", async (c) => {
    const deleted = await clearAnalyticsEvents(ctx.db);
    return c.json({ deleted });
  });

  app.get("/api/analytics/export", async (c) => {
    const rawFormat = c.req.query("format") ?? "json";
    const format = rawFormat === "csv" ? "csv" : "json";
    const report = await createAnalyticsExport(ctx.db, { appVersion: ctx.version });
    c.header("Content-Disposition", `attachment; filename="${exportFilename(format)}"`);
    c.header("Cache-Control", "no-store");
    if (format === "csv") {
      c.header("Content-Type", "text/csv; charset=utf-8");
      return c.body(analyticsReportToCsv(report));
    }
    c.header("Content-Type", "application/json; charset=utf-8");
    return c.body(`${JSON.stringify(report, null, 2)}\n`);
  });
}
