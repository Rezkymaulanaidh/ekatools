import { appendRunEvent, getRunById, listRunEvents, type RunEventDto } from "@ekatools/core";
import type { RunEvent } from "@ekatools/shared";
import type { RouteContext } from "../routes/context";

export type RunStarter = (input: {
  taskId: string;
  runId: string;
  agent?: string;
  model?: string;
  budgetTokens?: number;
  signal: AbortSignal;
  emit: (event: RunEvent) => void;
}) => Promise<{ status: "succeeded" | "failed" | "cancelled"; exitCode: number }>;

export interface ActiveRun {
  runId: string;
  taskId: string;
  controller: AbortController;
  subscribers: Set<(event: RunEvent) => void>;
  finished: boolean;
}

export class RunRegistry {
  private readonly active = new Map<string, ActiveRun>();
  private readonly ctx: RouteContext;

  constructor(ctx: RouteContext) {
    this.ctx = ctx;
  }

  isActiveTask(taskId: string): boolean {
    for (const run of this.active.values()) {
      if (run.taskId === taskId && !run.finished) return true;
    }
    return false;
  }

  start(input: {
    runId: string;
    taskId: string;
    agent?: string;
    model?: string;
    budgetTokens?: number;
    starter: RunStarter;
  }): ActiveRun {
    const controller = new AbortController();
    const subscribers = new Set<(event: RunEvent) => void>();
    const active: ActiveRun = {
      runId: input.runId,
      taskId: input.taskId,
      controller,
      subscribers,
      finished: false,
    };
    this.active.set(input.runId, active);

    const emit = (event: RunEvent): void => {
      void appendRunEvent(this.ctx.db, input.runId, event)
        .catch(() => {})
        .then(() => {
          for (const subscriber of subscribers) subscriber(event);
        });
    };

    void input
      .starter({
        taskId: input.taskId,
        runId: input.runId,
        ...(input.agent !== undefined ? { agent: input.agent } : {}),
        ...(input.model !== undefined ? { model: input.model } : {}),
        ...(input.budgetTokens !== undefined ? { budgetTokens: input.budgetTokens } : {}),
        signal: controller.signal,
        emit,
      })
      .then((result) => {
        active.finished = true;
        this.active.delete(input.runId);
        void result;
      })
      .catch(() => {
        active.finished = true;
        this.active.delete(input.runId);
      });

    return active;
  }

  subscribe(runId: string, subscriber: (event: RunEvent) => void): (() => void) | null {
    const run = this.active.get(runId);
    if (!run) return null;
    run.subscribers.add(subscriber);
    return () => {
      run.subscribers.delete(subscriber);
    };
  }

  cancel(runId: string): boolean {
    const run = this.active.get(runId);
    if (!run || run.finished) return false;
    run.controller.abort();
    run.finished = true;
    return true;
  }

  isFinished(runId: string): boolean {
    const run = this.active.get(runId);
    return run ? run.finished : true;
  }
}

export async function persistedEvents(
  ctx: RouteContext,
  runId: string,
  afterSeq?: number,
): Promise<RunEventDto[]> {
  const run = await getRunById(ctx.db, runId);
  if (!run) return [];
  return listRunEvents(ctx.db, runId, afterSeq);
}
