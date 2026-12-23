import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupDirs, createTestApp, jsonRequest, readError, tempDir } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

interface ProjectBody {
  id: string;
  name: string;
  rootPath: string;
  baseBranch: string;
  outputLanguage: string;
}

interface CreateProjectResponse {
  project: ProjectBody;
  config: { id: string; name: string; outputLanguage: string };
  detection: { git: { isRepo: boolean }; packageManager: string | null };
}

describe("project routes", () => {
  it("lists, creates, fetches and patches a project", async () => {
    const { app, close } = await createTestApp({ init: false });
    try {
      const empty = await jsonRequest(app, "/api/projects");
      expect(empty.status).toBe(200);
      expect(await empty.json()).toEqual({ projects: [] });

      const created = await jsonRequest(app, "/api/projects", {
        method: "POST",
        body: {
          name: "Invoice App",
          idea: "Aplikasi untuk mengelola data invoice",
          outputLanguage: "auto",
        },
      });
      expect(created.status).toBe(201);
      const createdBody = (await created.json()) as CreateProjectResponse;
      expect(createdBody.project.name).toBe("Invoice App");
      expect(createdBody.project.outputLanguage).toBe("id");
      expect(createdBody.config.outputLanguage).toBe("id");
      expect(createdBody.detection.git.isRepo).toBe(false);
      expect(existsSync(join(createdBody.project.rootPath, ".ekatools", "project.json"))).toBe(
        true,
      );

      const conflict = await jsonRequest(app, "/api/projects", {
        method: "POST",
        body: { name: "Duplicate" },
      });
      expect(conflict.status).toBe(409);
      expect((await readError(conflict)).error.code).toBe("CONFLICT_ALREADY_EXISTS");

      const list = await jsonRequest(app, "/api/projects");
      const listed = (await list.json()) as { projects: ProjectBody[] };
      expect(listed.projects).toHaveLength(1);
      expect(listed.projects[0]?.id).toBe(createdBody.project.id);

      const fetched = await jsonRequest(app, `/api/projects/${createdBody.project.id}`);
      expect(fetched.status).toBe(200);
      const fetchedBody = (await fetched.json()) as {
        project: ProjectBody;
        config: { name: string };
      };
      expect(fetchedBody.project.id).toBe(createdBody.project.id);
      expect(fetchedBody.config.name).toBe("Invoice App");

      const patched = await jsonRequest(app, `/api/projects/${createdBody.project.id}`, {
        method: "PATCH",
        body: {
          name: "Renamed App",
          outputLanguage: "en",
          model: { planner: "openai/gpt-4.1" },
        },
      });
      expect(patched.status).toBe(200);
      const patchedBody = (await patched.json()) as {
        project: ProjectBody & { modelDefault: string | null };
        config: {
          name: string;
          outputLanguage: string;
          model: { planner: string | null; executor: string | null };
        };
      };
      expect(patchedBody.project.name).toBe("Renamed App");
      expect(patchedBody.project.outputLanguage).toBe("en");
      expect(patchedBody.project.modelDefault).toBe("openai/gpt-4.1");
      expect(patchedBody.config.name).toBe("Renamed App");
      expect(patchedBody.config.model.planner).toBe("openai/gpt-4.1");

      const projectJson = JSON.parse(
        readFileSync(join(createdBody.project.rootPath, ".ekatools", "project.json"), "utf8"),
      ) as { name: string; outputLanguage: string };
      expect(projectJson.name).toBe("Renamed App");
      expect(projectJson.outputLanguage).toBe("en");
    } finally {
      close();
    }
  });

  it("removes a project from the registry without deleting its files", async () => {
    const { app, close } = await createTestApp({ init: false });
    try {
      const created = await jsonRequest(app, "/api/projects", {
        method: "POST",
        body: { name: "Removable", idea: "Remove me from the registry", outputLanguage: "en" },
      });
      expect(created.status).toBe(201);
      const createdBody = (await created.json()) as CreateProjectResponse;
      const root = createdBody.project.rootPath;

      const removed = await jsonRequest(app, `/api/projects/${createdBody.project.id}`, {
        method: "DELETE",
      });
      expect(removed.status).toBe(204);
      expect(existsSync(join(root, ".ekatools", "project.json"))).toBe(true);

      const fetched = await jsonRequest(app, `/api/projects/${createdBody.project.id}`);
      expect(fetched.status).toBe(404);

      const missing = await jsonRequest(app, "/api/projects/prj_missing", {
        method: "DELETE",
      });
      expect(missing.status).toBe(404);
    } finally {
      close();
    }
  });

  it("returns 404 for unknown project ids", async () => {
    const { app, close } = await createTestApp();
    try {
      const response = await jsonRequest(app, "/api/projects/prj_unknown");
      expect(response.status).toBe(404);
      expect((await readError(response)).error.code).toBe("NOT_FOUND");
    } finally {
      close();
    }
  });

  it("rejects unknown fields and invalid JSON bodies", async () => {
    const { app, close } = await createTestApp({ init: false });
    try {
      const unknownField = await jsonRequest(app, "/api/projects", {
        method: "POST",
        body: { name: "Demo", extra: true },
      });
      expect(unknownField.status).toBe(400);
      const error = await readError(unknownField);
      expect(error.error.code).toBe("VALIDATION_ERROR");
      expect(Array.isArray((error.error.details as { issues: string[] }).issues)).toBe(true);

      const invalidJson = await jsonRequest(app, "/api/projects", {
        method: "POST",
        rawBody: "{not json",
      });
      expect(invalidJson.status).toBe(400);
      expect((await readError(invalidJson)).error.code).toBe("VALIDATION_ERROR");

      const missingName = await jsonRequest(app, "/api/projects", {
        method: "POST",
        body: {},
      });
      expect(missingName.status).toBe(400);
      expect((await readError(missingName)).error.code).toBe("VALIDATION_ERROR");
    } finally {
      close();
    }
  });

  it("supports a relative path and spaced unicode project roots", async () => {
    const dir = tempDir("eka proj ü ");
    const { app, close } = await createTestApp({ projectRoot: dir, init: false });
    try {
      const created = await jsonRequest(app, "/api/projects", {
        method: "POST",
        body: { name: "Nested App", path: "sub dir" },
      });
      expect(created.status).toBe(201);
      const body = (await created.json()) as CreateProjectResponse;
      expect(body.project.rootPath).toBe(resolve(dir, "sub dir"));
      expect(existsSync(join(body.project.rootPath, ".ekatools", "state.db"))).toBe(true);

      const unknownRoute = await jsonRequest(app, "/api/does-not-exist");
      expect(unknownRoute.status).toBe(404);
      expect((await readError(unknownRoute)).error.code).toBe("NOT_FOUND");
    } finally {
      close();
    }
  });
});
