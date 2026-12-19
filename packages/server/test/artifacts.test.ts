import { createFakeLlmClient, openProject, saveArtifactVersion } from "@ekatools/core";
import type { ArtifactDto, PlanResult, PrdArtifact, TasksArtifact } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { prdContent, stackContent, TEST_KEY, tasksContent, validPlanResponses } from "./fixtures";
import {
  authHeaders,
  cleanupDirs,
  createTestApp,
  jsonRequest,
  readError,
  TEST_CSRF,
  type TestApp,
} from "./helpers";

afterEach(() => {
  cleanupDirs();
});

const modifiedTasks: TasksArtifact = {
  ...tasksContent,
  tasks: tasksContent.tasks.map((task) =>
    task.id === "T-01" ? { ...task, title: "Create invoice (regenerated)" } : task,
  ),
};

async function plannedApp(): Promise<{ testApp: TestApp; plan: PlanResult }> {
  const fake = createFakeLlmClient([...validPlanResponses(), JSON.stringify(modifiedTasks)]);
  const testApp = await createTestApp({
    env: { OPENAI_API_KEY: TEST_KEY },
    llmFactory: () => fake,
  });
  const projectId = testApp.init?.project.id;
  const response = await jsonRequest(testApp.app, `/api/projects/${projectId}/plan`, {
    method: "POST",
    body: {},
  });
  expect(response.status).toBe(200);
  const plan = (await response.json()) as PlanResult;
  return { testApp, plan };
}

