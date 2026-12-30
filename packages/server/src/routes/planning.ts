import {
  createPlanningSession,
  draftPlanningPrompt,
  getPlanningSession,
  resetPlanningSession,
  sendPlanningMessage,
} from "@ekatools/core";
import {
  draftPlanningPromptRequestSchema,
  sendPlanningMessageRequestSchema,
} from "@ekatools/shared";
import type { Hono } from "hono";
import type { RouteContext } from "./context";
import { parseJsonBody, requireProjectById } from "./helpers";

function planningOptions(ctx: RouteContext, projectRoot: string) {
  return {
    projectRoot,
    db: ctx.db,
    env: ctx.env,
    homeDir: ctx.homeDir,
    ...(ctx.llmFactory ? { llmFactory: ctx.llmFactory } : {}),
    now: ctx.now,
  };
}

export function registerPlanningRoutes(app: Hono, ctx: RouteContext): void {
  app.get("/api/projects/:id/planning", async (c) => {
    const project = await requireProjectById(ctx, c.req.param("id"));
    const session = await getPlanningSession(planningOptions(ctx, project.rootPath));
    return c.json({ session });
  });

  app.post("/api/projects/:id/planning", async (c) => {
    const project = await requireProjectById(ctx, c.req.param("id"));
    const session = await createPlanningSession(planningOptions(ctx, project.rootPath));
    return c.json({ session }, 201);
  });

  app.post("/api/projects/:id/planning/messages", async (c) => {
    const project = await requireProjectById(ctx, c.req.param("id"));
    const body = await parseJsonBody(c, sendPlanningMessageRequestSchema);
    const result = await sendPlanningMessage(planningOptions(ctx, project.rootPath), {
      content: body.content,
    });
    return c.json({ session: result.session, message: result.message });
  });

  app.post("/api/projects/:id/planning/draft-prompt", async (c) => {
    const project = await requireProjectById(ctx, c.req.param("id"));
    const body = await parseJsonBody(c, draftPlanningPromptRequestSchema, { allowEmpty: true });
    const result = await draftPlanningPrompt(planningOptions(ctx, project.rootPath), {
      ...(body.instruction !== undefined ? { instruction: body.instruction } : {}),
    });
    return c.json({ session: result.session, prompt: result.prompt });
  });

  app.delete("/api/projects/:id/planning", async (c) => {
    const project = await requireProjectById(ctx, c.req.param("id"));
    const result = await resetPlanningSession(planningOptions(ctx, project.rootPath));
    return c.json(result);
  });
}
