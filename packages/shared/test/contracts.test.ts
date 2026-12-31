import { describe, expect, it } from "vitest";
import { EkaError, errorHttpStatus, toErrorResponse } from "../src/errors";
import { defaultProjectConfig, projectConfigSchema } from "../src/schemas/project";

const FROZEN_ERROR_CODES = [
  "VALIDATION_ERROR",
  "AUTH_MISSING_TOKEN",
  "AUTH_INVALID_TOKEN",
  "AUTH_CSRF_INVALID",
  "AUTH_MISSING_KEY",
  "AUTH_NO_MODEL_CONFIGURED",
  "EXTERNAL_ORIGIN",
  "EXTERNAL_HOST",
  "NOT_FOUND",
  "CONFLICT_ALREADY_EXISTS",
  "CONFLICT_TASK_RUNNING",
  "CONFLICT_APPROVAL_CONFLICT",
  "CONFLICT_WORKTREE_DIRTY",
  "CONFLICT_TASK_NOT_REVIEWABLE",
  "CONFLICT_TASK_NOT_RERUNNABLE",
  "CONFLICT_CHAT_TURN_ACTIVE",
  "CONFLICT_CHAT_TOOL_CALL",
  "POLICY_SECRET_DETECTED",
  "POLICY_DENIED",
  "PLAN_PROMPT_INVALID",
  "LLM_REQUEST_FAILED",
  "BUDGET_EXCEEDED",
  "RATE_LIMITED",
  "DATABASE_INCOMPATIBLE",
  "DATABASE_BACKUP_FAILED",
  "AGENT_FAILED",
  "SANDBOX_UNAVAILABLE",
  "SANDBOX_FAILED",
  "INTERNAL_ERROR",
] as const;

const MINIMAL_PROJECT_CONFIG = {
  schemaVersion: 1,
  id: "prj_contract",
  name: "Contract App",
  baseBranch: "main",
  outputLanguage: "en",
  agent: { default: "builtin", fallback: ["opencode"] },
  model: { planner: null, executor: null },
  budget: { tokensPerRun: 200000, usdPerDay: 10 },
  policy: { mode: "standard", allow: [], deny: [], requireConfirmation: [] },
  preview: { command: null, port: null, idleTimeoutMinutes: 60 },
  deploy: { provider: null, buildCommand: null, outputDir: null },
  contextPolicy: "standard",
};

