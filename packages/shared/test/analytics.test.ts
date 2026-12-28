import { describe, expect, it } from "vitest";
import {
  ANALYTICS_EVENT_TYPES,
  recordAnalyticsEventRequestSchema,
  updateAnalyticsSettingsRequestSchema,
} from "../src";

describe("analytics schemas", () => {
  it("accepts known event types with bounded scalar payloads", () => {
    expect(
      recordAnalyticsEventRequestSchema.parse({
        type: "page_view",
        payload: { page: "settings", count: 1, ok: true },
      }),
    ).toEqual({
      type: "page_view",
      payload: { page: "settings", count: 1, ok: true },
    });
    expect(recordAnalyticsEventRequestSchema.parse({ type: "app_open" })).toEqual({
      type: "app_open",
    });
    expect(ANALYTICS_EVENT_TYPES).toContain("theme_change");
  });

  it("rejects unknown event types, nested payload values, and extra keys", () => {
    expect(() => recordAnalyticsEventRequestSchema.parse({ type: "upload" })).toThrow();
    expect(() =>
      recordAnalyticsEventRequestSchema.parse({
        type: "page_view",
        payload: { nested: { a: 1 } },
      }),
    ).toThrow();
    expect(() =>
      recordAnalyticsEventRequestSchema.parse({
        type: "page_view",
        payload: Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`k${i}`, i])),
      }),
    ).toThrow();
    expect(() => updateAnalyticsSettingsRequestSchema.parse({ enabled: "yes" })).toThrow();
  });
});
