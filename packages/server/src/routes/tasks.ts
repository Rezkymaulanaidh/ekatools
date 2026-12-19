import { resolve } from "node:path";
import {
  createTask,
  getArtifactByKind,
  getProjectById,
  getTaskById,
  listTasks,
  updateTask,
  validateTaskGraph,
} from "@ekatools/core";
import {
  createTaskRequestSchema,
  EkaError,
  prdSchema,
  type TaskArtifact,
  type TaskDto,
  updateTaskRequestSchema,
} from "@ekatools/shared";
import type { Hono } from "hono";
import { validationError } from "../middleware/errors";
import type { RouteContext } from "./context";
import { formatZodIssues, parseJsonBody, requireProjectById } from "./helpers";

function nextTaskId(tasks: TaskDto[]): string {
  let max = 0;
  for (const task of tasks) {
    const match = /^T-(\d+)$/.exec(task.id);
    if (!match) continue;
    const numeric = Number.parseInt(match[1] ?? "0", 10);
    if (Number.isFinite(numeric) && numeric > max) max = numeric;
  }
  return `T-${String(max + 1).padStart(2, "0")}`;
}

async function knownRequirementIds(ctx: RouteContext, projectId: string): Promise<string[]> {
  const artifact = await getArtifactByKind(ctx.db, projectId, "prd");
  if (!artifact) return [];
  const parsed = prdSchema.safeParse(artifact.content);
  if (!parsed.success) {
    throw validationError("Stored PRD artifact is invalid", formatZodIssues(parsed.error.issues));
  }
  return parsed.data.requirements.map((requirement) => requirement.id);
}

function toTaskArtifact(
  task: TaskDto,
  overrides: { dependsOn?: string[]; requirementIds?: string[] } = {},
): TaskArtifact {
  const priority = task.priority === 1 || task.priority === 3 ? task.priority : 2;
  return {
    id: task.id,
    title: task.title,
    description: task.description,
    dependsOn: overrides.dependsOn ?? task.dependsOn,
    requirementIds: overrides.requirementIds ?? task.requirementIds,
    acceptance: task.acceptance,
    filesHint: task.filesHint,
    priority,
    estimateRuns: task.estimateRuns,
  };
}

export function registerTaskRoutes(app: Hono, ctx: RouteContext): void {
  app.get("/api/projects/:id/tasks", async (c) => {
    const project = await requireProjectById(ctx, c.req.param("id"));
    const tasks = await listTasks(ctx.db, project.id);
    return c.json({ tasks });
  });

  app.post("/api/projects/:id/tasks", async (c) => {
    const project = await requireProjectById(ctx, c.req.param("id"));
    const body = await parseJsonBody(c, createTaskRequestSchema);
    const existing = await listTasks(ctx.db, project.id);
    const existingIds = new Set(existing.map((task) => task.id));
    const unknownDependencies = body.dependsOn.filter((id) => !existingIds.has(id));
    if (unknownDependencies.length > 0) {
      throw validationError(
        "Invalid task dependencies",
        unknownDependencies.map((id) => `dependsOn: unknown task ${id}`),
      );
    }
    const requirementIds = await knownRequirementIds(ctx, project.id);
    const knownRequirements = new Set(requirementIds);
    const unknownRequirements = body.requirementIds.filter((id) => !knownRequirements.has(id));
    if (unknownRequirements.length > 0) {
      throw validationError(
        "Invalid task requirements",
        unknownRequirements.map((id) => `requirementIds: unknown requirement ${id}`),
      );
    }

    const task = await createTask(ctx.db, project.id, {
      id: nextTaskId(existing),
      title: body.title,
      description: body.description,
      acceptance: body.acceptance,
      priority: body.priority,
      estimateRuns: body.estimateRuns,
      requirementIds: body.requirementIds,
      filesHint: body.filesHint,
      dependsOn: body.dependsOn,
    });
    return c.json({ task }, 201);
  });

  app.patch("/api/tasks/:id", async (c) => {
    const existing = await getTaskById(ctx.db, c.req.param("id"));
    if (!existing) {
      throw new EkaError("NOT_FOUND", `Task ${c.req.param("id")} not found`);
    }
    const project = await getProjectById(ctx.db, existing.projectId);
    if (!project || resolve(project.rootPath) !== ctx.projectRoot) {
      throw new EkaError("NOT_FOUND", `Task ${existing.id} not found`);
    }
    const body = await parseJsonBody(c, updateTaskRequestSchema);

    if (body.dependsOn !== undefined || body.requirementIds !== undefined) {
      const allTasks = await listTasks(ctx.db, project.id);
      const requirementIds = await knownRequirementIds(ctx, project.id);
      const candidate = allTasks.map((task) =>
        task.id === existing.id
          ? toTaskArtifact(task, {
              ...(body.dependsOn !== undefined ? { dependsOn: body.dependsOn } : {}),
              ...(body.requirementIds !== undefined ? { requirementIds: body.requirementIds } : {}),
            })
          : toTaskArtifact(task),
      );
      const issues = validateTaskGraph(candidate, requirementIds);
      if (issues.length > 0) {
        throw validationError(
          "Invalid task graph",
          issues.map((issue) => issue.message),
        );
      }
    }

    const updated = await updateTask(ctx.db, existing.id, body);
    if (!updated) {
      throw new EkaError("NOT_FOUND", `Task ${existing.id} not found`);
    }
    return c.json({ task: updated });
  });
}