describe("artifact routes", () => {
  it("returns an artifact with its versions and version content", async () => {
    const { testApp, plan } = await plannedApp();
    try {
      const { app } = testApp;
      const prdId = plan.artifacts.prd.id;

      const detail = await jsonRequest(app, `/api/artifacts/${prdId}`);
      expect(detail.status).toBe(200);
      const detailBody = (await detail.json()) as {
        artifact: ArtifactDto;
        versions: Array<{ version: number; source: string }>;
      };
      expect(detailBody.artifact.id).toBe(prdId);
      expect(detailBody.versions).toHaveLength(1);
      expect(detailBody.versions[0]?.version).toBe(1);
      expect(detailBody.versions[0]?.source).toBe("model");

      const version = await jsonRequest(app, `/api/artifacts/${prdId}/versions/1`);
      expect(version.status).toBe(200);
      const versionBody = (await version.json()) as {
        meta: { version: number };
        content: PrdArtifact;
      };
      expect(versionBody.meta.version).toBe(1);
      expect(versionBody.content.problem).toBe(prdContent.problem);

      const nonNumeric = await jsonRequest(app, `/api/artifacts/${prdId}/versions/abc`);
      expect(nonNumeric.status).toBe(400);
      expect((await readError(nonNumeric)).error.code).toBe("VALIDATION_ERROR");

      const missingVersion = await jsonRequest(app, `/api/artifacts/${prdId}/versions/99`);
      expect(missingVersion.status).toBe(404);

      const missingArtifact = await jsonRequest(app, "/api/artifacts/art_missing");
      expect(missingArtifact.status).toBe(404);
    } finally {
      testApp.close();
    }
  });

  it("saves a user edit as a new version and marks dependent tasks stale", async () => {
    const { testApp, plan } = await plannedApp();
    try {
      const { app } = testApp;
      const prdId = plan.artifacts.prd.id;
      const edited: PrdArtifact = {
        ...prdContent,
        requirements: prdContent.requirements.map((requirement) =>
          requirement.id === "R-03"
            ? { ...requirement, statement: "Export invoices as PDF and CSV" }
            : requirement,
        ),
      };

      const response = await jsonRequest(app, `/api/artifacts/${prdId}`, {
        method: "PUT",
        body: { content: edited },
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        artifact: ArtifactDto;
        tasks: Array<{ id: string; stale: boolean }>;
        staleTaskIds: string[];
      };
      expect(body.artifact.currentVersion).toBe(2);
      expect(body.staleTaskIds).toEqual(["T-03"]);
      expect(body.tasks.find((task) => task.id === "T-03")?.stale).toBe(true);

      const versions = await jsonRequest(app, `/api/artifacts/${prdId}`);
      const versionsBody = (await versions.json()) as {
        versions: Array<{ version: number; source: string }>;
      };
      expect(versionsBody.versions.map((entry) => entry.version)).toEqual([2, 1]);
      expect(versionsBody.versions[0]?.source).toBe("user");

      const v2 = await jsonRequest(app, `/api/artifacts/${prdId}/versions/2`);
      const v2Body = (await v2.json()) as { content: PrdArtifact };
      expect(v2Body.content.version).toBe(2);
      expect(v2Body.content.requirements[2]?.statement).toBe("Export invoices as PDF and CSV");
    } finally {
      testApp.close();
    }
  });

  it("rejects invalid artifact content and unknown artifacts", async () => {
    const { testApp, plan } = await plannedApp();
    try {
      const { app } = testApp;
      const invalid = await jsonRequest(app, `/api/artifacts/${plan.artifacts.stack.id}`, {
        method: "PUT",
        body: { content: { version: 1, primary: {} } },
      });
      expect(invalid.status).toBe(400);
      const invalidBody = await readError(invalid);
      expect(invalidBody.error.code).toBe("VALIDATION_ERROR");
      expect(Array.isArray((invalidBody.error.details as { issues: string[] }).issues)).toBe(true);

      const unknown = await jsonRequest(app, "/api/artifacts/art_missing", {
        method: "PUT",
        body: { content: stackContent },
      });
      expect(unknown.status).toBe(404);
    } finally {
      testApp.close();
    }
  });

  it("rejects notes artifacts for edits and regeneration", async () => {
    const { testApp } = await plannedApp();
    try {
      const { app } = testApp;
      const projectId = testApp.init?.project.id ?? "";
      let notesId = "";
      const opened = openProject(testApp.dir);
      try {
        const notes = await saveArtifactVersion(opened.dbHandle.db, {
          projectId,
          kind: "notes",
          content: { text: "scratch" },
          source: "user",
        });
        notesId = notes.id;
      } finally {
        opened.dbHandle.close();
      }

      const put = await jsonRequest(app, `/api/artifacts/${notesId}`, {
        method: "PUT",
        body: { content: { text: "next" } },
      });
      expect(put.status).toBe(400);
      expect((await readError(put)).error.code).toBe("VALIDATION_ERROR");

      const regenerate = await jsonRequest(app, `/api/artifacts/${notesId}/regenerate`, {
        method: "POST",
        body: {},
      });
      expect(regenerate.status).toBe(400);
      expect((await readError(regenerate)).error.code).toBe("VALIDATION_ERROR");
    } finally {
      testApp.close();
    }
  });

  it("regenerates the tasks artifact via the fake llm", async () => {
    const { testApp, plan } = await plannedApp();
    try {
      const { app } = testApp;
      const tasksId = plan.artifacts.tasks.id;
      const response = await jsonRequest(app, `/api/artifacts/${tasksId}/regenerate`, {
        method: "POST",
        body: { model: "openai/gpt-4.1" },
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        artifact: ArtifactDto;
        tasks: Array<{ id: string; title: string }>;
        staleTaskIds: string[];
      };
      expect(body.artifact.currentVersion).toBe(2);
      expect(body.tasks.find((task) => task.id === "T-01")?.title).toBe(
        "Create invoice (regenerated)",
      );
      expect(body.staleTaskIds).toEqual([]);

      const missing = await jsonRequest(app, "/api/artifacts/art_missing/regenerate", {
        method: "POST",
        body: {},
      });
      expect(missing.status).toBe(404);
    } finally {
      testApp.close();
    }
  });

  it("accepts a missing body for regenerate", async () => {
    const fake = createFakeLlmClient([...validPlanResponses(), JSON.stringify(modifiedTasks)]);
    const testApp = await createTestApp({
      env: { OPENAI_API_KEY: TEST_KEY },
      llmFactory: () => fake,
    });
    try {
      const projectId = testApp.init?.project.id;
      const planResponse = await jsonRequest(testApp.app, `/api/projects/${projectId}/plan`, {
        method: "POST",
        body: {},
      });
      const plan = (await planResponse.json()) as PlanResult;
      const response = await testApp.app.request(
        `/api/artifacts/${plan.artifacts.tasks.id}/regenerate`,
        {
          method: "POST",
          headers: authHeaders({
            Cookie: `eka_csrf=${TEST_CSRF}`,
          }),
        },
      );
      expect(response.status).toBe(200);
    } finally {
      testApp.close();
    }
  });
});
