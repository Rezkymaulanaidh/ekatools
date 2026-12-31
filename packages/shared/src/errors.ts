export type ErrorCode =
  | "VALIDATION_ERROR"
  | "AUTH_MISSING_TOKEN"
  | "AUTH_INVALID_TOKEN"
  | "AUTH_CSRF_INVALID"
  | "AUTH_MISSING_KEY"
  | "AUTH_NO_MODEL_CONFIGURED"
  | "EXTERNAL_ORIGIN"
  | "EXTERNAL_HOST"
  | "NOT_FOUND"
  | "CONFLICT_ALREADY_EXISTS"
  | "CONFLICT_TASK_RUNNING"
  | "CONFLICT_APPROVAL_CONFLICT"
  | "CONFLICT_WORKTREE_DIRTY"
  | "CONFLICT_TASK_NOT_REVIEWABLE"
  | "CONFLICT_TASK_NOT_RERUNNABLE"
  | "CONFLICT_CHAT_TURN_ACTIVE"
  | "CONFLICT_CHAT_TOOL_CALL"
  | "POLICY_SECRET_DETECTED"
  | "POLICY_DENIED"
  | "PLAN_PROMPT_INVALID"
  | "LLM_REQUEST_FAILED"
  | "BUDGET_EXCEEDED"
  | "RATE_LIMITED"
  | "DATABASE_INCOMPATIBLE"
  | "DATABASE_BACKUP_FAILED"
  | "AGENT_FAILED"
  | "SANDBOX_UNAVAILABLE"
  | "SANDBOX_FAILED"
  | "INTERNAL_ERROR";

export interface EkaErrorOptions {
  details?: unknown;
  remediation?: string;
  httpStatus?: number;
  exitCode?: number;
  cause?: unknown;
}

const POLICY_CODES: ReadonlySet<string> = new Set(["POLICY_SECRET_DETECTED", "POLICY_DENIED"]);

const UNAUTHORIZED_CODES: ReadonlySet<string> = new Set([
  "AUTH_MISSING_TOKEN",
  "AUTH_INVALID_TOKEN",
  "AUTH_MISSING_KEY",
  "AUTH_NO_MODEL_CONFIGURED",
]);

const FORBIDDEN_CODES: ReadonlySet<string> = new Set([
  "AUTH_CSRF_INVALID",
  "EXTERNAL_ORIGIN",
  "EXTERNAL_HOST",
  "POLICY_DENIED",
]);

const CONFLICT_CODES: ReadonlySet<string> = new Set([
  "CONFLICT_ALREADY_EXISTS",
  "CONFLICT_TASK_RUNNING",
  "CONFLICT_APPROVAL_CONFLICT",
  "CONFLICT_WORKTREE_DIRTY",
  "CONFLICT_TASK_NOT_REVIEWABLE",
  "CONFLICT_TASK_NOT_RERUNNABLE",
  "CONFLICT_CHAT_TURN_ACTIVE",
  "CONFLICT_CHAT_TOOL_CALL",
  "DATABASE_INCOMPATIBLE",
]);

const UNPROCESSABLE_CODES: ReadonlySet<string> = new Set([
  "POLICY_SECRET_DETECTED",
  "AGENT_FAILED",
  "LLM_REQUEST_FAILED",
  "PLAN_PROMPT_INVALID",
  "SANDBOX_UNAVAILABLE",
]);

const RATE_LIMIT_CODES: ReadonlySet<string> = new Set(["BUDGET_EXCEEDED", "RATE_LIMITED"]);

export function errorHttpStatus(code: ErrorCode | (string & {})): number {
  if (code === "VALIDATION_ERROR") return 400;
  if (UNAUTHORIZED_CODES.has(code)) return 401;
  if (FORBIDDEN_CODES.has(code)) return 403;
  if (code === "NOT_FOUND") return 404;
  if (code === "SANDBOX_FAILED") return 502;
  if (CONFLICT_CODES.has(code)) return 409;
  if (UNPROCESSABLE_CODES.has(code)) return 422;
  if (RATE_LIMIT_CODES.has(code)) return 429;
  return 500;
}

export function errorExitCode(code: ErrorCode | (string & {})): 1 | 2 | 3 | 4 {
  if (POLICY_CODES.has(code)) return 4;
  if (code === "CANCELLED") return 3;
  if (code === "INTERNAL_ERROR") return 2;
  return 1;
}

export class EkaError extends Error {
  readonly code: ErrorCode | (string & {});
  details?: unknown;
  remediation?: string;
  httpStatus: number;
  exitCode: number;

  constructor(code: ErrorCode | (string & {}), message: string, options: EkaErrorOptions = {}) {
    super(message, { cause: options.cause });
    this.name = "EkaError";
    this.code = code;
    this.details = options.details;
    this.remediation = options.remediation;
    this.httpStatus = options.httpStatus ?? errorHttpStatus(code);
    this.exitCode = options.exitCode ?? errorExitCode(code);
  }

  toJSON(): { code: string; message: string; details?: unknown; remediation?: string } {
    const json: { code: string; message: string; details?: unknown; remediation?: string } = {
      code: this.code,
      message: this.message,
    };
    if (this.details !== undefined) json.details = this.details;
    if (this.remediation !== undefined) json.remediation = this.remediation;
    return json;
  }
}

export interface ErrorResponseBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
    remediation?: string;
    requestId: string;
  };
}

export interface ErrorResponse {
  status: number;
  body: ErrorResponseBody;
}

export function toErrorResponse(error: unknown, requestId: string): ErrorResponse {
  if (error instanceof EkaError) {
    const body: ErrorResponseBody = {
      error: {
        code: error.code,
        message: error.message,
        requestId,
      },
    };
    if (error.details !== undefined) body.error.details = error.details;
    if (error.remediation !== undefined) body.error.remediation = error.remediation;
    return { status: error.httpStatus, body };
  }

  return {
    status: 500,
    body: {
      error: {
        code: "INTERNAL_ERROR",
        message: "Internal error",
        requestId,
      },
    },
  };
}
