import {
  acquireTaskLock,
  appendRunEvent,
  createRun,
  getProjectById,
  getRunById,
  getRunExecution,
  getTaskById,
  hasQueuedRunForTask,
  listRunEvents,
  listRuns,
  listTasks,
  planTaskRerun,
  readProjectConfig,
  recordAuditEvent,
  updateRunStatus,
} from "@ekatools/core";
import {
  EkaError,
  type RerunTaskRequest,
  type RerunTaskResponse,
  type RunEvent,
  rerunTaskRequestSchema,
  startRunRequestSchema,
} from "@ekatools/shared";
import type { Hono } from "hono";
import type { ContinuousScheduler } from "../runs/scheduler";
import type { RunRegistry } from "../runs/store";
import type { RouteContext } from "./context";
import { parseJsonBody, requireProject, requireProjectById } from "./helpers";

const HEARTBEAT_MS = 15_000;
const QUEUED_POLL_MS = 250;

const TERMINAL_EVENTS = new Set(["run.finished", "run.failed", "run.cancelled"]);
const TERMINAL_RUN_STATUSES = new Set(["succeeded", "failed", "cancelled", "interrupted"]);

function noopSubscribe(): () => void {
  return () => {};
}

function isTerminalRunStatus(status: string): boolean {
  return TERMINAL_RUN_STATUSES.has(status);
}

function nextEventSeq(events: ReadonlyArray<{ seq: number }>): number {
  const last = events[events.length - 1];
  return (last?.seq ?? 0) + 1;
}

function requireTaskInContext(ctx: RouteContext, taskId: string) {
  return getTaskById(ctx.db, taskId).then(async (task) => {
    if (!task) {
      throw new EkaError("NOT_FOUND", `Task ${taskId} not found`);
    }
    const project = await getProjectById(ctx.db, task.projectId);
    if (!project) {
      throw new EkaError("NOT_FOUND", `Task ${task.id} not found`);
    }
    readProjectConfig(project.rootPath);
    return { task, project };
  });
}

const taskStartLocks = new Map<string, Promise<void>>();

async function withTaskStartLock<T>(taskId: string, fn: () => Promise<T>): Promise<T> {
  const previous = taskStartLocks.get(taskId) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.catch(() => {}).then(() => gate);
  taskStartLocks.set(taskId, tail);
  await previous.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    void tail.finally(() => {
      if (taskStartLocks.get(taskId) === tail) {
        taskStartLocks.delete(taskId);
      }
    });
  }
}

interface StartTaskRunInput {
  taskId: string;
  agent: string;
  model?: string;
  budgetTokens?: number;
  parentRunId?: string;
  attempt?: number;
}

interface StartedTaskRun {
  runId: string;
  taskId: string;
  status: string;
  attempt: number;
  parentRunId: string | null;
  eventsUrl: string;
}

async function ensureTaskNotRunning(
  ctx: RouteContext,
  registry: RunRegistry,
  taskId: string,
): Promise<void> {
  if (registry.isActiveTask(taskId) || (await hasQueuedRunForTask(ctx.db, taskId))) {
    throw new EkaError("CONFLICT_TASK_RUNNING", `Task ${taskId} already has a running run`, {
      details: { taskId },
      remediation: "Cancel the active run first or wait for it to finish.",
    });
  }
}

