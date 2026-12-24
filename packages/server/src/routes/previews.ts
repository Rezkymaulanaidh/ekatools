import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createPolicy, evaluateToolCall, getProjectById, getTaskById } from "@ekatools/core";
import type { PreviewDto } from "@ekatools/shared";
import { EkaError, listPreviewsQuerySchema, startPreviewRequestSchema } from "@ekatools/shared";
import type { Hono } from "hono";
import type { RouteContext } from "./context";
import { parseJsonBody, requireProject, requireProjectById } from "./helpers";

const HEARTBEAT_MS = 15_000;

const PREVIEW_ERROR_STATUS: Record<string, number> = {
  PREVIEW_ALREADY_RUNNING: 409,
  PREVIEW_NO_WORKTREE: 409,
  PREVIEW_LIMIT: 409,
  CONFIRMATION_REQUIRED: 409,
  PREVIEW_NO_COMMAND: 422,
  PREVIEW_INSTALL_FAILED: 422,
  PREVIEW_TIMEOUT: 504,
  PREVIEW_CRASHED: 502,
  PREVIEW_NOT_FOUND: 404,
};

function previewErrorStatus(code: string): number {
  return PREVIEW_ERROR_STATUS[code] ?? 500;
}

function previewError(code: string, message: string, remediation?: string): EkaError {
  return new EkaError(code, message, {
    ...(remediation !== undefined ? { remediation } : {}),
    httpStatus: previewErrorStatus(code),
  });
}

/**
 * A custom preview command is arbitrary code from the request body. It is
 * only started after the user has seen and confirmed the exact command.
 * Package-manager script invocations (`npm run dev`) are resolved against
 * the worktree's package.json so a malicious script body is caught too.
 */
function isDangerousPreviewCommand(command: string[], worktree: string): boolean {
  const joined = command.join(" ");
  const policy = evaluateToolCall(
    createPolicy({ policy: { allow: [], deny: [], requireConfirmation: [] } }),
    { tool: "run_command", input: { command: joined } },
  );
  if (policy.decision !== "allow") return true;
  const pm = command[0];
  if (pm === undefined || !["npm", "bun", "pnpm", "yarn"].includes(pm)) return false;
  const scriptName = command[1] === "run" ? command[2] : command[1];
  if (scriptName === undefined) return false;
  try {
    const pkg = JSON.parse(readFileSync(join(worktree, "package.json"), "utf8")) as {
      scripts?: Record<string, unknown>;
    };
    const body = pkg.scripts?.[scriptName];
    if (typeof body !== "string") return false;
    const scriptPolicy = evaluateToolCall(
      createPolicy({ policy: { allow: [], deny: [], requireConfirmation: [] } }),
      { tool: "run_command", input: { command: body } },
    );
    return scriptPolicy.decision !== "allow";
  } catch {
    return false;
  }
}

async function requireTaskInContext(ctx: RouteContext, taskId: string) {
  const task = await getTaskById(ctx.db, taskId);
  if (!task) {
    throw new EkaError("NOT_FOUND", `Task ${taskId} not found`);
  }
  const project = await getProjectById(ctx.db, task.projectId);
  if (!project || resolve(project.rootPath) !== ctx.projectRoot) {
    throw new EkaError("NOT_FOUND", `Task ${task.id} not found`);
  }
  return { task, project };
}

