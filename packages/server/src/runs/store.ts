import {
  appendRunEvent,
  getProjectById,
  getRunById,
  getTaskById,
  listRunEvents,
  type RunEventDto,
  readProjectConfig,
  releaseTaskLock,
  sendDesktopNotification,
  updateRunStatus,
  updateTask,
} from "@ekatools/core";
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
  cancelRequested: boolean;
  maxSeq: number;
  terminalEmitted: boolean;
  persistChain: Promise<void>;
}

const TERMINAL_EVENTS = new Set(["run.finished", "run.failed", "run.cancelled"]);

export class RunRegistry {
  private readonly active = new Map<string, ActiveRun>();
  private readonly finishListeners = new Set<(runId: string) => void>();
  private readonly ctx: RouteContext;

  constructor(ctx: RouteContext) {
    this.ctx = ctx;
  }

  activeCount(): number {
    return this.active.size;
  }

  isRunning(runId: string): boolean {
    const run = this.active.get(runId);
    return run !== undefined && !run.finished;
  }

  onRunFinished(listener: (runId: string) => void): () => void {
    this.finishListeners.add(listener);
    return () => {
      this.finishListeners.delete(listener);
    };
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
      cancelRequested: false,
      maxSeq: 0,
      terminalEmitted: false,
      persistChain: Promise.resolve(),
    };
    this.active.set(input.runId, active);

    const persistAndNotify = (event: RunEvent): Promise<void> => {
      active.maxSeq = Math.max(active.maxSeq, event.seq);
      if (TERMINAL_EVENTS.has(event.type)) active.terminalEmitted = true;
      const next = active.persistChain
        .then(() =>
          appendRunEvent(this.ctx.db, input.runId, event, new Date().toISOString()).catch(
            () => undefined,
          ),
        )
        .then(() => {
          for (const subscriber of subscribers) subscriber(event);
        });
      active.persistChain = next.catch(() => undefined);
      return active.persistChain;
    };

    const emit = (event: RunEvent): void => {
      void persistAndNotify(event);
    };

    const terminalEvent = (
      status: "succeeded" | "failed" | "cancelled",
      errorMessage?: string,
    ): RunEvent => {
      const at = new Date().toISOString();
      const seq = active.maxSeq + 1;
      if (status === "succeeded") {
        return {
          type: "run.finished",
          runId: input.runId,
          seq,
          at,
          status: "done",
          summary: "Run completed",
          diffStat: { files: 0, additions: 0, deletions: 0 },
        };
      }
      if (status === "cancelled") {
        return {
          type: "run.cancelled",
          runId: input.runId,
          seq,
          at,
          reason: "cancelled",
        };
      }
      return {
        type: "run.failed",
        runId: input.runId,
        seq,
        at,
        status: "failed",
        error: errorMessage ?? "Run failed",
      };
    };

    const settle = async (
      status: "succeeded" | "failed" | "cancelled",
      exitCode: number,
      errorMessage?: string,
    ): Promise<void> => {
      if (active.finished) return;
      active.finished = true;
      const finalStatus = active.cancelRequested && status === "succeeded" ? "cancelled" : status;
      try {
        if (!active.terminalEmitted) {
          await persistAndNotify(terminalEvent(finalStatus, errorMessage));
        }
        await active.persistChain;
        await updateRunStatus(this.ctx.db, input.runId, {
          status: finalStatus,
          exitCode: finalStatus === "succeeded" ? 0 : exitCode === 0 ? 1 : exitCode,
          ...(errorMessage !== undefined ? { error: errorMessage } : {}),
          finishedAt: new Date().toISOString(),
        }).catch(() => undefined);

        const task = await getTaskById(this.ctx.db, input.taskId).catch(() => undefined);
        if (task && task.status === "running") {
          const nextStatus =
            finalStatus === "succeeded" ? "review" : finalStatus === "failed" ? "failed" : "ready";
          await updateTask(this.ctx.db, input.taskId, { status: nextStatus }).catch(
            () => undefined,
          );
        }
      } finally {
        await releaseTaskLock(this.ctx.db, input.taskId, input.runId).catch(() => false);
        this.active.delete(input.runId);
        for (const listener of this.finishListeners) {
          try {
            listener(input.runId);
          } catch {
            // Listener failures must never break run settlement.
          }
        }
      }
      void this.notifyDesktop(input.taskId, finalStatus).catch(() => undefined);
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
      .then((result) => settle(result.status, result.exitCode))
      .catch((error: unknown) =>
        settle("failed", 1, error instanceof Error ? error.message : String(error)),
      );

    return active;
  }

  private async notifyDesktop(
    taskId: string,
    status: "succeeded" | "failed" | "cancelled",
  ): Promise<void> {
    let config: ReturnType<typeof readProjectConfig>;
    try {
      const task = await getTaskById(this.ctx.db, taskId);
      const project = task ? await getProjectById(this.ctx.db, task.projectId) : undefined;
      if (!project) return;
      config = readProjectConfig(project.rootPath);
    } catch {
      return;
    }
    if (config.notifications?.desktop !== true) return;
    const kind =
      status === "succeeded"
        ? "awaiting_review"
        : status === "failed"
          ? "run_failed"
          : "run_cancelled";
    const input = { kind, taskId } as const;
    if (this.ctx.notifyDesktop !== undefined) {
      await this.ctx.notifyDesktop(input);
      return;
    }
    await sendDesktopNotification(input, { env: this.ctx.env });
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
    if (!run || run.finished || run.cancelRequested) return false;
    run.cancelRequested = true;
    run.controller.abort();
    return true;
  }

  isFinished(runId: string): boolean {
    const run = this.active.get(runId);
    return run ? run.finished || run.cancelRequested : true;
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
