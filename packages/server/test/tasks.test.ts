import { createFakeLlmClient } from "@ekatools/core";
import type { PlanResult } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { singleTaskResponses, TEST_KEY } from "./fixtures";
import { cleanupDirs, createTestApp, jsonRequest, readError, type TestApp } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

interface TaskBody {
  id: string;
  title: string;
  status: string;
  priority: number;
  dependsOn: string[];
  requirementIds: string[];
  stale: boolean;
}

async function plannedOnce(): Promise<{ testApp: TestApp; projectId: string; plan: PlanResult }> {
  const fake = createFakeLlmClient(singleTaskResponses());
  const testApp = await createTestApp({
    env: { OPENAI_API_KEY: TEST_KEY },
    llmFactory: () => fake,
  });
  const projectId = testApp.init?.project.id ?? "";
  const response = await jsonRequest(testApp.app, `/api/projects/${projectId}/plan`, {
    method: "POST",
    body: {},
  });
  expect(response.status).toBe(200);
  const plan = (await response.json()) as PlanResult;
  return { testApp, projectId, plan };
}

describe("task routes", () => {
  it("creates a task with the next auto id and updates it", async () => {
    const { testApp, projectId } = await plannedOnce();
    try {
      const { app } = testApp;
      const created = await jsonRequest(app, `/api/projects/${projectId}/tasks`, {
        method: "POST",
        body: {
          title: "Send invoice email",
          description: "Email the invoice after creation.",
          requirementIds: ["R-01"],
          acceptance: ["Email is sent"],
          dependsOn: ["T-01"],
          priority: 3,
        },
      });
      expect(created.status).toBe(201);
      const createdBody = (await created.json()) as { task: TaskBody };
      expect(createdBody.task.id).toBe("T-02");
      expect(createdBody.task.status).toBe("backlog");
      expect(createdBody.task.priority).toBe(3);
      expect(createdBody.task.dependsOn).toEqual(["T-01"]);

      const patched = await jsonRequest(app, `/api/tasks/${createdBody.task.id}`, {
        method: "PATCH",
        body: { title: "Send invoice email (v2)", status: "ready", priority: 2 },
      });
      expect(patched.status).toBe(200);
      const patchedBody = (await patched.json()) as { task: TaskBody };
      expect(patchedBody.task.title).toBe("Send invoice email (v2)");
      expect(patchedBody.task.status).toBe("ready");
      expect(patchedBody.task.priority).toBe(2);

      const listed = await jsonRequest(app, `/api/projects/${projectId}/tasks`);
      const listedBody = (await listed.json()) as { tasks: TaskBody[] };
      expect(listedBody.tasks.map((task) => task.id)).toEqual(["T-01", "T-02"]);

      const missing = await jsonRequest(app, "/api/tasks/T-99", {
        method: "PATCH",
        body: { title: "Nope" },
      });
      expect(missing.status).toBe(404);
    } finally {
      testApp.close();
    }
  });

  it("rejects invalid dependencies, requirements and fields", async () => {
    const { testApp, projectId } = await plannedOnce();
    try {
      const { app } = testApp;
      const unknownDependency = await jsonRequest(app, `/api/projects/${projectId}/tasks`, {
        method: "POST",
        body: {
          title: "Bad dep",
          description: "Depends on missing task.",
          requirementIds: ["R-01"],
          acceptance: ["Never created"],
          dependsOn: ["T-99"],
        },
      });
      expect(unknownDependency.status).toBe(400);
      const depError = await readError(unknownDependency);
      expect(depError.error.code).toBe("VALIDATION_ERROR");
      expect(JSON.stringify(depError.error.details)).toContain("T-99");

      const unknownRequirement = await jsonRequest(app, `/api/projects/${projectId}/tasks`, {
        method: "POST",
        body: {
          title: "Bad req",
          description: "References missing requirement.",
          requirementIds: ["R-99"],
          acceptance: ["Never created"],
        },
      });
      expect(unknownRequirement.status).toBe(400);
      expect((await readError(unknownRequirement)).error.code).toBe("VALIDATION_ERROR");

      const unknownField = await jsonRequest(app, `/api/projects/${projectId}/tasks`, {
        method: "POST",
        body: {
          title: "Extra",
          description: "Has unknown field.",
          requirementIds: ["R-01"],
          acceptance: ["Never created"],
          extra: true,
        },
      });
      expect(unknownField.status).toBe(400);

      const badPriority = await jsonRequest(app, `/api/projects/${projectId}/tasks`, {
        method: "POST",
        body: {
          title: "Bad priority",
          description: "Priority out of range.",
          requirementIds: ["R-01"],
          acceptance: ["Never created"],
          priority: 9,
        },
      });
      expect(badPriority.status).toBe(400);
    } finally {
      testApp.close();
    }
  });

  it("rejects cyclic or unknown dependencies on task patch", async () => {
    const { testApp, projectId } = await plannedOnce();
    try {
      const { app } = testApp;
      const created = await jsonRequest(app, `/api/projects/${projectId}/tasks`, {
        method: "POST",
        body: {
          title: "Send invoice email",
          description: "Email the invoice after creation.",
          requirementIds: ["R-01"],
          acceptance: ["Email is sent"],
          dependsOn: ["T-01"],
        },
      });
      expect(created.status).toBe(201);

      const cycle = await jsonRequest(app, "/api/tasks/T-01", {
        method: "PATCH",
        body: { dependsOn: ["T-02"] },
      });
      expect(cycle.status).toBe(400);
      const cycleError = await readError(cycle);
      expect(cycleError.error.code).toBe("VALIDATION_ERROR");
      expect(JSON.stringify(cycleError.error.details)).toContain("Cycle");

      const unknownDep = await jsonRequest(app, "/api/tasks/T-02", {
        method: "PATCH",
        body: { dependsOn: ["T-77"] },
      });
      expect(unknownDep.status).toBe(400);

      const unknownReq = await jsonRequest(app, "/api/tasks/T-02", {
        method: "PATCH",
        body: { requirementIds: ["R-77"] },
      });
      expect(unknownReq.status).toBe(400);

      const selfDep = await jsonRequest(app, "/api/tasks/T-02", {
        method: "PATCH",
        body: { dependsOn: ["T-02"] },
      });
      expect(selfDep.status).toBe(400);
    } finally {
      testApp.close();
    }
  });
});
