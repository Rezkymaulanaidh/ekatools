import { type ServerNetworkInfo, serverNetworkInfoSchema } from "@ekatools/shared";
import type { Hono } from "hono";
import type { RouteContext } from "./context";

const DEFAULT_NETWORK: ServerNetworkInfo = {
  host: "127.0.0.1",
  mode: "loopback",
  port: 4321,
  urls: [{ url: "http://127.0.0.1:4321", kind: "local" }],
};

export function registerNetworkRoutes(app: Hono, ctx: RouteContext): void {
  app.get("/api/network", (c) => {
    return c.json(serverNetworkInfoSchema.parse(ctx.network ?? DEFAULT_NETWORK));
  });
}
