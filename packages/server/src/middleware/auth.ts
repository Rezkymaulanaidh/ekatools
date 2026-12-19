import { timingSafeEqual } from "node:crypto";
import { CSRF_COOKIE, CSRF_HEADER, EkaError } from "@ekatools/shared";
import type { MiddlewareHandler } from "hono";

export function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function isApiPath(path: string): boolean {
  return path === "/api" || path.startsWith("/api/");
}

export function parseCookieHeader(header: string, name: string): string | null {
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    if (trimmed.length === 0) continue;
    const equalsIndex = trimmed.indexOf("=");
    if (equalsIndex <= 0) continue;
    const key = trimmed.slice(0, equalsIndex).trim();
    if (key === name) return trimmed.slice(equalsIndex + 1).trim();
  }
  return null;
}

export function authMiddleware(token: string): MiddlewareHandler {
  return async (c, next) => {
    const path = c.req.path;
    if (!isApiPath(path) || path === "/api/health") return next();

    const header = c.req.header("Authorization");
    if (!header) {
      throw new EkaError("AUTH_MISSING_TOKEN", "Missing Authorization bearer token", {
        remediation: "Open the studio with `eka open` and use its session token.",
      });
    }
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    const provided = match?.[1]?.trim() ?? "";
    if (provided.length === 0) {
      throw new EkaError("AUTH_MISSING_TOKEN", "Missing Authorization bearer token", {
        remediation: "Open the studio with `eka open` and use its session token.",
      });
    }
    if (!safeEqual(provided, token)) {
      throw new EkaError("AUTH_INVALID_TOKEN", "Invalid bearer token", {
        remediation: "Restart `eka open` and reopen the studio URL with a fresh session token.",
      });
    }
    await next();
  };
}

export function csrfMiddleware(csrfToken: string): MiddlewareHandler {
  return async (c, next) => {
    const method = c.req.method.toUpperCase();
    if (!isApiPath(c.req.path) || method === "GET" || method === "HEAD" || method === "OPTIONS") {
      return next();
    }

    const header = c.req.header(CSRF_HEADER);
    const cookie = parseCookieHeader(c.req.header("Cookie") ?? "", CSRF_COOKIE);
    if (!header || !cookie || !safeEqual(header, csrfToken) || !safeEqual(cookie, csrfToken)) {
      throw new EkaError("AUTH_CSRF_INVALID", "Invalid or missing CSRF token", {
        details: { headerPresent: Boolean(header), cookiePresent: Boolean(cookie) },
        remediation: "Reload the studio page so the eka_csrf cookie is set, then retry.",
      });
    }
    await next();
  };
}

export function csrfCookieMiddleware(csrfToken: string): MiddlewareHandler {
  return async (c, next) => {
    await next();
    const method = c.req.method.toUpperCase();
    if (method !== "GET" && method !== "HEAD") return;
    const cookie = parseCookieHeader(c.req.header("Cookie") ?? "", CSRF_COOKIE);
    if (cookie === null) {
      c.header("Set-Cookie", `${CSRF_COOKIE}=${csrfToken}; Path=/; SameSite=Strict`, {
        append: true,
      });
    }
  };
}