async function startTaskRunUnlocked(
  ctx: RouteContext,
  registry: RunRegistry,
  scheduler: ContinuousScheduler | undefined,
  input: StartTaskRunInput,
): Promise<StartedTaskRun> {
  const recordInput = {
    taskId: input.taskId,
    agent: input.agent,
    ...(input.model !== undefined ? { model: input.model } : {}),
    ...(input.budgetTokens !== undefined ? { budgetTokens: input.budgetTokens } : {}),
    queueSource: "manual" as const,
    ...(input.parentRunId !== undefined ? { parentRunId: input.parentRunId } : {}),
    ...(input.attempt !== undefined ? { attempt: input.attempt } : {}),
  };
  const run = ctx.createRunRecord
    ? await ctx.createRunRecord(recordInput)
    : await createRun(ctx.db, recordInput);
  const eventsUrl = `/api/runs/${run.id}/events`;

  if (scheduler !== undefined) {
    await scheduler.ready;
    await scheduler.tick();
    const current = await getRunById(ctx.db, run.id);
    return {
      runId: run.id,
      taskId: input.taskId,
      status: current?.status === "queued" ? "queued" : "running",
      attempt: run.attempt,
      parentRunId: run.parentRunId,
      eventsUrl,
    };
  }

  const task = await getTaskById(ctx.db, input.taskId);
  if (task) {
    const project = await getProjectById(ctx.db, task.projectId);
    if (project) {
      const config = readProjectConfig(project.rootPath);
      await acquireTaskLock(ctx.db, {
        taskId: task.id,
        owner: run.id,
        runId: run.id,
        ttlMinutes: config.execution.lockTtlMinutes,
      });
    }
  }
  await updateRunStatus(ctx.db, run.id, {
    status: "running",
    startedAt: new Date().toISOString(),
  });
  registry.start({
    runId: run.id,
    taskId: input.taskId,
    agent: input.agent,
    ...(input.model !== undefined ? { model: input.model } : {}),
    ...(input.budgetTokens !== undefined ? { budgetTokens: input.budgetTokens } : {}),
    starter: ctx.runStarter ?? (() => Promise.resolve({ status: "succeeded", exitCode: 0 })),
  });
  return {
    runId: run.id,
    taskId: input.taskId,
    status: "running",
    attempt: run.attempt,
    parentRunId: run.parentRunId,
    eventsUrl,
  };
}

async function startTaskRun(
  ctx: RouteContext,
  registry: RunRegistry,
  scheduler: ContinuousScheduler | undefined,
  input: StartTaskRunInput,
): Promise<StartedTaskRun> {
  return withTaskStartLock(input.taskId, async () => {
    await ensureTaskNotRunning(ctx, registry, input.taskId);
    return startTaskRunUnlocked(ctx, registry, scheduler, input);
  });
}

async function requireRunInContext(ctx: RouteContext, runId: string) {
  const run = await getRunById(ctx.db, runId);
  if (!run) {
    throw new EkaError("NOT_FOUND", `Run ${runId} not found`);
  }
  const { task } = await requireTaskInContext(ctx, run.taskId);
  return { run, task };
}

