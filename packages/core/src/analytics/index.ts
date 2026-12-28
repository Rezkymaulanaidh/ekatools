import type {
  AnalyticsDailyPoint,
  AnalyticsEventDto,
  AnalyticsEventType,
  AnalyticsEventTypeCount,
  AnalyticsExportReport,
  AnalyticsOverview,
  AnalyticsPayload,
  AnalyticsPayloadValue,
  AnalyticsTotals,
} from "@ekatools/shared";
import type { Kysely } from "kysely";
import { sql } from "kysely";
import { getSetting, setSetting } from "../db/repositories/settings";
import type { Database } from "../db/schema";

export const ANALYTICS_ENABLED_SETTING_KEY = "analytics_enabled";

export const ANALYTICS_PRIVACY_NOTE =
  "Local-only analytics. Stored in the local ekatools state database, never transmitted or uploaded. Export files stay on this machine unless you choose to share them.";

const MAX_PAYLOAD_KEYS = 12;
const MAX_KEY_LENGTH = 40;
const MAX_STRING_LENGTH = 120;
const DEFAULT_DAILY_DAYS = 14;
const DEFAULT_RECENT_LIMIT = 50;
const EXPORT_EVENT_LIMIT = 5000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parsePayload(raw: string): AnalyticsPayload {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? sanitizePayload(parsed) : {};
  } catch {
    return {};
  }
}

export function sanitizeAnalyticsPayload(input: unknown): AnalyticsPayload {
  if (!isRecord(input)) return {};
  const output: AnalyticsPayload = {};
  let count = 0;
  for (const [rawKey, rawValue] of Object.entries(input)) {
    if (count >= MAX_PAYLOAD_KEYS) break;
    const key = rawKey.trim().slice(0, MAX_KEY_LENGTH);
    if (key.length === 0 || key in output) continue;
    let value: AnalyticsPayloadValue;
    if (typeof rawValue === "string") {
      value = rawValue.slice(0, MAX_STRING_LENGTH);
    } else if (typeof rawValue === "number") {
      if (!Number.isFinite(rawValue)) continue;
      value = rawValue;
    } else if (typeof rawValue === "boolean" || rawValue === null) {
      value = rawValue;
    } else {
      continue;
    }
    output[key] = value;
    count += 1;
  }
  return output;
}

function sanitizePayload(input: unknown): AnalyticsPayload {
  return sanitizeAnalyticsPayload(input);
}

export async function isAnalyticsEnabled(db: Kysely<Database>): Promise<boolean> {
  const value = await getSetting(db, ANALYTICS_ENABLED_SETTING_KEY);
  return value !== "false" && value !== "0";
}

export async function setAnalyticsEnabled(
  db: Kysely<Database>,
  enabled: boolean,
): Promise<boolean> {
  await setSetting(db, ANALYTICS_ENABLED_SETTING_KEY, enabled ? "true" : "false");
  return enabled;
}

/**
 * Record one local analytics event. Best-effort: analytics never breaks a
 * product action, and disabled analytics writes nothing at all.
 */
export async function recordAnalyticsEvent(
  db: Kysely<Database>,
  type: AnalyticsEventType,
  payload: AnalyticsPayload = {},
  now: Date = new Date(),
): Promise<boolean> {
  try {
    if (!(await isAnalyticsEnabled(db))) return false;
    const sanitized = sanitizePayload(payload);
    await db
      .insertInto("analyticsEvents")
      .values({
        type,
        payload: JSON.stringify(sanitized),
        createdAt: now.toISOString(),
      })
      .execute();
    return true;
  } catch {
    return false;
  }
}

export async function clearAnalyticsEvents(db: Kysely<Database>): Promise<number> {
  const result = await db.deleteFrom("analyticsEvents").executeTakeFirst();
  return Number(result.numDeletedRows);
}

async function listEvents(
  db: Kysely<Database>,
  opts: { limit?: number; ascending?: boolean } = {},
): Promise<AnalyticsEventDto[]> {
  const limit = Math.max(0, Math.min(opts.limit ?? DEFAULT_RECENT_LIMIT, EXPORT_EVENT_LIMIT));
  const rows = await db
    .selectFrom("analyticsEvents")
    .select(["id", "type", "payload", "createdAt"])
    .orderBy("id", opts.ascending ? "asc" : "desc")
    .limit(limit)
    .execute();
  return rows.map((row) => ({
    id: Number(row.id),
    type: row.type as AnalyticsEventType,
    payload: parsePayload(row.payload),
    createdAt: row.createdAt,
  }));
}

export async function listAnalyticsEvents(
  db: Kysely<Database>,
  limit = DEFAULT_RECENT_LIMIT,
): Promise<AnalyticsEventDto[]> {
  return listEvents(db, { limit });
}

function dayKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export async function getAnalyticsOverview(
  db: Kysely<Database>,
  opts: { now?: Date; recentLimit?: number; dailyDays?: number } = {},
): Promise<AnalyticsOverview> {
  const now = opts.now ?? new Date();
  const dailyDays = Math.max(1, Math.min(opts.dailyDays ?? DEFAULT_DAILY_DAYS, 365));
  const enabled = await isAnalyticsEnabled(db);

  const [
    projects,
    archivedProjects,
    tasks,
    runs,
    succeededRuns,
    failedRuns,
    tokenTotals,
    chatSessions,
    chatMessages,
    events,
  ] = await Promise.all([
    db
      .selectFrom("projects")
      .select(sql<number>`count(*)`.as("count"))
      .where("archivedAt", "is", null)
      .executeTakeFirst(),
    db
      .selectFrom("projects")
      .select(sql<number>`count(*)`.as("count"))
      .where("archivedAt", "is not", null)
      .executeTakeFirst(),
    db.selectFrom("tasks").select(sql<number>`count(*)`.as("count")).executeTakeFirst(),
    db.selectFrom("runs").select(sql<number>`count(*)`.as("count")).executeTakeFirst(),
    db
      .selectFrom("runs")
      .select(sql<number>`count(*)`.as("count"))
      .where("status", "=", "succeeded")
      .executeTakeFirst(),
    db
      .selectFrom("runs")
      .select(sql<number>`count(*)`.as("count"))
      .where("status", "=", "failed")
      .executeTakeFirst(),
    db
      .selectFrom("runs")
      .select([
        sql<number>`coalesce(sum(prompt_tokens), 0)`.as("promptTokens"),
        sql<number>`coalesce(sum(output_tokens), 0)`.as("outputTokens"),
        sql<number>`coalesce(sum(cost_usd), 0)`.as("costUsd"),
      ])
      .executeTakeFirst(),
    db.selectFrom("chatSessions").select(sql<number>`count(*)`.as("count")).executeTakeFirst(),
    db.selectFrom("chatMessages").select(sql<number>`count(*)`.as("count")).executeTakeFirst(),
    db.selectFrom("analyticsEvents").select(sql<number>`count(*)`.as("count")).executeTakeFirst(),
  ]);

  const totals: AnalyticsTotals = {
    projects: Number(projects?.count ?? 0),
    archivedProjects: Number(archivedProjects?.count ?? 0),
    tasks: Number(tasks?.count ?? 0),
    runs: Number(runs?.count ?? 0),
    succeededRuns: Number(succeededRuns?.count ?? 0),
    failedRuns: Number(failedRuns?.count ?? 0),
    promptTokens: Number(tokenTotals?.promptTokens ?? 0),
    outputTokens: Number(tokenTotals?.outputTokens ?? 0),
    costUsd: Number(tokenTotals?.costUsd ?? 0),
    chatSessions: Number(chatSessions?.count ?? 0),
    chatMessages: Number(chatMessages?.count ?? 0),
    events: Number(events?.count ?? 0),
  };

  const days: string[] = [];
  const nowMs = now.getTime();
  for (let i = dailyDays - 1; i >= 0; i -= 1) {
    days.push(dayKey(new Date(nowMs - i * 86_400_000)));
  }
  const startDay = days[0] ?? dayKey(now);
  const endDay = days[days.length - 1] ?? dayKey(now);

  const eventRows = await db
    .selectFrom("analyticsEvents")
    .select([sql<string>`substr(created_at, 1, 10)`.as("day"), sql<number>`count(*)`.as("count")])
    .where(sql<string>`substr(created_at, 1, 10)`, ">=", startDay)
    .where(sql<string>`substr(created_at, 1, 10)`, "<=", endDay)
    .groupBy(sql`substr(created_at, 1, 10)`)
    .execute();
  const eventCounts = new Map<string, number>();
  for (const row of eventRows) {
    eventCounts.set(row.day, Number(row.count));
  }

  const usageRows = await db
    .selectFrom("usageDaily")
    .select(["day", "promptTokens", "outputTokens", "costUsd", "runs"])
    .where("day", ">=", startDay)
    .where("day", "<=", endDay)
    .execute();
  const usageByDay = new Map(usageRows.map((row) => [row.day, row]));

  const daily: AnalyticsDailyPoint[] = days.map((day) => {
    const usage = usageByDay.get(day);
    return {
      day,
      events: eventCounts.get(day) ?? 0,
      runs: Number(usage?.runs ?? 0),
      promptTokens: Number(usage?.promptTokens ?? 0),
      outputTokens: Number(usage?.outputTokens ?? 0),
      costUsd: Number(usage?.costUsd ?? 0),
    };
  });

  const eventTypeRows = await db
    .selectFrom("analyticsEvents")
    .select(["type", sql<number>`count(*)`.as("count")])
    .groupBy("type")
    .orderBy("type", "asc")
    .execute();
  const eventTypes: AnalyticsEventTypeCount[] = eventTypeRows.map((row) => ({
    type: row.type as AnalyticsEventType,
    count: Number(row.count),
  }));

  return {
    enabled,
    generatedAt: now.toISOString(),
    totals,
    daily,
    eventTypes,
    recentEvents: await listEvents(db, { limit: opts.recentLimit ?? DEFAULT_RECENT_LIMIT }),
  };
}

export async function createAnalyticsExport(
  db: Kysely<Database>,
  opts: { appVersion: string; now?: Date },
): Promise<AnalyticsExportReport> {
  const overview = await getAnalyticsOverview(db, {
    now: opts.now,
    recentLimit: EXPORT_EVENT_LIMIT,
  });
  const events = await listEvents(db, { limit: EXPORT_EVENT_LIMIT, ascending: true });
  return {
    schemaVersion: 1,
    generatedAt: overview.generatedAt,
    appVersion: opts.appVersion,
    privacy: ANALYTICS_PRIVACY_NOTE,
    enabled: overview.enabled,
    totals: overview.totals,
    daily: overview.daily,
    eventTypes: overview.eventTypes,
    events,
  };
}

export function analyticsReportToCsv(report: AnalyticsExportReport): string {
  const lines = ["day,events,runs,prompt_tokens,output_tokens,cost_usd"];
  for (const point of report.daily) {
    lines.push(
      [
        point.day,
        point.events,
        point.runs,
        point.promptTokens,
        point.outputTokens,
        point.costUsd,
      ].join(","),
    );
  }
  lines.push(
    [
      "TOTAL",
      report.totals.events,
      report.totals.runs,
      report.totals.promptTokens,
      report.totals.outputTokens,
      report.totals.costUsd,
    ].join(","),
  );
  return `${lines.join("\n")}\n`;
}
