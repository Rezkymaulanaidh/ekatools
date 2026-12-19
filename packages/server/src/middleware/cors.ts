import { EkaError } from "@ekatools/shared";
import type { MiddlewareHandler } from "hono";

const LOOPBACK_HOSTNAMES: ReadonlySet<string> = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

export const CORS_ALLOW_HEADERS = "Authorization, Content-Type, X-EKA-CSRF";
export const CORS_ALLOW_METHODS = "GET,POST,PUT,PATCH,DELETE,OPTIONS";

export function isLoopbackOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    return LOOPBACK_HOSTNAMES.has(url.hostname);
  } catch {
    return false;
  }
}

export function originMiddleware(): MiddlewareHandler {
  return async (c, next) => {
    const origin = c.req.header("Origin");
    if (origin !== undefined && origin.length > 0) {
      if (!isLoopbackOrigin(origin)) {
        throw new EkaError("EXTERNAL_ORIGIN", `Blocked request from external origin ${origin}`, {
          details: { origin },
          remediation: "Open the studio from http://127.0.0.1 or http://localhost.",
        });
      }
      c.header("Access-Control-Allow-Origin", origin);
      c.header("Vary", "Origin");
      c.header("Access-Control-Allow-Headers", CORS_ALLOW_HEADERS);
      c.header("Access-Control-Allow-Methods", CORS_ALLOW_METHODS);
    }
    if (c.req.method.toUpperCase() === "OPTIONS") {
      return c.body(null, 204);
    }
    await next();
  };
}
