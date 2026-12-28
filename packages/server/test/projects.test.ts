import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
  detection: { git: { isRepo: boolean }; packageManager: string | null; framework: string };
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

  it("creates a project from a template preset and seeds preset artifacts and tasks", async () => {
    const { app, close } = await createTestApp({ init: false });
    try {
      const created = await jsonRequest(app, "/api/projects", {
        method: "POST",
        body: { name: "Template API", template: "hono-api" },
      });
      expect(created.status).toBe(201);
      const body = (await created.json()) as CreateProjectResponse & {
        template: { id: string; version: number } | null;
      };
      expect(body.template?.id).toBe("hono-api");
      expect(body.template?.version).toBeGreaterThan(0);
      expect(body.detection.framework).toBe("hono");
      expect(existsSync(join(body.project.rootPath, "src", "index.ts"))).toBe(true);

      const artifacts = await jsonRequest(app, `/api/projects/${body.project.id}/artifacts`);
      expect(artifacts.status).toBe(200);
      const artifactBody = (await artifacts.json()) as {
        artifacts: Array<{ kind: string; content: { version: number } }>;
      };
      expect(artifactBody.artifacts.map((artifact) => artifact.kind).sort()).toEqual([
        "stack",
        "tasks",
      ]);
      expect(artifactBody.artifacts.every((artifact) => artifact.content.version === 1)).toBe(true);

      const tasks = await jsonRequest(app, `/api/projects/${body.project.id}/tasks`);
      expect(tasks.status).toBe(200);
      const taskBody = (await tasks.json()) as { tasks: Array<{ id: string }> };
      expect(taskBody.tasks.map((task) => task.id)).toEqual(["T-01", "T-02", "T-03", "T-04"]);
    } finally {
      close();
    }
  });

  it("rejects unknown templates without creating the target folder", async () => {
    const { app, close } = await createTestApp({ init: false });
    try {
      const response = await jsonRequest(app, "/api/projects", {
        method: "POST",
        body: { name: "Bad Template", path: "bad-template", template: "unknown" },
      });
      expect(response.status).toBe(400);
      expect((await readError(response)).error.code).toBe("VALIDATION_ERROR");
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

  it("archives and restores a project without losing it", async () => {
    const { app, close } = await createTestApp({ init: false });
    try {
      const created = await jsonRequest(app, "/api/projects", {
        method: "POST",
        body: { name: "Archivable", path: "archivable" },
      });
      expect(created.status).toBe(201);
      const { project } = (await created.json()) as {
        project: ProjectBody & { archivedAt: string | null };
      };
      expect(project.archivedAt).toBeNull();

      const archived = await jsonRequest(app, `/api/projects/${project.id}/archive`, {
        method: "POST",
        body: {},
      });
      expect(archived.status).toBe(200);
      const archivedBody = (await archived.json()) as {
        project: ProjectBody & { archivedAt: string | null };
      };
      expect(archivedBody.project.archivedAt).not.toBeNull();

      const active = await jsonRequest(app, "/api/projects");
      expect(((await active.json()) as { projects: ProjectBody[] }).projects).toEqual([]);
      const archivedList = await jsonRequest(app, "/api/projects?archived=true");
      const archivedListBody = (await archivedList.json()) as { projects: ProjectBody[] };
      expect(archivedListBody.projects.map((item) => item.id)).toEqual([project.id]);

      const restored = await jsonRequest(app, `/api/projects/${project.id}/restore`, {
        method: "POST",
        body: {},
      });
      expect(restored.status).toBe(200);
      const restoredBody = (await restored.json()) as {
        project: ProjectBody & { archivedAt: string | null };
      };
      expect(restoredBody.project.archivedAt).toBeNull();
      const activeAgain = await jsonRequest(app, "/api/projects");
      expect(((await activeAgain.json()) as { projects: ProjectBody[] }).projects).toHaveLength(1);
    } finally {
      close();
    }
  });

  it("creates, lists and restores project backups through the API", async () => {
    const dir = tempDir();
    const { app, close } = await createTestApp({ projectRoot: dir, init: false });
    try {
      const created = await jsonRequest(app, "/api/projects", {
        method: "POST",
        body: { name: "Backup API", path: "backup-app" },
      });
      expect(created.status).toBe(201);
      const { project } = (await created.json()) as { project: ProjectBody };
      mkdirSync(join(project.rootPath, "src"), { recursive: true });
      writeFileSync(join(project.rootPath, "src", "main.ts"), "console.log('backup');\n");

      const backupResponse = await jsonRequest(app, `/api/projects/${project.id}/backup`, {
        method: "POST",
        body: {},
      });
      expect(backupResponse.status).toBe(201);
      const { backup } = (await backupResponse.json()) as {
        backup: { id: string; projectId: string; archivePath: string };
      };
      expect(backup.projectId).toBe(project.id);
      expect(existsSync(backup.archivePath)).toBe(true);

      const listed = await jsonRequest(app, `/api/backups?projectId=${project.id}`);
      expect(listed.status).toBe(200);
      const listedBody = (await listed.json()) as { backups: Array<{ id: string }> };
      expect(listedBody.backups.map((item) => item.id)).toEqual([backup.id]);

      const removed = await jsonRequest(app, `/api/projects/${project.id}`, { method: "DELETE" });
      expect(removed.status).toBe(204);

      const restored = await jsonRequest(app, `/api/backups/${backup.id}/restore`, {
        method: "POST",
        body: { targetPath: "restored-app" },
      });
      expect(restored.status).toBe(201);
      const restoredBody = (await restored.json()) as {
        project: ProjectBody;
        targetPath: string;
      };
      expect(restoredBody.project.id).toBe(project.id);
      expect(restoredBody.project.rootPath).toBe(resolve(dir, "restored-app"));
      expect(existsSync(join(restoredBody.targetPath, "src", "main.ts"))).toBe(true);

      const outside = await jsonRequest(app, `/api/backups/${backup.id}/restore`, {
        method: "POST",
        body: { targetPath: "../escape" },
      });
      expect(outside.status).toBe(400);
      expect((await readError(outside)).error.code).toBe("VALIDATION_ERROR");

      const missing = await jsonRequest(app, "/api/backups/missing/restore", {
        method: "POST",
        body: { targetPath: "missing" },
      });
      expect(missing.status).toBe(404);
    } finally {
      close();
    }
  });
});
