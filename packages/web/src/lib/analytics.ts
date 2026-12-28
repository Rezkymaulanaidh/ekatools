import type {
  AnalyticsEventType,
  AnalyticsOverview,
  AnalyticsPayload,
  AnalyticsPayloadValue,
} from "@ekatools/shared";
import { apiFetch, getSessionToken } from "./api";

export type AnalyticsExportFormat = "json" | "csv";

export function analyticsExportFilename(
  format: AnalyticsExportFormat,
  now: Date = new Date(),
): string {
  return `ekatools-analytics-${now.toISOString().slice(0, 10)}.${format}`;
}

export function analyticsBarPercent(value: number, max: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0 || value <= 0) return 0;
  return Math.max(4, Math.min(100, Math.round((value / max) * 100)));
}

export function maxDailyEvents(overview: AnalyticsOverview): number {
  return overview.daily.reduce((max, point) => Math.max(max, point.events + point.runs), 0);
}

export function maxEventTypeCount(overview: AnalyticsOverview): number {
  return overview.eventTypes.reduce((max, item) => Math.max(max, item.count), 0);
}

export function formatAnalyticsPayload(payload: AnalyticsPayload): string {
  const entries = Object.entries(payload) as Array<[string, AnalyticsPayloadValue]>;
  if (entries.length === 0) return "—";
  return entries.map(([key, value]) => `${key}=${String(value)}`).join(" · ");
}

export function formatAnalyticsNumber(value: number): string {
  return value.toLocaleString("en-US");
}

export function formatAnalyticsCost(value: number): string {
  return `$${value.toFixed(value > 0 && value < 0.01 ? 4 : 2)}`;
}

export function recordAnalyticsEvent(
  type: AnalyticsEventType,
  payload: AnalyticsPayload = {},
): void {
  if (getSessionToken() === null) return;
  void apiFetch<{ recorded: boolean }>("/analytics/events", {
    method: "POST",
    body: { type, payload },
  }).catch(() => undefined);
}

export async function downloadAnalyticsExport(format: AnalyticsExportFormat): Promise<string> {
  const token = getSessionToken();
  if (token === null) throw new Error("Session token missing. Open this studio via `eka open`.");
  const response = await fetch(`/api/analytics/export?format=${format}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) {
    throw new Error(`Analytics export failed with status ${response.status}`);
  }
  const blob = await response.blob();
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const match = /filename="?([^";]+)"?/i.exec(disposition);
  const filename = match?.[1] ?? analyticsExportFilename(format);
  if (typeof document !== "undefined" && typeof URL !== "undefined") {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  }
  return filename;
}
