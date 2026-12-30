import {
  classifyStudioHost,
  EkaError,
  type ServerNetworkInfo,
  whitelistedOrigins,
} from "@ekatools/shared";
import type { MiddlewareHandler } from "hono";

const LOOPBACK_HOSTNAMES: ReadonlySet<string> = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

export const CORS_ALLOW_HEADERS = "Authorization, Content-Type, X-EKA-CSRF";
export const CORS_ALLOW_METHODS = "GET,POST,PUT,PATCH,DELETE,OPTIONS";

function normalizeHostname(hostname: string): string {
  const lower = hostname.toLowerCase();
  if (lower.startsWith("[") && lower.endsWith("]")) return lower.slice(1, -1);
  return lower;
}

export function isLoopbackOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    return LOOPBACK_HOSTNAMES.has(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function allowedOrigins(network: ServerNetworkInfo): Set<string> {
  const studio = classifyStudioHost(network.host);
  if (studio.mode === "loopback") {
    return new Set(whitelistedOrigins(studio, network.port));
  }
  return new Set(whitelistedOrigins(studio, network.port));
}

function isAllowedOrigin(origin: string, network: ServerNetworkInfo): boolean {
  if (network.mode === "loopback") return isLoopbackOrigin(origin);
  return allowedOrigins(network).has(origin);
}

function parseHostHeader(value: string): { hostname: string; port: string | null } | null {
  const trimmed = value.trim().toLowerCase();
  if (trimmed.length === 0) return null;
  if (trimmed.startsWith("[")) {
    const close = trimmed.indexOf("]");
    if (close === -1) return null;
    const hostname = trimmed.slice(1, close);
    const rest = trimmed.slice(close + 1);
    if (rest.length === 0) return { hostname, port: null };
    if (!rest.startsWith(":")) return null;
    const port = rest.slice(1);
    return /^\d+$/.test(port) ? { hostname, port } : null;
  }
  const firstColon = trimmed.indexOf(":");
  const lastColon = trimmed.lastIndexOf(":");
  if (firstColon !== -1 && firstColon === lastColon) {
    const hostname = trimmed.slice(0, firstColon);
    const port = trimmed.slice(firstColon + 1);
    if (!/^\d+$/.test(port)) return null;
    return { hostname, port };
  }
  if (firstColon !== -1 && firstColon !== lastColon) {
    // Unbracketed IPv6 host without a port.
    return { hostname: trimmed, port: null };
  }
  return { hostname: trimmed, port: null };
}

function isAllowedHost(hostHeader: string, network: ServerNetworkInfo): boolean {
  const parsed = parseHostHeader(hostHeader);
  if (!parsed) return false;
  const hostname = normalizeHostname(parsed.hostname);
  const portMatches = parsed.port === null || Number.parseInt(parsed.port, 10) === network.port;
  if (network.mode === "loopback") {
    return LOOPBACK_HOSTNAMES.has(hostname) || LOOPBACK_HOSTNAMES.has(parsed.hostname);
  }
  return hostname === normalizeHostname(network.host) && portMatches;
}

export function hostHeaderMiddleware(network: ServerNetworkInfo): MiddlewareHandler {
  return async (c, next) => {
    const host = c.req.header("Host");
    if (host !== undefined && host.length > 0 && !isAllowedHost(host, network)) {
      throw new EkaError("EXTERNAL_HOST", `Blocked request with unexpected Host header ${host}`, {
        details: { host },
        remediation: "Open the studio using the bound host and port printed by `eka open`.",
      });
    }
    await next();
  };
}

export function originMiddleware(network?: ServerNetworkInfo): MiddlewareHandler {
  const fallbackNetwork: ServerNetworkInfo = network ?? {
    host: "127.0.0.1",
    mode: "loopback",
    port: 4321,
    urls: [{ url: "http://127.0.0.1:4321", kind: "local" }],
  };
  return async (c, next) => {
    const origin = c.req.header("Origin");
    if (origin !== undefined && origin.length > 0) {
      if (!isAllowedOrigin(origin, fallbackNetwork)) {
        throw new EkaError("EXTERNAL_ORIGIN", `Blocked request from external origin ${origin}`, {
          details: { origin },
          remediation:
            fallbackNetwork.mode === "private"
              ? "Open the studio using the private-network URL printed by `eka open`."
              : "Open the studio from http://127.0.0.1 or http://localhost.",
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

export function createOriginMiddleware(network: ServerNetworkInfo): MiddlewareHandler {
  return originMiddleware(network);
}
