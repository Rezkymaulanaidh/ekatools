import type { AdapterInfo } from "@ekatools/core";
import { readProjectConfig, writeProjectConfig } from "@ekatools/core";
import { adapterAckRequestSchema } from "@ekatools/shared";
import type { Hono } from "hono";
import type { RouteContext } from "./context";
import { parseJsonBody, requireProjectById } from "./helpers";

export type AdapterDetector = () => Promise<AdapterInfo[]>;

export function registerAdapterRoutes(
  app: Hono,
  ctx: RouteContext,
  detector: AdapterDetector,
): void {
  app.get("/api/adapters", async (c) => {
    const detected = await detector();
    return c.json({
      adapters: detected.map((info) => ({
        id: info.id,
        binary: info.binary,
        available: info.available,
        version: info.version,
        installHint: info.installHint,
      })),
    });
  });

  app.post("/api/projects/:id/adapter-ack", async (c) => {
    const project = await requireProjectById(ctx, c.req.param("id"));
    const body = await parseJsonBody(c, adapterAckRequestSchema);
    if (!body.acknowledged) {
      return c.json({ config: readProjectConfig(project.rootPath), acknowledged: false });
    }
    const config = readProjectConfig(project.rootPath);
    writeProjectConfig(project.rootPath, { ...config, adapterIsolationAck: true });
    return c.json({ config: readProjectConfig(project.rootPath), acknowledged: true });
  });
}
