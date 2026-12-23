import type { GraphKind, TaskStatus } from "@ekatools/shared";

export type InsightsTab = "task" | "module" | "progress";

export interface InsightsTabDefinition {
  id: InsightsTab;
  label: string;
}

export const INSIGHTS_TABS: readonly InsightsTabDefinition[] = [
  { id: "task", label: "Task graph" },
  { id: "module", label: "Module map" },
  { id: "progress", label: "Progress" },
];

export const STATUS_ORDER: readonly TaskStatus[] = [
  "blocked",
  "ready",
  "running",
  "review",
  "changes",
  "done",
  "failed",
  "cancelled",
  "backlog",
];

export function graphQueryPath(projectId: string, kind: GraphKind): string {
  return `/projects/${encodeURIComponent(projectId)}/graph?kind=${kind}`;
}

export function formatPercent(value: number): string {
  if (!Number.isFinite(value)) return "0%";
  const clamped = Math.min(100, Math.max(0, Math.floor(value)));
  return `${clamped}%`;
}

export function progressBarWidth(value: number): string {
  if (!Number.isFinite(value)) return "0%";
  return `${Math.min(100, Math.max(0, value))}%`;
}

export interface StatusChip {
  status: TaskStatus;
  count: number;
}

export function statusChips(counts: Record<TaskStatus, number>): StatusChip[] {
  const chips: StatusChip[] = [];
  for (const status of STATUS_ORDER) {
    const count = counts[status] ?? 0;
    if (count > 0) chips.push({ status, count });
  }
  return chips;
}

export function nextTab(current: InsightsTab, delta: number): InsightsTab {
  const index = INSIGHTS_TABS.findIndex((tab) => tab.id === current);
  const base = index === -1 ? 0 : index;
  const length = INSIGHTS_TABS.length;
  const nextIndex = (((base + delta) % length) + length) % length;
  return INSIGHTS_TABS[nextIndex]?.id ?? "task";
}
