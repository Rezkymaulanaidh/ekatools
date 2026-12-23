import { readProjectConfig } from "@ekatools/core";
import type { ProjectConfig } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupDirs, createTestApp, jsonRequest, readError } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

describe("project-scoped config routes", () => {
  it("reads and writes project config and syncs the project row", async () => {
    const { app, init, dir, close } = await createTestApp();
    try {
      const projectId = init?.project.id ?? "";
      const fetched = await jsonRequest(app, `/api/projects/${projectId}/config`);
      expect(fetched.status).toBe(200);
      expect(((await fetched.json()) as { config: ProjectConfig }).config.name).toBe("Invoice App");

      const updated = await jsonRequest(app, `/api/projects/${projectId}/config`, {
        method: "PUT",
        body: {
          name: "Renamed App",
          budget: { usdPerDay: 25 },
          policy: { mode: "permissive" },
          preview: { port: 4321 },
          model: { executor: "openai/gpt-4.1" },
        },
      });
      expect(updated.status).toBe(200);
      const body = (await updated.json()) as { config: ProjectConfig };
      expect(body.config).toMatchObject({
        name: "Renamed App",
        budget: { tokensPerRun: expect.any(Number), usdPerDay: 25 },
        policy: { mode: "permissive" },
        preview: { port: 4321 },
        model: { planner: null, executor: "openai/gpt-4.1" },
      });

      expect(readProjectConfig(dir)).toMatchObject({
        name: "Renamed App",
        budget: { usdPerDay: 25 },
      });

      const project = await jsonRequest(app, `/api/projects/${projectId}`);
      const projectBody = (await project.json()) as {
        project: { name: string; modelDefault: string | null };
      };
      expect(projectBody.project.name).toBe("Renamed App");
      expect(projectBody.project.modelDefault).toBe("openai/gpt-4.1");

      const legacy = await jsonRequest(app, "/api/config");
      expect(((await legacy.json()) as { config: ProjectConfig }).config.name).toBe("Renamed App");
    } finally {
      close();
    }
  });

  it("returns 404 for unknown project ids", async () => {
    const { app, close } = await createTestApp();
    try {
      const response = await jsonRequest(app, "/api/projects/missing/config");
      expect(response.status).toBe(404);
      expect((await readError(response)).error.code).toBe("NOT_FOUND");
    } finally {
      close();
    }
  });
});
