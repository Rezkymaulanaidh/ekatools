import { SCHEMA_VERSION } from "@ekatools/shared";
import type { Hono } from "hono";
import type { RouteContext } from "./context";

export function registerHealthRoutes(app: Hono, ctx: RouteContext): void {
  app.get("/api/health", (c) => {
    return c.json({
      status: "ok",
      name: "ekatools",
      version: ctx.version,
      schemaVersion: SCHEMA_VERSION,
    });
  });
}
