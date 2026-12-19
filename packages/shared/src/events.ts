import type { TaskStatus } from "./types";

export interface DiffStat {
  files: number;
  additions: number;
  deletions: number;
}

interface RunEventBase {
  runId: string;
  seq: number;
  at: string;
}

export type RunEvent =
  | (RunEventBase & { type: "run.started"; agent: string; model?: string })
  | (RunEventBase & { type: "agent.message"; text: string })
  | (RunEventBase & { type: "tool.call"; tool: string; input: unknown })
  | (RunEventBase & {
      type: "tool.result";
      tool: string;
      ok: boolean;
      summary: string;
      output?: string;
    })
  | (RunEventBase & { type: "tool.denied"; tool: string; reason: string })
  | (RunEventBase & { type: "command.output"; stream: "stdout" | "stderr"; chunk: string })
  | (RunEventBase & {
      type: "usage.updated";
      prompt: number;
      output: number;
      costUsd?: number;
    })
  | (RunEventBase & { type: "budget.warning"; used: number; limit: number })
  | (RunEventBase & {
      type: "run.finished";
      status: TaskStatus;
      summary: string;
      diffStat: DiffStat;
    })
  | (RunEventBase & { type: "run.failed"; status: TaskStatus; error: string })
  | (RunEventBase & { type: "run.cancelled"; reason?: string });

export type RunEventType = RunEvent["type"];

export const SSE_EVENT_TYPES: readonly RunEventType[] = [
  "run.started",
  "agent.message",
  "tool.call",
  "tool.result",
  "tool.denied",
  "command.output",
  "usage.updated",
  "budget.warning",
  "run.finished",
  "run.failed",
  "run.cancelled",
];