export function registerRunRoutes(
  app: Hono,
  ctx: RouteContext,
  registry: RunRegistry,
  scheduler?: ContinuousScheduler,
): void {
  app.post("/api/tasks/:id/run", async (c) => {
    const { task } = await requireTaskInContext(ctx, c.req.param("id"));
    const body = await parseJsonBody(c, startRunRequestSchema, { allowEmpty: true });
    const started = await startTaskRun(ctx, registry, scheduler, {
      taskId: task.id,
      agent: body.agent ?? "builtin",
      ...(body.model !== undefined ? { model: body.model } : {}),
      ...(body.budgetTokens !== undefined ? { budgetTokens: body.budgetTokens } : {}),
    });
    return c.json(
      {
        runId: started.runId,
        taskId: started.taskId,
        status: started.status,
        eventsUrl: started.eventsUrl,
      },
      202,
    );
  });

  app.post("/api/tasks/:id/rerun", async (c) => {
    const { task } = await requireTaskInContext(ctx, c.req.param("id"));
    const body: RerunTaskRequest = await parseJsonBody(c, rerunTaskRequestSchema, {
      allowEmpty: true,
    });
    const { started, plan, execution } = await withTaskStartLock(task.id, async () => {
      await ensureTaskNotRunning(ctx, registry, task.id);
      const planned = await planTaskRerun(ctx.db, task.id, body.model);
      const previousExecution = await getRunExecution(ctx.db, planned.previousRun.id);
      const selectedModel = body.model ?? planned.previousRun.model;
      const result = await startTaskRunUnlocked(ctx, registry, scheduler, {
        taskId: task.id,
        agent: planned.previousRun.agent,
        ...(selectedModel !== null ? { model: selectedModel } : {}),
        ...(previousExecution?.budgetTokens !== null &&
        previousExecution?.budgetTokens !== undefined
          ? { budgetTokens: previousExecution.budgetTokens }
          : {}),
        parentRunId: planned.previousRun.id,
        attempt: planned.nextAttempt,
      });
      return { started: result, plan: planned, execution: previousExecution };
    });
    try {
      await recordAuditEvent(ctx.db, {
        projectId: task.projectId,
        taskId: task.id,
        type: "task.rerun_requested",
        payload: {
          projectId: task.projectId,
          taskId: task.id,
          runId: started.runId,
          parentRunId: plan.previousRun.id,
          attempt: plan.nextAttempt,
          agent: plan.previousRun.agent,
          model: body.model ?? plan.previousRun.model,
          budgetTokens:
            execution?.budgetTokens !== null && execution?.budgetTokens !== undefined
              ? execution.budgetTokens
              : null,
        },
      });
    } catch {
      // Auditing failures must not block rerun creation.
    }
    const response: RerunTaskResponse = {
      runId: started.runId,
      taskId: task.id,
      attempt: started.attempt,
      parentRunId: started.parentRunId ?? plan.previousRun.id,
      status: started.status,
      eventsUrl: started.eventsUrl,
    };
    return c.json(response, 202);
  });

  app.get("/api/runs", async (c) => {
    const projectId = c.req.query("projectId");
    const project =
      projectId !== undefined
        ? await requireProjectById(ctx, projectId)
        : await requireProject(ctx);
    const taskId = c.req.query("taskId");
    const projectTasks = await listTasks(ctx.db, project.id);
    const allowedTaskIds = new Set(projectTasks.map((task) => task.id));
    const runs = await listRuns(ctx.db, { ...(taskId ? { taskId } : {}) });
    const filtered = runs.filter((run) => allowedTaskIds.has(run.taskId));
    return c.json({ runs: filtered });
  });

  app.get("/api/runs/:id", async (c) => {
    const { run } = await requireRunInContext(ctx, c.req.param("id"));
    return c.json({ run });
  });

  app.post("/api/runs/:id/cancel", async (c) => {
    const runId = c.req.param("id");
    const { run, task } = await requireRunInContext(ctx, runId);
    if (run.status === "queued") {
      const now = new Date().toISOString();
      const events = await listRunEvents(ctx.db, runId);
      await appendRunEvent(
        ctx.db,
        runId,
        {
          type: "run.cancelled",
          runId,
          seq: nextEventSeq(events),
          at: now,
          reason: "user",
        },
        now,
      );
      await updateRunStatus(ctx.db, runId, {
        status: "cancelled",
        cancelReason: "user",
        startedAt: null,
        finishedAt: now,
      });
      try {
        await recordAuditEvent(ctx.db, {
          projectId: task.projectId,
          taskId: run.taskId,
          type: "continuous.queue_cancelled",
          payload: {
            projectId: task.projectId,
            taskId: run.taskId,
            runId,
            reason: "user",
            queueSource: run.queueSource,
          },
          now,
        });
      } catch {
        // Auditing failures must not block cancellation.
      }
      scheduler?.trigger();
      return c.json({ runId, status: "cancelled" }, 202);
    }
    if (registry.isFinished(runId)) {
      throw new EkaError("CONFLICT_TASK_NOT_REVIEWABLE", `Run ${runId} is not running`, {
        details: { runId, status: run.status },
        remediation: "Only queued or running runs can be cancelled.",
      });
    }
    registry.cancel(runId);
    const updated = await updateRunStatus(ctx.db, runId, {
      status: "cancelled",
      cancelReason: "user",
      finishedAt: new Date().toISOString(),
    });
    scheduler?.trigger();
    return c.json({ runId, status: updated?.status ?? "cancelled" }, 202);
  });

  app.get("/api/runs/:id/events", async (c) => {
    const runId = c.req.param("id");
    const { run: initialRun } = await requireRunInContext(ctx, runId);
    const lastEventIdHeader = c.req.header("Last-Event-ID");
    const lastEventId = c.req.query("lastEventId") ?? lastEventIdHeader;
    const afterSeq =
      lastEventId !== undefined && lastEventId.length > 0
        ? Number.parseInt(lastEventId, 10)
        : undefined;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const encoder = new TextEncoder();
        let closed = false;
        let live = false;
        let lastSent = Number.isFinite(afterSeq) ? (afterSeq as number) : 0;
        const buffered: RunEvent[] = [];
        let unsubscribe: () => void = noopSubscribe;
        let pollTimer: ReturnType<typeof setInterval> | undefined;
        let syncing = false;
        let finish: () => void = () => {};
        const heartbeat: ReturnType<typeof setInterval> = setInterval(() => {
          if (closed) return;
          controller.enqueue(encoder.encode(": heartbeat\n\n"));
        }, HEARTBEAT_MS);

        const send = (event: RunEvent): void => {
          if (closed || event.seq <= lastSent) return;
          lastSent = event.seq;
          const frame = `event: ${event.type}\nid: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`;
          controller.enqueue(encoder.encode(frame));
          if (TERMINAL_EVENTS.has(event.type)) setTimeout(finish, 0);
        };

        const stopPolling = (): void => {
          if (pollTimer !== undefined) {
            clearInterval(pollTimer);
            pollTimer = undefined;
          }
        };

        finish = (): void => {
          if (closed) return;
          closed = true;
          clearInterval(heartbeat);
          stopPolling();
          unsubscribe();
          try {
            controller.close();
          } catch {
            // The client may have disconnected first.
          }
        };

        const replayPersisted = async (): Promise<void> => {
          const persisted = await listRunEvents(ctx.db, runId, lastSent > 0 ? lastSent : undefined);
          for (const record of persisted) send(record.event);
        };

        const attachLive = async (): Promise<boolean> => {
          if (live) return true;
          // Subscribe before replaying persisted events so an event emitted
          // between the two calls is buffered rather than lost.
          const subscription = registry.subscribe(runId, (event) => {
            if (!live) {
              buffered.push(event);
              return;
            }
            send(event);
          });
          if (subscription === null) return false;
          unsubscribe = subscription;
          await replayPersisted();
          live = true;
          for (const event of buffered.sort((a, b) => a.seq - b.seq)) send(event);
          buffered.length = 0;
          stopPolling();
          return true;
        };

        const sync = async (): Promise<void> => {
          if (closed || syncing) return;
          syncing = true;
          try {
            const attached = await attachLive();
            if (attached) return;
            await replayPersisted();
            const current = await getRunById(ctx.db, runId);
            if (!current || isTerminalRunStatus(current.status)) {
              setTimeout(finish, 0);
            }
          } catch {
            // A transient database error should not tear down a live stream;
            // the next poll retries.
          } finally {
            syncing = false;
          }
        };

        if (initialRun.status === "queued") {
          controller.enqueue(
            encoder.encode(`: snapshot ${JSON.stringify({ runId, status: "queued" })}\n\n`),
          );
        }
        c.req.raw.signal?.addEventListener("abort", finish);
        pollTimer = setInterval(() => {
          void sync();
        }, QUEUED_POLL_MS);
        void sync();
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      },
    });
  });

  app.get("/api/runs/:id/log", async (c) => {
    const runId = c.req.param("id");
    await requireRunInContext(ctx, runId);
    const events = await listRunEvents(ctx.db, runId);
    const lines: string[] = [];
    for (const record of events) {
      const event = record.event;
      if (event.type === "tool.call") {
        lines.push(`step ${event.seq} call ${event.tool}`);
      } else if (event.type === "tool.result") {
        lines.push(`step ${event.seq} ${event.tool} ${event.summary}`);
      } else if (event.type === "tool.denied") {
        lines.push(`step ${event.seq} denied ${event.tool}: ${event.reason}`);
      } else if (event.type === "run.started") {
        lines.push(`run ${runId} started agent=${event.agent}`);
      } else if (event.type === "run.finished") {
        lines.push(`run finished status=${event.status} ${event.summary}`);
      } else if (event.type === "run.failed") {
        lines.push(`run failed status=${event.status} ${event.error}`);
      } else if (event.type === "run.cancelled") {
        lines.push(`run cancelled ${event.reason ?? ""}`.trim());
      } else if (event.type === "budget.warning") {
        lines.push(`budget warning ${event.used}/${event.limit}`);
      } else if (event.type === "usage.updated") {
        lines.push(`usage prompt=${event.prompt} output=${event.output}`);
      } else if (event.type === "agent.message") {
        lines.push(event.text);
      } else if (event.type === "command.output") {
        lines.push(`[${event.stream}] ${event.chunk}`);
      }
    }
    return new Response(`${lines.join("\n")}\n`, {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": `attachment; filename="${runId}.log"`,
      },
    });
  });
}