describe("contract: error envelope and status mapping", () => {
  it("pins the status mapping for every shared error code", () => {
    const mapping = Object.fromEntries(
      FROZEN_ERROR_CODES.map((code) => [code, errorHttpStatus(code)]),
    );
    expect(mapping).toMatchInlineSnapshot(`
      {
        "AGENT_FAILED": 422,
        "AUTH_CSRF_INVALID": 403,
        "AUTH_INVALID_TOKEN": 401,
        "AUTH_MISSING_KEY": 401,
        "AUTH_MISSING_TOKEN": 401,
        "AUTH_NO_MODEL_CONFIGURED": 401,
        "BUDGET_EXCEEDED": 429,
        "CONFLICT_ALREADY_EXISTS": 409,
        "CONFLICT_APPROVAL_CONFLICT": 409,
        "CONFLICT_CHAT_TOOL_CALL": 409,
        "CONFLICT_CHAT_TURN_ACTIVE": 409,
        "CONFLICT_TASK_NOT_RERUNNABLE": 409,
        "CONFLICT_TASK_NOT_REVIEWABLE": 409,
        "CONFLICT_TASK_RUNNING": 409,
        "CONFLICT_WORKTREE_DIRTY": 409,
        "DATABASE_BACKUP_FAILED": 500,
        "DATABASE_INCOMPATIBLE": 409,
        "EXTERNAL_HOST": 403,
        "EXTERNAL_ORIGIN": 403,
        "INTERNAL_ERROR": 500,
        "LLM_REQUEST_FAILED": 422,
        "NOT_FOUND": 404,
        "PLAN_PROMPT_INVALID": 422,
        "POLICY_DENIED": 403,
        "POLICY_SECRET_DETECTED": 422,
        "RATE_LIMITED": 429,
        "SANDBOX_FAILED": 502,
        "SANDBOX_UNAVAILABLE": 422,
        "VALIDATION_ERROR": 400,
      }
    `);
  });

  it("pins the HTTP error envelope key shape", () => {
    const response = toErrorResponse(
      new EkaError("DATABASE_INCOMPATIBLE", "Database is newer than this app", {
        details: { databaseVersion: 13, supportedVersion: 12 },
        remediation: "Upgrade ekatools or restore a backup.",
      }),
      "req_contract",
    );
    expect(response).toMatchInlineSnapshot(`
      {
        "body": {
          "error": {
            "code": "DATABASE_INCOMPATIBLE",
            "details": {
              "databaseVersion": 13,
              "supportedVersion": 12,
            },
            "message": "Database is newer than this app",
            "remediation": "Upgrade ekatools or restore a backup.",
            "requestId": "req_contract",
          },
        },
        "status": 409,
      }
    `);
  });

  it("omits optional fields from EkaError JSON and hides unknown errors", () => {
    expect(new EkaError("NOT_FOUND", "Missing").toJSON()).toMatchInlineSnapshot(`
      {
        "code": "NOT_FOUND",
        "message": "Missing",
      }
    `);
    expect(
      toErrorResponse(new Error("secret internal detail"), "req_unknown"),
    ).toMatchInlineSnapshot(`
      {
        "body": {
          "error": {
            "code": "INTERNAL_ERROR",
            "message": "Internal error",
            "requestId": "req_unknown",
          },
        },
        "status": 500,
      }
    `);
  });
});

