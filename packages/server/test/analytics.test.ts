import { afterEach, describe, expect, it } from "vitest";
import { cleanupDirs, createTestApp, jsonRequest, readError } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

interface Overview {
  enabled: boolean;
  totals: { events: number };
  eventTypes: Array<{ type: string; count: number }>;
  recentEvents: Array<{ type: string; payload: Record<string, unknown> }>;
}

describe("local analytics API", () => {
  it("records events locally by default and stops when disabled", async () => {
    const { app, close } = await createTestApp({ init: false });
    try {
      const initial = await jsonRequest(app, "/api/analytics/overview");
      expect(initial.status).toBe(200);
      const initialBody = (await initial.json()) as Overview;
      expect(initialBody.enabled).toBe(true);
      expect(initialBody.totals.events).toBe(0);

      const recorded = await jsonRequest(app, "/api/analytics/events", {
        method: "POST",
        body: { type: "page_view", payload: { page: "home" } },
      });
      expect(recorded.status).toBe(201);
      expect(await recorded.json()).toEqual({ recorded: true });

      const disabled = await jsonRequest(app, "/api/analytics/settings", {
        method: "PUT",
        body: { enabled: false },
      });
      expect(disabled.status).toBe(200);
      expect(await disabled.json()).toEqual({ enabled: false });

      const skipped = await jsonRequest(app, "/api/analytics/events", {
        method: "POST",
        body: { type: "page_view", payload: { page: "settings" } },
      });
      expect(skipped.status).toBe(201);
      expect(await skipped.json()).toEqual({ recorded: false });

      const overview = (await (
        await jsonRequest(app, "/api/analytics/overview")
      ).json()) as Overview;
      expect(overview.enabled).toBe(false);
      expect(overview.totals.events).toBe(1);
      expect(overview.recentEvents[0]?.payload).toEqual({ page: "home" });

      const invalid = await jsonRequest(app, "/api/analytics/events", {
        method: "POST",
        body: { type: "not_a_real_event" },
      });
      expect(invalid.status).toBe(400);
      expect((await readError(invalid)).error.code).toBe("VALIDATION_ERROR");
    } finally {
      close();
    }
  });

  it("exports JSON and CSV locally and clears stored events", async () => {
    const { app, close } = await createTestApp({ init: false });
    try {
      await jsonRequest(app, "/api/analytics/events", {
        method: "POST",
        body: { type: "app_open" },
      });

      const jsonExport = await jsonRequest(app, "/api/analytics/export?format=json");
      expect(jsonExport.status).toBe(200);
      expect(jsonExport.headers.get("content-type")).toContain("application/json");
      expect(jsonExport.headers.get("content-disposition")).toContain("attachment; filename=");
      const report = (await jsonExport.json()) as {
        schemaVersion: number;
        events: Array<{ type: string }>;
        privacy: string;
      };
      expect(report.schemaVersion).toBe(1);
      expect(report.events.map((event) => event.type)).toEqual(["app_open"]);
      expect(report.privacy).toContain("Local-only analytics");

      const csvExport = await jsonRequest(app, "/api/analytics/export?format=csv");
      expect(csvExport.status).toBe(200);
      expect(csvExport.headers.get("content-type")).toContain("text/csv");
      expect(csvExport.headers.get("content-disposition")).toContain(".csv");
      const csv = await csvExport.text();
      expect(csv.split("\n")[0]).toBe("day,events,runs,prompt_tokens,output_tokens,cost_usd");
      expect(csv).toContain("TOTAL,1,");

      const cleared = await jsonRequest(app, "/api/analytics/events", { method: "DELETE" });
      expect(cleared.status).toBe(200);
      expect(await cleared.json()).toEqual({ deleted: 1 });
    } finally {
      close();
    }
  });
});
