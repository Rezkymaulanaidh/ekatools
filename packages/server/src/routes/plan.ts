import { planProject } from "@ekatools/core";
import { planRequestSchema } from "@ekatools/shared";
import type { Hono } from "hono";
import type { RouteContext } from "./context";
import { parseJsonBody, requireProjectById } from "./helpers";

export function registerPlanRoutes(app: Hono, ctx: RouteContext): void {
  app.post("/api/projects/:id/plan", async (c) => {
    const project = await requireProjectById(ctx, c.req.param("id"));
    const body = await parseJsonBody(c, planRequestSchema);
    const result = await planProject({
      projectRoot: project.rootPath,
      db: ctx.db,
      ...(body.model !== undefined ? { model: body.model } : {}),
      ...(body.regenerate !== undefined ? { regenerate: body.regenerate } : {}),
      ...(body.idea !== undefined ? { idea: body.idea } : {}),
      ...(body.mode !== undefined ? { mode: body.mode } : {}),
      ...(body.prompt !== undefined ? { prompt: body.prompt } : {}),
      ...(body.longForm !== undefined ? { longForm: body.longForm } : {}),
      env: ctx.env,
      homeDir: ctx.homeDir,
      ...(ctx.llmFactory ? { llmFactory: ctx.llmFactory } : {}),
      now: ctx.now,
    });
    return c.json(result);
  });
}
