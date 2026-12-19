import { EkaError, toErrorResponse } from "@ekatools/shared";
import type { Context, ErrorHandler, MiddlewareHandler, NotFoundHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

export const REQUEST_ID_KEY = "requestId";

export function requestIdMiddleware(now: () => number = Date.now): MiddlewareHandler {
  return async (c, next) => {
    const random = crypto.randomUUID().replace(/-/g, "").slice(0, 10);
    const requestId = `req_${Math.floor(now()).toString(36)}${random}`;
    c.set(REQUEST_ID_KEY, requestId);
    c.header("X-Request-Id", requestId);
    await next();
  };
}

export function getRequestId(c: Context): string {
  const value = c.get(REQUEST_ID_KEY) as string | undefined;
  if (typeof value === "string" && value.length > 0) return value;
  return `req_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

export const handleError: ErrorHandler = (error, c) => {
  const requestId = getRequestId(c);
  const response = toErrorResponse(error, requestId);
  return c.json(response.body, response.status as ContentfulStatusCode);
};

export const handleNotFound: NotFoundHandler = (c) => {
  const requestId = getRequestId(c);
  const body = {
    error: {
      code: "NOT_FOUND",
      message: `No route matches ${c.req.method} ${c.req.path}`,
      requestId,
    },
  };
  return c.json(body, 404);
};

export function validationError(message: string, issues: string[]): EkaError {
  return new EkaError("VALIDATION_ERROR", message, {
    details: { issues },
    remediation: "Fix the request body to match the API schema and retry.",
  });
}
