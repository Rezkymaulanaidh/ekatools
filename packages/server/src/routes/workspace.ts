import {
  approveTaskChanges,
  buildTaskBoard,
  computeTaskDiff,
  createReviewComment,
  createTaskPullRequest,
  deleteReviewComment,
  getProjectById,
  getReviewCommentById,
  getTaskById,
  listAuditEvents,
  listReviewComments,
  prepareWorkspace,
  readProjectConfig,
  rejectTaskChanges,
  requestTaskChanges,
  startTaskWorktree,
  syncReviewCommentStaleness,
  updateReviewComment,
} from "@ekatools/core";
import {
  approveTaskRequestSchema,
  createPullRequestRequestSchema,
  createReviewCommentRequestSchema,
  EkaError,
  rejectTaskRequestSchema,
  requestChangesRequestSchema,
  startTaskRequestSchema,
  updateReviewCommentRequestSchema,
  workspacePrepareRequestSchema,
} from "@ekatools/shared";
import type { Hono } from "hono";
import type { RouteContext } from "./context";
import { parseJsonBody, requireProject, requireProjectById } from "./helpers";

/** Look up a task belonging to a registered workspace project. */
async function requireTaskInContext(ctx: RouteContext, taskId: string) {
  const task = await getTaskById(ctx.db, taskId);
  if (!task) return undefined;
  const project = await getProjectById(ctx.db, task.projectId);
  if (!project) return undefined;
  readProjectConfig(project.rootPath);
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
    const project = await requireProjectById(ctx, c.req.param("id"));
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

  app.get("/api/tasks/:id/comments", async (c) => {
    const task = await requireTaskInContext(ctx, c.req.param("id"));
    if (!task) {
      throw new EkaError("NOT_FOUND", `Task ${c.req.param("id")} not found`);
    }
    const project = await getProjectById(ctx.db, task.projectId);
    if (!project) {
      throw new EkaError("NOT_FOUND", `Task ${task.id} not found`);
    }
    try {
      const diff = await computeTaskDiff({ db: ctx.db, project, task });
      const comments = await syncReviewCommentStaleness(ctx.db, task.id, diff);
      return c.json({ comments });
    } catch {
      const comments = await listReviewComments(ctx.db, task.id, { includeResolved: true });
      return c.json({ comments });
    }
  });

  app.post("/api/tasks/:id/comments", async (c) => {
    const task = await requireTaskInContext(ctx, c.req.param("id"));
    if (!task) {
      throw new EkaError("NOT_FOUND", `Task ${c.req.param("id")} not found`);
    }
    const body = await parseJsonBody(c, createReviewCommentRequestSchema);
    const comment = await createReviewComment(ctx.db, {
      taskId: task.id,
      filePath: body.filePath,
      body: body.body,
      ...(body.hunkId !== undefined ? { hunkId: body.hunkId } : {}),
      ...(body.line !== undefined ? { line: body.line } : {}),
      ...(body.author !== undefined ? { author: body.author } : {}),
    });
    return c.json({ comment }, 201);
  });

  app.patch("/api/tasks/:id/comments/:commentId", async (c) => {
    const task = await requireTaskInContext(ctx, c.req.param("id"));
    if (!task) {
      throw new EkaError("NOT_FOUND", `Task ${c.req.param("id")} not found`);
    }
    const comment = await getReviewCommentById(ctx.db, c.req.param("commentId"));
    if (!comment || comment.taskId !== task.id) {
      throw new EkaError("NOT_FOUND", `Comment ${c.req.param("commentId")} not found`);
    }
    const body = await parseJsonBody(c, updateReviewCommentRequestSchema);
    const updated = await updateReviewComment(ctx.db, comment.id, {
      ...(body.body !== undefined ? { body: body.body } : {}),
      ...(body.resolved !== undefined ? { resolved: body.resolved } : {}),
    });
    if (!updated) {
      throw new EkaError("NOT_FOUND", `Comment ${comment.id} not found`);
    }
    return c.json({ comment: updated });
  });

  app.delete("/api/tasks/:id/comments/:commentId", async (c) => {
    const task = await requireTaskInContext(ctx, c.req.param("id"));
    if (!task) {
      throw new EkaError("NOT_FOUND", `Task ${c.req.param("id")} not found`);
    }
    const comment = await getReviewCommentById(ctx.db, c.req.param("commentId"));
    if (!comment || comment.taskId !== task.id) {
      throw new EkaError("NOT_FOUND", `Comment ${c.req.param("commentId")} not found`);
    }
    await deleteReviewComment(ctx.db, comment.id);
    return c.json({ deleted: true, id: comment.id });
  });
}
