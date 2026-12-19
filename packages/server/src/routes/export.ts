import { exportPlan } from "@ekatools/core";
import { exportRequestSchema } from "@ekatools/shared";
import type { Hono } from "hono";
import type { RouteContext } from "./context";
import { parseJsonBody } from "./helpers";

export function registerExportRoutes(app: Hono, ctx: RouteContext): void {
  app.post("/api/export", async (c) => {
    const body = await parseJsonBody(c, exportRequestSchema);
    const result = await exportPlan({
      projectRoot: ctx.projectRoot,
      format: body.format,
      ...(body.outDir !== undefined ? { outDir: body.outDir } : {}),
      ...(body.dryRun !== undefined ? { dryRun: body.dryRun } : {}),
      env: ctx.env,
      homeDir: ctx.homeDir,
      now: new Date(ctx.now()),
    });
    return c.json(result);
  });
}
