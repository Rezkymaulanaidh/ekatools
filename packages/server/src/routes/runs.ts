import { resolve } from "node:path";
import {
  createRun,
  getProjectById,
  getRunById,
  getTaskById,
  listRunEvents,
  listRuns,
  listTasks,
  updateRunStatus,
} from "@ekatools/core";
import { EkaError, type RunEvent, startRunRequestSchema } from "@ekatools/shared";
import type { Hono } from "hono";
import type { RunRegistry } from "../runs/store";
import type { RouteContext } from "./context";
import { parseJsonBody, requireProject } from "./helpers";

const HEARTBEAT_MS = 15_000;

const TERMINAL_EVENTS = new Set(["run.finished", "run.failed", "run.cancelled"]);

function noopSubscribe(): () => void {
  return () => {};
}

function requireTaskInContext(ctx: RouteContext, taskId: string) {
  return getTaskById(ctx.db, taskId).then(async (task) => {
    if (!task) {
      throw new EkaError("NOT_FOUND", `Task ${taskId} not found`);
    }
    const project = await getProjectById(ctx.db, task.projectId);
    if (!project || resolve(project.rootPath) !== ctx.projectRoot) {
      throw new EkaError("NOT_FOUND", `Task ${task.id} not found`);
    }
    return { task, project };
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

export function registerRunRoutes(app: Hono, ctx: RouteContext, registry: RunRegistry): void {
  app.post("/api/tasks/:id/run", async (c) => {
    const { task } = await requireTaskInContext(ctx, c.req.param("id"));
    const body = await parseJsonBody(c, startRunRequestSchema, { allowEmpty: true });
    if (registry.isActiveTask(task.id)) {
      throw new EkaError("CONFLICT_TASK_RUNNING", `Task ${task.id} already has a running run`, {
        details: { taskId: task.id },
        remediation: "Cancel the active run first or wait for it to finish.",
      });
    }
    const run = ctx.createRunRecord
      ? await ctx.createRunRecord({
          taskId: task.id,
          agent: body.agent ?? "builtin",
          model: body.model,
          budgetTokens: body.budgetTokens,
        })
      : await createRun(ctx.db, {
          taskId: task.id,
          agent: body.agent ?? "builtin",
          ...(body.model !== undefined ? { model: body.model } : {}),
        });
    await updateRunStatus(ctx.db, run.id, {
      status: "running",
      startedAt: new Date().toISOString(),
    });
    registry.start({
      runId: run.id,
      taskId: task.id,
      agent: body.agent,
      model: body.model,
      budgetTokens: body.budgetTokens,
      starter: ctx.runStarter ?? (() => Promise.resolve({ status: "succeeded", exitCode: 0 })),
    });
    return c.json(
      {
        runId: run.id,
        taskId: task.id,
        status: "running",
        eventsUrl: `/api/runs/${run.id}/events`,
      },
      202,
    );
  });

  app.get("/api/runs", async (c) => {
    const project = await requireProject(ctx);
    const taskId = c.req.query("taskId");
    const projectId = c.req.query("projectId");
    if (projectId !== undefined && projectId !== project.id) {
      return c.json({ runs: [] });
    }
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
    const { run } = await requireRunInContext(ctx, runId);
    if (registry.isFinished(runId)) {
      throw new EkaError("CONFLICT_TASK_NOT_REVIEWABLE", `Run ${runId} is not running`, {
        details: { runId, status: run.status },
        remediation: "Only queued or running runs can be cancelled.",
      });
    }
    registry.cancel(runId);
    const updated = await updateRunStatus(ctx.db, runId, { status: "cancelled" });
    return c.json({ runId, status: updated?.status ?? "cancelled" }, 202);
  });

  app.get("/api/runs/:id/events", async (c) => {
    const runId = c.req.param("id");
    await requireRunInContext(ctx, runId);
    const lastEventIdHeader = c.req.header("Last-Event-ID");
    const lastEventId = c.req.query("lastEventId") ?? lastEventIdHeader;
    const afterSeq =
      lastEventId !== undefined && lastEventId.length > 0
        ? Number.parseInt(lastEventId, 10)
        : undefined;

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const encoder = new TextEncoder();
        let closed = false;
        let lastSent = Number.isFinite(afterSeq) ? (afterSeq as number) : 0;
        let live = false;
        const buffered: RunEvent[] = [];
        let finish: () => void = () => {};
        const heartbeat: ReturnType<typeof setInterval> = setInterval(() => {
          if (closed) return;
          controller.enqueue(encoder.encode(": heartbeat\n\n"));
        }, HEARTBEAT_MS);
        let unsubscribe: () => void = noopSubscribe;
        const send = (event: RunEvent): void => {
          if (closed || event.seq <= lastSent) return;
          lastSent = event.seq;
          const frame = `event: ${event.type}\nid: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`;
          controller.enqueue(encoder.encode(frame));
          if (TERMINAL_EVENTS.has(event.type)) setTimeout(finish, 0);
        };
        finish = (): void => {
          if (closed) return;
          closed = true;
          clearInterval(heartbeat);
          unsubscribe();
          try {
            controller.close();
          } catch {
            // The client may have disconnected first.
          }
        };

        // Subscribe before reading persisted events so an event emitted
        // between the two calls is buffered rather than lost.
        unsubscribe =
          registry.subscribe(runId, (event) => {
            if (!live) {
              buffered.push(event);
              return;
            }
            send(event);
          }) ?? noopSubscribe;

        const persisted = await listRunEvents(
          ctx.db,
          runId,
          Number.isFinite(afterSeq) ? afterSeq : undefined,
        );
        for (const record of persisted) send(record.event);
        live = true;
        for (const event of buffered.sort((a, b) => a.seq - b.seq)) send(event);
        buffered.length = 0;

        if (
          persisted.length > 0 &&
          TERMINAL_EVENTS.has(persisted[persisted.length - 1]?.type ?? "")
        ) {
          setTimeout(finish, 0);
        }
        c.req.raw.signal?.addEventListener("abort", finish);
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
    const { run } = await requireRunInContext(ctx, runId);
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
