import {
  listProjects,
  readProjectConfig,
  registerWorkspaceProject,
  removeProjectFromWorkspace,
  updateProject,
  writeProjectJsonAtomic,
} from "@ekatools/core";
import {
  createProjectRequestSchema,
  EkaError,
  patchProjectRequestSchema,
  projectConfigSchema,
} from "@ekatools/shared";
import type { Hono } from "hono";
import { validationError } from "../middleware/errors";
import type { RouteContext } from "./context";
import { formatZodIssues, parseJsonBody, requireProjectById } from "./helpers";

export function registerProjectRoutes(app: Hono, ctx: RouteContext): void {
  app.get("/api/projects", async (c) => {
    const projects = await listProjects(ctx.db);
    return c.json({ projects });
  });

  app.post("/api/projects", async (c) => {
    const body = await parseJsonBody(c, createProjectRequestSchema);
    const result = await registerWorkspaceProject(ctx.db, {
      workspaceRoot: ctx.projectRoot,
      rootPath: body.path ?? ctx.projectRoot,
      name: body.name,
      ...(body.idea !== undefined ? { idea: body.idea } : {}),
      ...(body.outputLanguage !== undefined ? { outputLanguage: body.outputLanguage } : {}),
      ...(body.template !== undefined ? { template: body.template } : {}),
    });
    return c.json(
      {
        project: result.project,
        detection: result.detection,
        config: result.config,
        template: result.template,
      },
      201,
    );
  });

  app.get("/api/projects/:id", async (c) => {
    const project = await requireProjectById(ctx, c.req.param("id"));
    const config = readProjectConfig(project.rootPath);
    return c.json({ project, config });
  });

  app.delete("/api/projects/:id", async (c) => {
    const project = await requireProjectById(ctx, c.req.param("id"));
    await removeProjectFromWorkspace(ctx.db, project.id);
    return c.body(null, 204);
  });

  app.patch("/api/projects/:id", async (c) => {
    const project = await requireProjectById(ctx, c.req.param("id"));
    const body = await parseJsonBody(c, patchProjectRequestSchema);
    const currentConfig = readProjectConfig(project.rootPath);

    const model =
      body.model !== undefined
        ? {
            planner:
              body.model.planner !== undefined ? body.model.planner : currentConfig.model.planner,
            executor:
              body.model.executor !== undefined
                ? body.model.executor
                : currentConfig.model.executor,
          }
        : currentConfig.model;

    const nextConfig = {
      ...currentConfig,
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.baseBranch !== undefined ? { baseBranch: body.baseBranch } : {}),
      ...(body.outputLanguage !== undefined ? { outputLanguage: body.outputLanguage } : {}),
      model,
    };
    const parsed = projectConfigSchema.safeParse(nextConfig);
    if (!parsed.success) {
      throw validationError("Invalid project configuration", formatZodIssues(parsed.error.issues));
    }
    writeProjectJsonAtomic(project.rootPath, parsed.data);

    const updated = await updateProject(ctx.db, project.id, {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.baseBranch !== undefined ? { baseBranch: body.baseBranch } : {}),
      ...(body.outputLanguage !== undefined
        ? {
            outputLanguage:
              body.outputLanguage === "auto" ? project.outputLanguage : body.outputLanguage,
          }
        : {}),
      ...(body.model !== undefined ? { modelDefault: model.planner ?? model.executor } : {}),
    });
    if (!updated) {
      throw new EkaError("NOT_FOUND", `Project ${project.id} not found`);
    }
    return c.json({ project: updated, config: parsed.data });
  });
}
