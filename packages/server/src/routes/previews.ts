import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  createPolicy,
  evaluateToolCall,
  getProjectById,
  getTaskById,
  readProjectConfig,
  resolvePreviewCommand,
} from "@ekatools/core";
import type { PreviewDto } from "@ekatools/shared";
import { EkaError, listPreviewsQuerySchema, startPreviewRequestSchema } from "@ekatools/shared";
import type { Hono } from "hono";
import type { RouteContext } from "./context";
import { parseJsonBody, requireProjectById } from "./helpers";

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
function isDangerousCommandString(command: string): boolean {
  const policy = evaluateToolCall(
    createPolicy({ policy: { allow: [], deny: [], requireConfirmation: [] } }),
    { tool: "run_command", input: { command } },
  );
  return policy.decision !== "allow";
}

function isDangerousPreviewCommand(command: string[], worktree: string): boolean {
  if (isDangerousCommandString(command.join(" "))) return true;
  const pmEntry = command[0];
  if (pmEntry === undefined) return false;
  const pm = basename(pmEntry);
  if (!["npm", "bun", "pnpm", "yarn"].includes(pm)) return false;
  const scriptNames = new Set(
    command
      .slice(1)
      .filter((argument) => !argument.startsWith("-"))
      .filter((argument) => argument !== "run" && argument !== "run-script"),
  );
  if (scriptNames.size === 0) return false;
  try {
    const pkg = JSON.parse(readFileSync(join(worktree, "package.json"), "utf8")) as {
      scripts?: Record<string, unknown>;
    };
    for (const scriptName of scriptNames) {
      for (const name of [`pre${scriptName}`, scriptName, `post${scriptName}`]) {
        const body = pkg.scripts?.[name];
        if (typeof body !== "string" || body.trim().length === 0) continue;
        if (isDangerousCommandString(body)) return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

function effectivePreviewCommand(
  command: string[] | undefined,
  worktree: string,
): string[] | undefined {
  if (command !== undefined) return command;
  try {
    return resolvePreviewCommand(worktree, null).command;
  } catch {
    return undefined;
  }
}

async function requireTaskInContext(ctx: RouteContext, taskId: string) {
  const task = await getTaskById(ctx.db, taskId);
  if (!task) {
    throw new EkaError("NOT_FOUND", `Task ${taskId} not found`);
  }
  const project = await getProjectById(ctx.db, task.projectId);
  if (!project) {
    throw new EkaError("NOT_FOUND", `Task ${task.id} not found`);
  }
  readProjectConfig(project.rootPath);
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
    const { task, project } = await requireTaskInContext(ctx, c.req.param("id"));
    const body = await parseJsonBody(c, startPreviewRequestSchema, { allowEmpty: true });
    if (task.worktreePath === null) {
      throw previewError(
        "PREVIEW_NO_WORKTREE",
        `Task ${task.id} has no worktree yet`,
        "Start the task with `eka task start <id>` first, then retry the preview.",
      );
    }
    const commandToCheck = effectivePreviewCommand(body.command, task.worktreePath);
    if (commandToCheck !== undefined) {
      const shown = commandToCheck.join(" ");
      if (
        isDangerousPreviewCommand(commandToCheck, task.worktreePath) &&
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
        projectRoot: project.rootPath,
        projectId: project.id,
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
    const commandToCheck = effectivePreviewCommand(body.command, project.rootPath);
    if (commandToCheck !== undefined) {
      const shown = commandToCheck.join(" ");
      if (
        isDangerousPreviewCommand(commandToCheck, project.rootPath) &&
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
        projectRoot: project.rootPath,
        projectId: project.id,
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
    const preview = manager.get(c.req.param("id"));
    if (preview === undefined) {
      throw new EkaError("NOT_FOUND", `Preview ${c.req.param("id")} not found`);
    }
    return c.json({ preview });
  });

  app.post("/api/previews/:id/stop", async (c) => {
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
        let heartbeat: ReturnType<typeof setInterval> | undefined;
        let poll: ReturnType<typeof setInterval> | undefined;
        const finish = (): void => {
          if (closed) return;
          closed = true;
          if (heartbeat !== undefined) clearInterval(heartbeat);
          if (poll !== undefined) clearInterval(poll);
          try {
            controller.close();
          } catch {
            // The client may have disconnected first.
          }
        };
        const enqueue = (chunk: string): boolean => {
          if (closed) return false;
          try {
            controller.enqueue(encoder.encode(chunk));
            return true;
          } catch {
            finish();
            return false;
          }
        };
        const send = (status: string): void => {
          const at = new Date().toISOString();
          const id = `${previewId}:${at}`;
          enqueue(
            `event: preview.status\nid: ${id}\ndata: ${JSON.stringify({
              previewId,
              status,
              at,
            })}\n\n`,
          );
        };
        if (since === undefined) send(lastStatus);
        heartbeat = setInterval(() => {
          enqueue(": heartbeat\n\n");
        }, HEARTBEAT_MS);
        heartbeat.unref?.();
        poll = setInterval(() => {
          if (closed) return;
          const current = manager.get(previewId);
          const status = current?.status ?? "stopped";
          if (status !== lastStatus) {
            lastStatus = status;
            send(status);
          }
        }, 1000);
        poll.unref?.();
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
