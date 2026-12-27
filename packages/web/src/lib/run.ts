import type { RunEvent } from "@ekatools/shared";

export interface RunEventGroup {
  kind:
    | "run.started"
    | "agent.message"
    | "tool.step"
    | "command.output"
    | "usage.updated"
    | "budget.warning"
    | "terminal";
  seq: number;
  events: RunEvent[];
}

export interface RunSummary {
  prompt: number;
  output: number;
  costUsd: number | null;
  finished?: RunEvent;
}

export function formatTokens(count: number): string {
  if (count < 1000) return String(count);
  if (count < 1_000_000) {
    const thousands = count / 1000;
    return `${thousands >= 10 ? Math.round(thousands) : Math.round(thousands * 10) / 10}k`;
  }
  const millions = count / 1_000_000;
  return `${Math.round(millions * 10) / 10}m`;
}

export function budgetPercent(used: number, limit: number): number {
  if (limit <= 0) return 100;
  return Math.max(0, Math.min(100, Math.round((used / limit) * 100)));
}

const RUN_STATUS_LABELS: Record<string, string> = {
  backlog: "Backlog",
  ready: "Ready",
  queued: "Queued",
  running: "Running",
  review: "Review",
  changes: "Changes",
  done: "Done",
  blocked: "Blocked",
  failed: "Failed",
  cancelled: "Cancelled",
  interrupted: "Interrupted",
  succeeded: "Succeeded",
};

export function runStatusLabel(status: string): string {
  return RUN_STATUS_LABELS[status] ?? status;
}

export function isLiveRunStatus(status: string | null | undefined): boolean {
  return status === "queued" || status === "running";
}

export function runStatusStyle(status: string): string {
  if (status === "succeeded") {
    return "border-status-ok-border bg-status-ok-bg text-status-ok-text";
  }
  if (status === "failed" || status === "cancelled") {
    return "border-status-danger-border bg-status-danger-bg text-status-danger-text";
  }
  if (status === "interrupted") {
    return "border-status-warn-border bg-status-warn-bg text-status-warn-text";
  }
  return "border-status-info-border bg-status-info-bg text-status-info-text";
}

export function groupRunEvents(events: RunEvent[]): RunEventGroup[] {
  const groups: RunEventGroup[] = [];
  let pendingToolStep: RunEventGroup | null = null;

  for (const event of events) {
    if (event.type === "tool.call") {
      pendingToolStep = { kind: "tool.step", seq: event.seq, events: [event] };
      groups.push(pendingToolStep);
      continue;
    }
    if (event.type === "tool.result" || event.type === "tool.denied") {
      if (pendingToolStep !== null) {
        pendingToolStep.events.push(event);
      } else {
        groups.push({ kind: "tool.step", seq: event.seq, events: [event] });
      }
      continue;
    }
    pendingToolStep = null;
    if (
      event.type === "run.started" ||
      event.type === "agent.message" ||
      event.type === "command.output" ||
      event.type === "usage.updated" ||
      event.type === "budget.warning" ||
      event.type === "run.finished" ||
      event.type === "run.failed" ||
      event.type === "run.cancelled"
    ) {
      groups.push({
        kind:
          event.type === "run.finished" ||
          event.type === "run.failed" ||
          event.type === "run.cancelled"
            ? "terminal"
            : event.type,
        seq: event.seq,
        events: [event],
      });
    }
  }
  return groups;
}

export function summarizeRun(events: RunEvent[]): RunSummary {
  let prompt = 0;
  let output = 0;
  let costUsd: number | null = null;
  let finished: RunEvent | undefined;
  for (const event of events) {
    if (event.type === "usage.updated") {
      prompt += event.prompt;
      output += event.output;
      if (event.costUsd !== undefined) {
        costUsd = (costUsd ?? 0) + event.costUsd;
      }
    }
    if (
      event.type === "run.finished" ||
      event.type === "run.failed" ||
      event.type === "run.cancelled"
    ) {
      finished = event;
    }
  }
  return { prompt, output, costUsd, ...(finished ? { finished } : {}) };
}
