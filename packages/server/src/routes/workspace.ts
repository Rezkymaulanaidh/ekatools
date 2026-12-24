import { resolve } from "node:path";
import {
  approveTaskChanges,
  buildTaskBoard,
  computeTaskDiff,
  createTaskPullRequest,
  getProjectById,
  getTaskById,
  listAuditEvents,
  prepareWorkspace,
  rejectTaskChanges,
  requestTaskChanges,
  startTaskWorktree,
} from "@ekatools/core";
import {
  approveTaskRequestSchema,
  createPullRequestRequestSchema,
  EkaError,
  rejectTaskRequestSchema,
  requestChangesRequestSchema,
  startTaskRequestSchema,
  workspacePrepareRequestSchema,
} from "@ekatools/shared";
import type { Hono } from "hono";
import type { RouteContext } from "./context";
import { parseJsonBody, requireProject } from "./helpers";

/** Look up a task, verifying it belongs to the project at `ctx.projectRoot` (same pattern as tasks PATCH). */
async function requireTaskInContext(ctx: RouteContext, taskId: string) {
  const task = await getTaskById(ctx.db, taskId);
  if (!task) return undefined;
  const project = await getProjectById(ctx.db, task.projectId);
  if (!project || resolve(project.rootPath) !== ctx.projectRoot) return undefined;
  return task;
}

export function registerWorkspaceRoutes(app: Hono, ctx: RouteContext): void {
  app.post("/api/workspace/prepare", async (c) => {
    const project = await requireProject(ctx);
    const body = await parseJsonBody(c, workspacePrepareRequestSchema, { allowEmpty: true });
    const workspace = await prepareWorkspace({
      db: ctx.db,
      project,
      ...(body.base !== undefined ? { base: body.base } : {}),
    });
    return c.json({ workspace });
  });

  app.get("/api/projects/:id/board", async (c) => {
    const project = await getProjectById(ctx.db, c.req.param("id"));
    if (!project || resolve(project.rootPath) !== ctx.projectRoot) {
      throw new EkaError("NOT_FOUND", `Project ${c.req.param("id")} not found`, {
        remediation: "List projects with GET /api/projects.",
      });
    }
    const board = await buildTaskBoard(ctx.db, project.id);
    return c.json(board);
  });

  app.post("/api/tasks/:id/start", async (c) => {
    const task = await requireTaskInContext(ctx, c.req.param("id"));
    if (!task) {
      throw new EkaError("NOT_FOUND", `Task ${c.req.param("id")} not found`);
    }
    const project = await getProjectById(ctx.db, task.projectId);
    if (!project) {
      throw new EkaError("NOT_FOUND", `Task ${task.id} not found`);
    }
    const body = await parseJsonBody(c, startTaskRequestSchema, { allowEmpty: true });
    const result = await startTaskWorktree({
      db: ctx.db,
      project,
      task,
      ...(body.base !== undefined ? { base: body.base } : {}),
    });
    return c.json(result, 201);
  });

  app.get("/api/tasks/:id/diff", async (c) => {
    const task = await requireTaskInContext(ctx, c.req.param("id"));
    if (!task) {
      throw new EkaError("NOT_FOUND", `Task ${c.req.param("id")} not found`);
    }
    const project = await getProjectById(ctx.db, task.projectId);
    if (!project) {
      throw new EkaError("NOT_FOUND", `Task ${task.id} not found`);
    }
    const diff = await computeTaskDiff({ db: ctx.db, project, task });
    return c.json(diff);
  });

  app.post("/api/tasks/:id/approve", async (c) => {
    const task = await requireTaskInContext(ctx, c.req.param("id"));
    if (!task) {
      throw new EkaError("NOT_FOUND", `Task ${c.req.param("id")} not found`);
    }
    const project = await getProjectById(ctx.db, task.projectId);
    if (!project) {
      throw new EkaError("NOT_FOUND", `Task ${task.id} not found`);
    }
    const body = await parseJsonBody(c, approveTaskRequestSchema, { allowEmpty: true });
    const response = await approveTaskChanges({
      db: ctx.db,
      project,
      taskId: task.id,
      request: body,
    });
    return c.json(response, 200);
  });

  app.post("/api/tasks/:id/pull-request", async (c) => {
    const task = await requireTaskInContext(ctx, c.req.param("id"));
    if (!task) {
      throw new EkaError("NOT_FOUND", `Task ${c.req.param("id")} not found`);
    }
    const project = await getProjectById(ctx.db, task.projectId);
    if (!project) {
      throw new EkaError("NOT_FOUND", `Task ${task.id} not found`);
    }
    const body = await parseJsonBody(c, createPullRequestRequestSchema);
    if (body.confirm !== true) {
      throw new EkaError(
        "CONFIRMATION_REQUIRED",
        "Creating a pull request pushes the task branch and requires confirmation",
        {
          details: { taskId: task.id },
          remediation: "Review the task branch and repository, then resend with confirm: true.",
          httpStatus: 409,
        },
      );
    }
    const pullRequest = await createTaskPullRequest({
      db: ctx.db,
      project,
      taskId: task.id,
      request: body,
    });
    return c.json({ pullRequest }, 200);
  });

  app.post("/api/tasks/:id/reject", async (c) => {
    const task = await requireTaskInContext(ctx, c.req.param("id"));
    if (!task) {
      throw new EkaError("NOT_FOUND", `Task ${c.req.param("id")} not found`);
    }
    const project = await getProjectById(ctx.db, task.projectId);
    if (!project) {
      throw new EkaError("NOT_FOUND", `Task ${task.id} not found`);
    }
    const body = await parseJsonBody(c, rejectTaskRequestSchema, { allowEmpty: true });
    const response = await rejectTaskChanges({
      db: ctx.db,
      project,
      taskId: task.id,
      request: body,
    });
    return c.json(response);
  });

  app.post("/api/tasks/:id/request-changes", async (c) => {
    const task = await requireTaskInContext(ctx, c.req.param("id"));
    if (!task) {
      throw new EkaError("NOT_FOUND", `Task ${c.req.param("id")} not found`);
    }
    const project = await getProjectById(ctx.db, task.projectId);
    if (!project) {
      throw new EkaError("NOT_FOUND", `Task ${task.id} not found`);
    }
    const body = await parseJsonBody(c, requestChangesRequestSchema);
    const response = await requestTaskChanges({
      db: ctx.db,
      project,
      taskId: task.id,
      request: body,
    });
    return c.json(response);
  });

  app.get("/api/tasks/:id/audit", async (c) => {
    const task = await requireTaskInContext(ctx, c.req.param("id"));
    if (!task) {
      throw new EkaError("NOT_FOUND", `Task ${c.req.param("id")} not found`);
    }
    const events = await listAuditEvents(ctx.db, task.projectId, task.id);
    return c.json({ events });
  });
}
