import {
  archiveProject,
  createProjectBackup,
  enrichProjectDto,
  listArchivedProjects,
  listProjectBackups,
  listProjects,
  readDesignFile,
  readProjectConfig,
  recordAnalyticsEvent,
  registerWorkspaceProject,
  removeDesignFile,
  removeProjectFromWorkspace,
  restoreProject,
  restoreProjectBackup,
  updateProject,
  writeDesignFile,
  writeProjectJsonAtomic,
} from "@ekatools/core";
import {
  createProjectRequestSchema,
  designInputSchema,
  EkaError,
  patchProjectRequestSchema,
  projectConfigSchema,
  restoreProjectBackupRequestSchema,
} from "@ekatools/shared";
import type { Hono } from "hono";
import { validationError } from "../middleware/errors";
import type { RouteContext } from "./context";
import { formatZodIssues, parseJsonBody, requireProjectById } from "./helpers";

export function registerProjectRoutes(app: Hono, ctx: RouteContext): void {
  app.get("/api/projects", async (c) => {
    const archived = c.req.query("archived") === "true";
    const projects = archived ? await listArchivedProjects(ctx.db) : await listProjects(ctx.db);
    return c.json({ projects: projects.map(enrichProjectDto) });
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
      ...(body.category !== undefined ? { category: body.category } : {}),
      ...(body.tags !== undefined ? { tags: body.tags } : {}),
      ...(body.design !== undefined ? { design: body.design } : {}),
    });
    await recordAnalyticsEvent(ctx.db, "project_created", {
      template: body.template ?? "blank",
    });
    return c.json(
      {
        project: enrichProjectDto(result.project),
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
    return c.json({ project: enrichProjectDto(project), config });
  });

  app.get("/api/projects/:id/design", async (c) => {
    const project = await requireProjectById(ctx, c.req.param("id"));
    return c.json(readDesignFile(project.rootPath));
  });

  app.put("/api/projects/:id/design", async (c) => {
    const project = await requireProjectById(ctx, c.req.param("id"));
    const body = await parseJsonBody(c, designInputSchema);
    return c.json(writeDesignFile(project.rootPath, body));
  });

  app.delete("/api/projects/:id/design", async (c) => {
    const project = await requireProjectById(ctx, c.req.param("id"));
    return c.json(removeDesignFile(project.rootPath));
  });

  app.delete("/api/projects/:id", async (c) => {
    const project = await requireProjectById(ctx, c.req.param("id"));
    await removeProjectFromWorkspace(ctx.db, project.id);
    await recordAnalyticsEvent(ctx.db, "project_deleted");
    return c.body(null, 204);
  });

  app.post("/api/projects/:id/archive", async (c) => {
    const project = await requireProjectById(ctx, c.req.param("id"));
    const archived = await archiveProject(ctx.db, project.id);
    if (!archived) {
      throw new EkaError("NOT_FOUND", `Project ${project.id} not found`);
    }
    await recordAnalyticsEvent(ctx.db, "project_archived");
    return c.json({ project: enrichProjectDto(archived) });
  });

  app.post("/api/projects/:id/restore", async (c) => {
    const project = await requireProjectById(ctx, c.req.param("id"));
    const restored = await restoreProject(ctx.db, project.id);
    if (!restored) {
      throw new EkaError("NOT_FOUND", `Project ${project.id} not found`);
    }
    await recordAnalyticsEvent(ctx.db, "project_restored");
    return c.json({ project: enrichProjectDto(restored) });
  });

  app.post("/api/projects/:id/backup", async (c) => {
    const project = await requireProjectById(ctx, c.req.param("id"));
    const backup = await createProjectBackup({
      workspaceRoot: ctx.projectRoot,
      project,
    });
    await recordAnalyticsEvent(ctx.db, "backup_created");
    return c.json({ backup }, 201);
  });

  app.get("/api/backups", async (c) => {
    const projectId = c.req.query("projectId");
    const backups = await listProjectBackups(ctx.projectRoot);
    return c.json({
      backups: projectId ? backups.filter((backup) => backup.projectId === projectId) : backups,
    });
  });

  app.post("/api/backups/:id/restore", async (c) => {
    const body = await parseJsonBody(c, restoreProjectBackupRequestSchema, { allowEmpty: true });
    const restored = await restoreProjectBackup({
      workspaceRoot: ctx.projectRoot,
      backupId: c.req.param("id"),
      ...(body.targetPath !== undefined ? { targetPath: body.targetPath } : {}),
    });
    await recordAnalyticsEvent(ctx.db, "backup_restored");
    return c.json(restored, 201);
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
      ...(body.category !== undefined ? { category: body.category } : {}),
      ...(body.tags !== undefined ? { tags: body.tags } : {}),
      ...(body.liveScreen !== undefined
        ? { liveScreen: { ...currentConfig.liveScreen, ...body.liveScreen } }
        : {}),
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
    return c.json({ project: enrichProjectDto(updated), config: parsed.data });
  });
}
