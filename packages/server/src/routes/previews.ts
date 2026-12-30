import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  createPolicy,
  detectPreviewApps,
  evaluateToolCall,
  getProjectById,
  getTaskById,
  readProjectConfig,
  resolvePreviewCommand,
} from "@ekatools/core";
import type { PreviewApp, PreviewDto, ProjectConfig } from "@ekatools/shared";
import { EkaError, listPreviewsQuerySchema, startPreviewRequestSchema } from "@ekatools/shared";
import type { Hono } from "hono";
import type { RouteContext } from "./context";
import { parseJsonBody, requireProjectById } from "./helpers";

const HEARTBEAT_MS = 15_000;

const PREVIEW_ERROR_STATUS: Record<string, number> = {
  PREVIEW_ALREADY_RUNNING: 409,
  PREVIEW_APP_REQUIRED: 409,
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
  const config = readProjectConfig(project.rootPath);
  return { task, project, config };
}

interface PreviewSelection {
  apps: PreviewApp[];
  selected: PreviewApp | undefined;
  appDir: string;
}

function resolvePreviewSelection(
  worktree: string,
  config: ProjectConfig,
  requestedAppId: string | undefined,
): PreviewSelection {
  const apps = detectPreviewApps(worktree, config.preview);
  let selected: PreviewApp | undefined;
  if (requestedAppId !== undefined) {
    selected = apps.find((app) => app.id === requestedAppId);
    if (selected === undefined) {
      throw new EkaError("VALIDATION_ERROR", `Unknown preview app: ${requestedAppId}`, {
        details: { appId: requestedAppId, appIds: apps.map((app) => app.id) },
      });
    }
  } else if (apps.length === 1) {
    selected = apps[0];
  } else if (apps.length > 1) {
    throw new EkaError(
      "PREVIEW_APP_REQUIRED",
      "Multiple preview apps were detected; choose one with appId",
      {
        httpStatus: 409,
        details: { appIds: apps.map((app) => app.id) },
        remediation: "Select an app in the preview screen and retry.",
      },
    );
  }
  const appDir = selected === undefined ? worktree : join(worktree, selected.dir);
  return { apps, selected, appDir };
}

function rethrowPreviewError(error: unknown): never {
  if (error instanceof EkaError && Object.hasOwn(PREVIEW_ERROR_STATUS, error.code)) {
    throw new EkaError(error.code, error.message, {
      httpStatus: previewErrorStatus(error.code),
      ...(error.details !== undefined ? { details: error.details } : {}),
      ...(error.remediation !== undefined ? { remediation: error.remediation } : {}),
    });
  }
  throw error;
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

  app.get("/api/projects/:id/preview/apps", async (c) => {
    const project = await requireProjectById(ctx, c.req.param("id"));
    const config = readProjectConfig(project.rootPath);
    const taskId = c.req.query("taskId");
    let worktree = project.rootPath;
    if (taskId !== undefined && taskId.length > 0) {
      const task = await getTaskById(ctx.db, taskId);
      if (!task || task.projectId !== project.id) {
        throw new EkaError("NOT_FOUND", `Task ${taskId} not found`);
      }
      if (task.worktreePath === null) {
        throw previewError(
          "PREVIEW_NO_WORKTREE",
          `Task ${task.id} has no worktree yet`,
          "Start the task with `eka task start <id>` first, then retry.",
        );
      }
      worktree = task.worktreePath;
    }
    const apps = detectPreviewApps(worktree, config.preview);
    return c.json({ apps });
  });

  app.post("/api/tasks/:id/preview/start", async (c) => {
    const { task, project, config } = await requireTaskInContext(ctx, c.req.param("id"));
    const body = await parseJsonBody(c, startPreviewRequestSchema, { allowEmpty: true });
    if (task.worktreePath === null) {
      throw previewError(
        "PREVIEW_NO_WORKTREE",
        `Task ${task.id} has no worktree yet`,
        "Start the task with `eka task start <id>` first, then retry the preview.",
      );
    }
    const selection = resolvePreviewSelection(task.worktreePath, config, body.appId);
    const commandToCheck =
      body.command ??
      selection.selected?.command ??
      effectivePreviewCommand(body.command, selection.appDir);
    if (commandToCheck !== undefined) {
      const shown = commandToCheck.join(" ");
      if (
        isDangerousPreviewCommand(commandToCheck, selection.appDir) &&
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
        previewConfig: config.preview,
        ...(selection.selected !== undefined ? { appId: selection.selected.id } : {}),
        ...(body.command !== undefined ? { command: body.command } : {}),
        ...(body.installFirst !== undefined ? { installFirst: body.installFirst } : {}),
        ...(body.envOptIn !== undefined ? { envOptIn: body.envOptIn } : {}),
      });
      return c.json({ preview }, 201);
    } catch (error) {
      rethrowPreviewError(error);
    }
  });

  app.post("/api/projects/:id/preview/start", async (c) => {
    const project = await requireProjectById(ctx, c.req.param("id"));
    const config = readProjectConfig(project.rootPath);
    const body = await parseJsonBody(c, startPreviewRequestSchema, { allowEmpty: true });
    const selection = resolvePreviewSelection(project.rootPath, config, body.appId);
    const commandToCheck =
      body.command ??
      selection.selected?.command ??
      effectivePreviewCommand(body.command, selection.appDir);
    if (commandToCheck !== undefined) {
      const shown = commandToCheck.join(" ");
      if (
        isDangerousPreviewCommand(commandToCheck, selection.appDir) &&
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
        previewConfig: config.preview,
        ...(selection.selected !== undefined ? { appId: selection.selected.id } : {}),
        ...(body.command !== undefined ? { command: body.command } : {}),
        ...(body.installFirst !== undefined ? { installFirst: body.installFirst } : {}),
        ...(body.envOptIn !== undefined ? { envOptIn: body.envOptIn } : {}),
      });
      return c.json({ preview }, 201);
    } catch (error) {
      rethrowPreviewError(error);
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
