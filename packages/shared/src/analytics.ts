export const ANALYTICS_EVENT_TYPES = [
  "app_open",
  "page_view",
  "theme_change",
  "project_created",
  "project_archived",
  "project_restored",
  "project_deleted",
  "backup_created",
  "backup_restored",
  "chat_session_created",
  "chat_session_archived",
  "chat_session_restored",
  "chat_session_deleted",
  "chat_message_deleted",
  "export_created",
] as const;

export type AnalyticsEventType = (typeof ANALYTICS_EVENT_TYPES)[number];

export type AnalyticsPayloadValue = string | number | boolean | null;
export type AnalyticsPayload = Record<string, AnalyticsPayloadValue>;

export interface AnalyticsSettings {
  enabled: boolean;
}

export interface AnalyticsEventDto {
  id: number;
  type: AnalyticsEventType;
  payload: AnalyticsPayload;
  createdAt: string;
}

export interface AnalyticsDailyPoint {
  day: string;
  events: number;
  runs: number;
  promptTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface AnalyticsTotals {
  projects: number;
  archivedProjects: number;
  tasks: number;
  runs: number;
  succeededRuns: number;
  failedRuns: number;
  promptTokens: number;
  outputTokens: number;
  costUsd: number;
  chatSessions: number;
  chatMessages: number;
  events: number;
}

export interface AnalyticsEventTypeCount {
  type: AnalyticsEventType;
  count: number;
}

export interface AnalyticsOverview extends AnalyticsSettings {
  generatedAt: string;
  totals: AnalyticsTotals;
  daily: AnalyticsDailyPoint[];
  eventTypes: AnalyticsEventTypeCount[];
  recentEvents: AnalyticsEventDto[];
}

export interface AnalyticsExportReport {
  schemaVersion: 1;
  generatedAt: string;
  appVersion: string;
  privacy: string;
  enabled: boolean;
  totals: AnalyticsTotals;
  daily: AnalyticsDailyPoint[];
  eventTypes: AnalyticsEventTypeCount[];
  events: AnalyticsEventDto[];
}
