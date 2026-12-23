import {
  listTasks,
  moduleMapMermaid,
  progressSummary,
  scanModuleMap,
  taskGraphMermaid,
} from "@ekatools/core";
import { graphKindSchema, type TaskArtifact, type TaskDto } from "@ekatools/shared";
import type { Hono } from "hono";
import { validationError } from "../middleware/errors";
import type { RouteContext } from "./context";
import { requireProjectById } from "./helpers";

function toTaskArtifact(task: TaskDto): TaskArtifact {
  const priority = task.priority === 1 || task.priority === 3 ? task.priority : 2;
  return {
    id: task.id,
    title: task.title,
    description: task.description,
    dependsOn: task.dependsOn,
    requirementIds: task.requirementIds,
    acceptance: task.acceptance,
    filesHint: task.filesHint,
    priority,
    estimateRuns: task.estimateRuns,
  };
}

export function registerGraphRoutes(app: Hono, ctx: RouteContext): void {
  app.get("/api/projects/:id/graph", async (c) => {
    const project = await requireProjectById(ctx, c.req.param("id"));
    const rawKind = c.req.query("kind");
    const parsedKind = graphKindSchema.safeParse(rawKind ?? "both");
    if (!parsedKind.success) {
      throw validationError("Invalid graph kind", [
        `kind: expected task, module or both (received "${rawKind ?? ""}")`,
      ]);
    }
    const kind = parsedKind.data;
    const includeTask = kind === "task" || kind === "both";
    const includeModule = kind === "module" || kind === "both";

    const response: {
      task?: { mermaid: string; progress: ReturnType<typeof progressSummary> };
      module?: { mermaid: string; nodeCount: number; edgeCount: number; truncated: boolean };
    } = {};

    if (includeTask) {
      const tasks = await listTasks(ctx.db, project.id);
      response.task = {
        mermaid: taskGraphMermaid(tasks.map(toTaskArtifact)),
        progress: progressSummary(tasks),
      };
    }

    if (includeModule) {
      const map = await scanModuleMap(project.rootPath);
      response.module = {
        mermaid: moduleMapMermaid(map),
        nodeCount: map.nodes.length,
        edgeCount: map.edges.length,
        truncated: map.truncated,
      };
    }

    return c.json(response);
  });
}
