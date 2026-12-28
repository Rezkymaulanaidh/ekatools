import { exportPlan, recordAnalyticsEvent } from "@ekatools/core";
import { exportRequestSchema } from "@ekatools/shared";
import type { Hono } from "hono";
import type { RouteContext } from "./context";
import { parseJsonBody, requireProject, requireProjectById } from "./helpers";

export function registerExportRoutes(app: Hono, ctx: RouteContext): void {
  app.post("/api/export", async (c) => {
    const body = await parseJsonBody(c, exportRequestSchema);
    const project =
      body.projectId !== undefined
        ? await requireProjectById(ctx, body.projectId)
        : await requireProject(ctx);
    const result = await exportPlan({
      projectRoot: project.rootPath,
      db: ctx.db,
      format: body.format,
      ...(body.outDir !== undefined ? { outDir: body.outDir } : {}),
      ...(body.dryRun !== undefined ? { dryRun: body.dryRun } : {}),
      env: ctx.env,
      homeDir: ctx.homeDir,
      now: new Date(ctx.now()),
    });
    if (body.dryRun !== true) {
      await recordAnalyticsEvent(ctx.db, "export_created", { format: body.format });
    }
    return c.json(result);
  });
}
