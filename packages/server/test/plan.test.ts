import { createFakeLlmClient } from "@ekatools/core";
import type { PlanResult } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { TEST_KEY, validPlanResponses } from "./fixtures";
import { cleanupDirs, createTestApp, jsonRequest, readError, tempDir } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

describe("plan route", () => {
  it("generates and persists artifacts with an injected fake llm", async () => {
    const dir = tempDir("eka plan ü ");
    const fake = createFakeLlmClient(validPlanResponses());
    const { app, close, init } = await createTestApp({
      projectRoot: dir,
      env: { OPENAI_API_KEY: TEST_KEY },
      llmFactory: () => fake,
    });
    try {
      const projectId = init?.project.id;
      expect(projectId).toBeTruthy();

      const response = await jsonRequest(app, `/api/projects/${projectId}/plan`, {
        method: "POST",
        body: { model: "openai/gpt-4.1" },
      });
      expect(response.status).toBe(200);
      const result = (await response.json()) as PlanResult;
      expect(result.generated).toBe(true);
      expect(result.model).toBe("openai/gpt-4.1");
      expect(result.artifacts.prd.currentVersion).toBe(1);
      expect(result.artifacts.stack.currentVersion).toBe(1);
      expect(result.artifacts.tasks.currentVersion).toBe(1);
      expect(result.tasks.map((task) => task.id)).toEqual(["T-01", "T-02", "T-03"]);
      expect(result.topologicalOrder).toEqual(["T-01", "T-02", "T-03"]);
      expect(result.usage.calls).toBe(3);
      expect(fake.requests).toHaveLength(3);

      const artifacts = await jsonRequest(app, `/api/projects/${projectId}/artifacts`);
      expect(artifacts.status).toBe(200);
      const artifactBody = (await artifacts.json()) as {
        artifacts: Array<{ kind: string; currentVersion: number }>;
      };
      expect(artifactBody.artifacts.map((artifact) => artifact.kind).sort()).toEqual([
        "prd",
        "stack",
        "tasks",
      ]);

      const tasks = await jsonRequest(app, `/api/projects/${projectId}/tasks`);
      expect(tasks.status).toBe(200);
      const tasksBody = (await tasks.json()) as { tasks: Array<{ id: string }> };
      expect(tasksBody.tasks.map((task) => task.id)).toEqual(["T-01", "T-02", "T-03"]);

      const again = await jsonRequest(app, `/api/projects/${projectId}/plan`, {
        method: "POST",
        body: {},
      });
      expect(again.status).toBe(200);
      const againBody = (await again.json()) as PlanResult;
      expect(againBody.generated).toBe(false);
      expect(fake.requests).toHaveLength(3);
    } finally {
      close();
    }
  });

  it("returns AUTH_NO_MODEL_CONFIGURED when no key or model is available", async () => {
    const { app, close, init } = await createTestApp({ env: {} });
    try {
      const response = await jsonRequest(app, `/api/projects/${init?.project.id}/plan`, {
        method: "POST",
        body: {},
      });
      expect(response.status).toBe(401);
      const body = await readError(response);
      expect(body.error.code).toBe("AUTH_NO_MODEL_CONFIGURED");
      expect(typeof body.error.remediation).toBe("string");
    } finally {
      close();
    }
  });

  it("returns AUTH_MISSING_KEY when a model override lacks its key", async () => {
    const { app, close, init } = await createTestApp({ env: {} });
    try {
      const response = await jsonRequest(app, `/api/projects/${init?.project.id}/plan`, {
        method: "POST",
        body: { model: "openai/gpt-4.1" },
      });
      expect(response.status).toBe(401);
      const body = await readError(response);
      expect(body.error.code).toBe("AUTH_MISSING_KEY");
      expect(body.error.remediation).toContain("set-key openai");
    } finally {
      close();
    }
  });

  it("returns 404 when the project id is unknown", async () => {
    const { app, close } = await createTestApp({ env: { OPENAI_API_KEY: TEST_KEY } });
    try {
      const response = await jsonRequest(app, "/api/projects/prj_missing/plan", {
        method: "POST",
        body: {},
      });
      expect(response.status).toBe(404);
      expect((await readError(response)).error.code).toBe("NOT_FOUND");
    } finally {
      close();
    }
  });

  it("surfaces prompt validation failures as 422 PLAN_PROMPT_INVALID", async () => {
    const fake = createFakeLlmClient(["bad", "bad", "bad"]);
    const { app, close, init } = await createTestApp({
      env: { OPENAI_API_KEY: TEST_KEY },
      llmFactory: () => fake,
    });
    try {
      const response = await jsonRequest(app, `/api/projects/${init?.project.id}/plan`, {
        method: "POST",
        body: {},
      });
      expect(response.status).toBe(422);
      const body = await readError(response);
      expect(body.error.code).toBe("PLAN_PROMPT_INVALID");
      expect(Array.isArray((body.error.details as { issues: string[] }).issues)).toBe(true);
    } finally {
      close();
    }
  });
});