export function registerPreviewRoutes(app: Hono, ctx: RouteContext): void {
  const manager = ctx.previewManager;
  if (manager === undefined) {
    throw previewError(
      "INTERNAL_ERROR",
      "Preview manager is not configured",
      "Start the server through `eka open` so the preview manager is wired up.",
    );
  }

  app.post("/api/tasks/:id/preview/start", async (c) => {
    const { task } = await requireTaskInContext(ctx, c.req.param("id"));
    const body = await parseJsonBody(c, startPreviewRequestSchema, { allowEmpty: true });
    if (task.worktreePath === null) {
      throw previewError(
        "PREVIEW_NO_WORKTREE",
        `Task ${task.id} has no worktree yet`,
        "Start the task with `eka task start <id>` first, then retry the preview.",
      );
    }
    if (body.command !== undefined) {
      const shown = body.command.join(" ");
      if (
        isDangerousPreviewCommand(body.command, task.worktreePath) &&
        body.confirmCommand !== true
      ) {
        throw previewError(
          "CONFIRMATION_REQUIRED",
          `Confirm the preview command before starting: ${shown}`,
          "Retry with confirmCommand: true after verifying the command.",
        );
      }
    }
    try {
      const preview = await manager.start({
        taskId: task.id,
        worktree: task.worktreePath,
        ...(body.command !== undefined ? { command: body.command } : {}),
        ...(body.installFirst !== undefined ? { installFirst: body.installFirst } : {}),
        ...(body.envOptIn !== undefined ? { envOptIn: body.envOptIn } : {}),
      });
      return c.json({ preview }, 201);
    } catch (error) {
      if (error instanceof EkaError && Object.hasOwn(PREVIEW_ERROR_STATUS, error.code)) {
        throw previewError(error.code, error.message, error.remediation);
      }
      throw error;
    }
  });

  app.post("/api/projects/:id/preview/start", async (c) => {
    const project = await requireProjectById(ctx, c.req.param("id"));
    const body = await parseJsonBody(c, startPreviewRequestSchema, { allowEmpty: true });
    if (body.command !== undefined) {
      const shown = body.command.join(" ");
      if (
        isDangerousPreviewCommand(body.command, project.rootPath) &&
        body.confirmCommand !== true
      ) {
        throw previewError(
          "CONFIRMATION_REQUIRED",
          `Confirm the preview command before starting: ${shown}`,
          "Retry with confirmCommand: true after verifying the command.",
        );
      }
    }
    try {
      const preview = await manager.start({
        taskId: "base",
        worktree: project.rootPath,
        ...(body.command !== undefined ? { command: body.command } : {}),
        ...(body.installFirst !== undefined ? { installFirst: body.installFirst } : {}),
        ...(body.envOptIn !== undefined ? { envOptIn: body.envOptIn } : {}),
      });
      return c.json({ preview }, 201);
    } catch (error) {
      if (error instanceof EkaError && Object.hasOwn(PREVIEW_ERROR_STATUS, error.code)) {
        throw previewError(error.code, error.message, error.remediation);
      }
      throw error;
    }
  });

  app.get("/api/previews", async (c) => {
    await requireProject(ctx);
    const query = listPreviewsQuerySchema.safeParse({
      ...(c.req.query("taskId") !== undefined ? { taskId: c.req.query("taskId") } : {}),
    });
    if (!query.success) {
      throw new EkaError("VALIDATION_ERROR", "Invalid query parameters", {
        details: { issues: query.error.issues.map((issue) => issue.path.join(".")) },
      });
    }
    const previews = manager.list(query.data.taskId);
    return c.json({ previews });
  });

  app.get("/api/previews/:id", async (c) => {
    await requireProject(ctx);
    const preview = manager.get(c.req.param("id"));
    if (preview === undefined) {
      throw new EkaError("NOT_FOUND", `Preview ${c.req.param("id")} not found`);
    }
    return c.json({ preview });
  });

  app.post("/api/previews/:id/stop", async (c) => {
    await requireProject(ctx);
    const previewId = c.req.param("id");
    const existing = manager.get(previewId);
    if (existing === undefined) {
      throw new EkaError("NOT_FOUND", `Preview ${previewId} not found`);
    }
    const result = await manager.stop(previewId);
    const preview: PreviewDto = { ...existing, status: previewStatus(result.status) };
    return c.json({ preview });
  });

  app.get("/api/previews/:id/log", async (c) => {
    await requireProject(ctx);
    const previewId = c.req.param("id");
    if (manager.get(previewId) === undefined) {
      throw new EkaError("NOT_FOUND", `Preview ${previewId} not found`);
    }
    const lines = c.req.query("lines");
    const log = manager.log(previewId, lines);
    return new Response(log, {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": `attachment; filename="${previewId}.log"`,
      },
    });
  });

  app.get("/api/previews/:id/events", async (c) => {
    await requireProject(ctx);
    const previewId = c.req.param("id");
    const preview = manager.get(previewId);
    if (preview === undefined) {
      throw new EkaError("NOT_FOUND", `Preview ${previewId} not found`);
    }
    const lastEventIdHeader = c.req.header("Last-Event-ID");
    const lastEventId = c.req.query("lastEventId") ?? lastEventIdHeader;
    const since = lastEventId !== undefined && lastEventId.length > 0 ? lastEventId : undefined;

    const encoder = new TextEncoder();
    let closed = false;
    let lastStatus = preview.status;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (status: string): void => {
          if (closed) return;
          const at = new Date().toISOString();
          const id = `${previewId}:${at}`;
          controller.enqueue(
            encoder.encode(
              `event: preview.status\nid: ${id}\ndata: ${JSON.stringify({
                previewId,
                status,
                at,
              })}\n\n`,
            ),
          );
        };
        if (since === undefined) send(lastStatus);
        const heartbeat = setInterval(() => {
          if (closed) return;
          controller.enqueue(encoder.encode(": heartbeat\n\n"));
        }, HEARTBEAT_MS);
        heartbeat.unref?.();
        const poll = setInterval(() => {
          if (closed) return;
          const current = manager.get(previewId);
          const status = current?.status ?? "stopped";
          if (status !== lastStatus) {
            lastStatus = status;
            send(status);
          }
        }, 1000);
        poll.unref?.();
        const finish = (): void => {
          if (closed) return;
          closed = true;
          clearInterval(heartbeat);
          clearInterval(poll);
          try {
            controller.close();
          } catch {
            // The client may have disconnected first.
          }
        };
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
}

function previewStatus(status: string): PreviewDto["status"] {
  if (
    status === "ready" ||
    status === "starting" ||
    status === "stopping" ||
    status === "stopped"
  ) {
    return status;
  }
  return "crashed";
}