describe("contract: project config v1", () => {
  it("pins the normalized top-level structure for a minimal v1 config", () => {
    const parsed = projectConfigSchema.parse(MINIMAL_PROJECT_CONFIG);
    expect(Object.keys(parsed).sort()).toMatchInlineSnapshot(`
      [
        "agent",
        "baseBranch",
        "budget",
        "category",
        "contextPolicy",
        "continuous",
        "definitionOfDone",
        "deploy",
        "execution",
        "github",
        "id",
        "liveScreen",
        "model",
        "monorepo",
        "name",
        "outputLanguage",
        "policy",
        "preview",
        "sandbox",
        "schemaVersion",
        "tags",
        "verification",
      ]
    `);
    expect(parsed).toMatchInlineSnapshot(`
      {
        "agent": {
          "default": "builtin",
          "fallback": [
            "opencode",
          ],
        },
        "baseBranch": "main",
        "budget": {
          "tokensPerRun": 200000,
          "usdPerDay": 10,
        },
        "category": "other",
        "contextPolicy": "standard",
        "continuous": {
          "autoApprove": false,
          "enabled": false,
        },
        "definitionOfDone": {
          "enforceOnApproval": true,
          "maxChangedFiles": null,
          "minCoverageDelta": null,
          "requireAcceptanceCriteria": true,
          "requiredChecks": [
            "lint",
            "typecheck",
            "test",
          ],
        },
        "deploy": {
          "buildCommand": null,
          "outputDir": null,
          "provider": null,
        },
        "execution": {
          "lockTtlMinutes": 120,
          "maxConcurrentTasks": 2,
          "maxWipTasks": 3,
          "mergeQueue": true,
        },
        "github": {
          "autoPullRequest": false,
          "issueImport": true,
          "repository": null,
          "syncChecks": true,
          "syncReviewComments": true,
        },
        "id": "prj_contract",
        "liveScreen": {
          "visionOverride": "auto",
        },
        "model": {
          "executor": null,
          "planner": null,
        },
        "monorepo": {
          "affectedOnly": true,
          "autoDetect": true,
          "enabled": false,
          "packages": [],
        },
        "name": "Contract App",
        "outputLanguage": "en",
        "policy": {
          "allow": [],
          "deny": [],
          "mode": "standard",
          "requireConfirmation": [],
        },
        "preview": {
          "apps": [],
          "command": null,
          "idleTimeoutMinutes": 60,
          "port": null,
        },
        "sandbox": {
          "envAllowlist": [],
          "image": "",
          "mode": "none",
          "network": "none",
        },
        "schemaVersion": 1,
        "tags": [],
        "verification": {
          "autoRepairAttempts": 0,
          "autoRun": true,
          "commands": [],
          "enabled": true,
          "timeoutSeconds": 600,
        },
      }
    `);
  });

  it("pins the baseline generated by defaultProjectConfig", () => {
    expect(
      defaultProjectConfig({ id: "prj_contract", name: "Contract App" }),
    ).toMatchInlineSnapshot(`
      {
        "agent": {
          "default": "builtin",
          "fallback": [
            "opencode",
          ],
        },
        "baseBranch": "main",
        "budget": {
          "tokensPerRun": 200000,
          "usdPerDay": 10,
        },
        "category": "other",
        "contextPolicy": "standard",
        "continuous": {
          "autoApprove": false,
          "enabled": false,
        },
        "definitionOfDone": {
          "enforceOnApproval": true,
          "maxChangedFiles": null,
          "minCoverageDelta": null,
          "requireAcceptanceCriteria": true,
          "requiredChecks": [
            "lint",
            "typecheck",
            "test",
          ],
        },
        "deploy": {
          "buildCommand": null,
          "outputDir": null,
          "provider": "vercel",
        },
        "execution": {
          "lockTtlMinutes": 120,
          "maxConcurrentTasks": 2,
          "maxWipTasks": 3,
          "mergeQueue": true,
        },
        "github": {
          "autoPullRequest": false,
          "issueImport": true,
          "repository": null,
          "syncChecks": true,
          "syncReviewComments": true,
        },
        "id": "prj_contract",
        "liveScreen": {
          "visionOverride": "auto",
        },
        "model": {
          "executor": null,
          "planner": null,
        },
        "monorepo": {
          "affectedOnly": true,
          "autoDetect": true,
          "enabled": false,
          "packages": [],
        },
        "name": "Contract App",
        "notifications": {
          "desktop": false,
        },
        "outputLanguage": "en",
        "policy": {
          "allow": [
            "bun install",
            "bun test",
            "bun run build",
            "npm test",
          ],
          "deny": [
            "sudo",
            "rm -rf /",
            "git push --force",
            "curl * | sh",
          ],
          "mode": "standard",
          "requireConfirmation": [
            "rm -rf node_modules",
            "git reset --hard",
          ],
        },
        "preview": {
          "apps": [],
          "command": null,
          "idleTimeoutMinutes": 60,
          "port": null,
        },
        "sandbox": {
          "envAllowlist": [],
          "image": "",
          "mode": "none",
          "network": "none",
        },
        "schemaVersion": 1,
        "tags": [],
        "verification": {
          "autoRepairAttempts": 0,
          "autoRun": true,
          "commands": [],
          "enabled": true,
          "timeoutSeconds": 600,
        },
      }
    `);
  });

  it("rejects unknown keys, wrong schema versions, and missing required fields", () => {
    const base = defaultProjectConfig({ id: "prj_contract", name: "Contract App" });
    expect(projectConfigSchema.safeParse({ ...base, extraKey: true }).success).toBe(false);
    expect(projectConfigSchema.safeParse({ ...base, schemaVersion: 2 }).success).toBe(false);
    const { id: _id, ...missingId } = base;
    expect(projectConfigSchema.safeParse(missingId).success).toBe(false);
    const { preview: _preview, ...missingPreview } = base;
    expect(projectConfigSchema.safeParse(missingPreview).success).toBe(false);
  });
});
