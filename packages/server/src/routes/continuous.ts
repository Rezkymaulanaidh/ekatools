import type { Hono } from "hono";
import type { ContinuousScheduler } from "../runs/scheduler";

export function registerContinuousRoutes(app: Hono, scheduler: ContinuousScheduler): void {
  app.get("/api/projects/:id/continuous", async (c) => {
    const status = await scheduler.status(c.req.param("id"));
    return c.json({ status });
  });

  app.post("/api/projects/:id/continuous/start", async (c) => {
    const status = await scheduler.startProject(c.req.param("id"));
    return c.json({ status });
  });

  app.post("/api/projects/:id/continuous/pause", async (c) => {
    const status = await scheduler.pauseProject(c.req.param("id"));
    return c.json({ status });
  });

  app.post("/api/projects/:id/continuous/resume", async (c) => {
    const status = await scheduler.resumeProject(c.req.param("id"));
    return c.json({ status });
  });

  app.post("/api/projects/:id/continuous/stop", async (c) => {
    const status = await scheduler.stopProject(c.req.param("id"));
    return c.json({ status });
  });
}
