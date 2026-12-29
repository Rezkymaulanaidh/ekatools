import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupDirs, createTestApp, jsonRequest, readError } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

interface ProjectBody {
  id: string;
  name: string;
  rootPath: string;
  category: string;
  tags: string[];
}

describe("project organization routes", () => {
  it("creates with category and tags and enriches list/detail", async () => {
    const app = await createTestApp({ init: false });
    try {
      const created = await jsonRequest(app.app, "/api/projects", {
        method: "POST",
        body: { name: "Org", category: "ai-data", tags: ["#ML", "ml", "Data"] },
      });
      expect(created.status).toBe(201);
      const body = (await created.json()) as { project: ProjectBody; config: ProjectBody };
      expect(body.project.category).toBe("ai-data");
      expect(body.project.tags).toEqual(["ml", "data"]);
      expect(body.config.category).toBe("ai-data");

      const list = await jsonRequest(app.app, "/api/projects");
      const listed = (await list.json()) as { projects: ProjectBody[] };
      expect(listed.projects[0]?.category).toBe("ai-data");
      expect(listed.projects[0]?.tags).toEqual(["ml", "data"]);

      const fetched = await jsonRequest(app.app, `/api/projects/${body.project.id}`);
      const fetchedBody = (await fetched.json()) as { project: ProjectBody };
      expect(fetchedBody.project.category).toBe("ai-data");
      expect(fetchedBody.project.tags).toEqual(["ml", "data"]);
    } finally {
      app.close();
    }
  });

  it("applies template default category unless overridden", async () => {
    const app = await createTestApp({ init: false });
    try {
      const templated = await jsonRequest(app.app, "/api/projects", {
        method: "POST",
        body: { name: "API", template: "hono-api" },
      });
      const templatedBody = (await templated.json()) as { project: ProjectBody };
      expect(templatedBody.project.category).toBe("backend-api");
      expect(templatedBody.project.tags).toEqual([]);

      const override = await jsonRequest(app.app, "/api/projects", {
        method: "POST",
        body: { name: "Game", path: "game", category: "game-graphics" },
      });
      expect(override.status).toBe(201);
      const overrideBody = (await override.json()) as { project: ProjectBody };
      expect(overrideBody.project.category).toBe("game-graphics");
    } finally {
      app.close();
    }
  });

  it("updates category and tags through PATCH and config PUT", async () => {
    const app = await createTestApp({ init: false });
    try {
      const created = await jsonRequest(app.app, "/api/projects", {
        method: "POST",
        body: { name: "Editable" },
      });
      const body = (await created.json()) as { project: ProjectBody };

      const patched = await jsonRequest(app.app, `/api/projects/${body.project.id}`, {
        method: "PATCH",
        body: { category: "desktop-app", tags: ["#Tauri", "Rust"] },
      });
      expect(patched.status).toBe(200);
      const patchedBody = (await patched.json()) as {
        project: ProjectBody;
        config: { category: string; tags: string[] };
      };
      expect(patchedBody.project.category).toBe("desktop-app");
      expect(patchedBody.project.tags).toEqual(["tauri", "rust"]);
      expect(patchedBody.config).toMatchObject({
        category: "desktop-app",
        tags: ["tauri", "rust"],
      });

      const configPut = await jsonRequest(app.app, `/api/projects/${body.project.id}/config`, {
        method: "PUT",
        body: { category: "mobile-app", tags: ["Expo"] },
      });
      expect(configPut.status).toBe(200);
      const configBody = (await configPut.json()) as {
        config: { category: string; tags: string[] };
      };
      expect(configBody.config).toMatchObject({ category: "mobile-app", tags: ["expo"] });
      const disk = JSON.parse(
        readFileSync(join(body.project.rootPath, ".ekatools", "project.json"), "utf8"),
      );
      expect(disk).toMatchObject({ category: "mobile-app", tags: ["expo"] });

      const invalid = await jsonRequest(app.app, `/api/projects/${body.project.id}`, {
        method: "PATCH",
        body: { tags: ["a", "b", "c", "d", "e", "f"] },
      });
      expect(invalid.status).toBe(400);
      const error = await readError(invalid);
      expect(error.error.code).toBe("VALIDATION_ERROR");
      expect(JSON.stringify(error)).toContain("at most 5 tags");
    } finally {
      app.close();
    }
  });

  it("keeps unreadable project configs listed with fallback organization", async () => {
    const app = await createTestApp({ init: false });
    try {
      const created = await jsonRequest(app.app, "/api/projects", {
        method: "POST",
        body: { name: "Broken", category: "cli-library", tags: ["tool"] },
      });
      const body = (await created.json()) as { project: ProjectBody };
      writeFileSync(join(body.project.rootPath, ".ekatools", "project.json"), "{not json");

      const list = await jsonRequest(app.app, "/api/projects");
      expect(list.status).toBe(200);
      const listed = (await list.json()) as { projects: ProjectBody[] };
      expect(listed.projects).toHaveLength(1);
      expect(listed.projects[0]).toMatchObject({
        id: body.project.id,
        category: "other",
        tags: [],
      });
    } finally {
      app.close();
    }
  });
});
