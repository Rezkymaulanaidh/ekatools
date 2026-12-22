import type { RunEvent, RunStatus } from "@ekatools/shared";
import pc from "picocolors";

export function formatRunEventHuman(event: RunEvent): string | null {
  switch (event.type) {
    case "run.started":
      return `run started agent=${event.agent}${event.model ? ` model=${event.model}` : ""}`;
    case "agent.message":
      return event.text;
    case "tool.call":
      return `tool.call → ${describeToolInput(event)}`;
    case "tool.result":
      return `${event.tool} ${event.ok ? pc.green("ok") : pc.red("failed")} ${event.summary}`;
    case "tool.denied":
      return `${pc.red("denied")} ${event.tool}: ${event.reason}`;
    case "command.output":
      return `[${event.stream}] ${event.chunk}`;
    case "usage.updated":
      return `usage prompt=${event.prompt} output=${event.output}${event.costUsd !== undefined ? ` cost=$${event.costUsd.toFixed(4)}` : ""}`;
    case "budget.warning":
      return `budget warning ${event.used}/${event.limit}`;
    case "run.finished":
      return `run finished status=${event.status} ${event.summary}`;
    case "run.failed":
      return `run failed status=${event.status} ${event.error}`;
    case "run.cancelled":
      return `run cancelled${event.reason ? ` ${event.reason}` : ""}`;
    default:
      return null;
  }
}

function describeToolInput(event: Extract<RunEvent, { type: "tool.call" }>): string {
  const input = event.input;
  if (typeof input === "object" && input !== null) {
    const record = input as Record<string, unknown>;
    const parts = Object.entries(record)
      .filter(([, value]) => typeof value === "string" || typeof value === "number")
      .map(([key, value]) => `${key}=${String(value)}`);
    if (parts.length > 0) return `${event.tool} ${parts.join(" ")}`;
  }
  return event.tool;
}

export function runExitCode(status: RunStatus | string): number {
  if (status === "succeeded") return 0;
  return 1;
}

export function formatRunsTable(runs: RunTableRow[]): string {
  const header = ["ID", "TASK", "AGENT", "STATUS", "STEPS", "TOKENS", "FINISHED"];
  const rows = runs.map((run) => [
    run.id,
    run.taskId,
    run.agent,
    run.status,
    String(run.steps),
    String(run.promptTokens + run.outputTokens),
    run.finishedAt ?? "-",
  ]);
  return formatTable(header, rows);
}

export interface RunTableRow {
  id: string;
  taskId: string;
  agent: string;
  status: string;
  steps: number;
  promptTokens: number;
  outputTokens: number;
  finishedAt: string | null;
}

function formatTable(header: string[], rows: string[][]): string {
  const widths = header.map((column, index) =>
    Math.max(column.length, ...rows.map((row) => row[index]?.length ?? 0)),
  );
  const line = (cells: string[]): string =>
    cells
      .map((cell, index) => (cell ?? "").padEnd(widths[index] ?? 0))
      .join("  ")
      .trimEnd();
  const lines = [line(header), widths.map((width) => "-".repeat(width)).join("  ")];
  for (const row of rows) lines.push(line(row));
  return lines.join("\n");
}
