import { describe, expect, it } from "vitest";
import { EkaError, errorExitCode, errorHttpStatus, toErrorResponse } from "../src/errors";

describe("errorHttpStatus", () => {
  it.each([
    { code: "VALIDATION_ERROR", status: 400 },
    { code: "AUTH_MISSING_TOKEN", status: 401 },
    { code: "AUTH_INVALID_TOKEN", status: 401 },
    { code: "AUTH_MISSING_KEY", status: 401 },
    { code: "AUTH_NO_MODEL_CONFIGURED", status: 401 },
    { code: "AUTH_CSRF_INVALID", status: 403 },
    { code: "EXTERNAL_ORIGIN", status: 403 },
    { code: "POLICY_DENIED", status: 403 },
    { code: "NOT_FOUND", status: 404 },
    { code: "CONFLICT_ALREADY_EXISTS", status: 409 },
    { code: "CONFLICT_TASK_RUNNING", status: 409 },
    { code: "DATABASE_INCOMPATIBLE", status: 409 },
    { code: "POLICY_SECRET_DETECTED", status: 422 },
    { code: "AGENT_FAILED", status: 422 },
    { code: "LLM_REQUEST_FAILED", status: 422 },
    { code: "PLAN_PROMPT_INVALID", status: 422 },
    { code: "SANDBOX_UNAVAILABLE", status: 422 },
    { code: "SANDBOX_FAILED", status: 502 },
    { code: "BUDGET_EXCEEDED", status: 429 },
    { code: "RATE_LIMITED", status: 429 },
    { code: "INTERNAL_ERROR", status: 500 },
  ] as const)("maps $code to $status", ({ code, status }) => {
    expect(errorHttpStatus(code)).toBe(status);
  });

  it("falls back to 500 for unknown codes", () => {
    expect(errorHttpStatus("SOMETHING_ELSE")).toBe(500);
  });
});

describe("errorExitCode", () => {
  it("maps policy codes to 4", () => {
    expect(errorExitCode("POLICY_DENIED")).toBe(4);
    expect(errorExitCode("POLICY_SECRET_DETECTED")).toBe(4);
  });

  it("maps internal errors to 2", () => {
    expect(errorExitCode("INTERNAL_ERROR")).toBe(2);
  });

  it("maps known user errors to 1", () => {
    expect(errorExitCode("VALIDATION_ERROR")).toBe(1);
    expect(errorExitCode("NOT_FOUND")).toBe(1);
    expect(errorExitCode("AUTH_INVALID_TOKEN")).toBe(1);
  });

  it("maps cancellation to 3", () => {
    expect(errorExitCode("CANCELLED")).toBe(3);
  });
});

describe("EkaError", () => {
  it("carries code, message, details, remediation and derived status", () => {
    const error = new EkaError("VALIDATION_ERROR", "Bad input", {
      details: { field: "name" },
      remediation: "Fix it",
    });
    expect(error.code).toBe("VALIDATION_ERROR");
    expect(error.httpStatus).toBe(400);
    expect(error.exitCode).toBe(1);
    expect(error.toJSON()).toEqual({
      code: "VALIDATION_ERROR",
      message: "Bad input",
      details: { field: "name" },
      remediation: "Fix it",
    });
  });

  it("honors explicit httpStatus and exitCode overrides", () => {
    const error = new EkaError("NOT_FOUND", "Nope", { httpStatus: 418, exitCode: 3 });
    expect(error.httpStatus).toBe(418);
    expect(error.exitCode).toBe(3);
  });
});

describe("toErrorResponse", () => {
  it("serializes an EkaError without leaking the stack", () => {
    const error = new EkaError("CONFLICT_ALREADY_EXISTS", "Exists", {
      remediation: "Pick another name",
    });
    const response = toErrorResponse(error, "req_1");
    expect(response.status).toBe(409);
    expect(response.body).toEqual({
      error: {
        code: "CONFLICT_ALREADY_EXISTS",
        message: "Exists",
        remediation: "Pick another name",
        requestId: "req_1",
      },
    });
    expect(JSON.stringify(response)).not.toContain("at ");
  });

  it("converts unknown errors to an opaque INTERNAL_ERROR", () => {
    const response = toErrorResponse(new Error("secret db password leaked"), "req_2");
    expect(response.status).toBe(500);
    expect(response.body.error.code).toBe("INTERNAL_ERROR");
    expect(response.body.error.message).toBe("Internal error");
    expect(JSON.stringify(response)).not.toContain("secret db password leaked");
    expect(response.body.error.requestId).toBe("req_2");
  });

  it("handles non-Error throws", () => {
    const response = toErrorResponse("boom", "req_3");
    expect(response.status).toBe(500);
    expect(response.body.error.code).toBe("INTERNAL_ERROR");
  });
});
