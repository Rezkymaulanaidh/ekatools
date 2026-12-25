import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupDirs, createTestApp, jsonRequest, tempDir } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

interface ProjectBody {
  id: string;
  name: string;
  rootPath: string;
}

interface CreatedProject {
  project: ProjectBody;
  template: { id: string } | null;
}

describe("multi-project workspace routes", () => {
  it("registers nested projects and isolates project-scoped resources", async () => {
    const rootDir = tempDir("eka-workspace-server-");
    const { app, close } = await createTestApp({ projectRoot: rootDir });
    try {
      const projects = (await (await jsonRequest(app, "/api/projects")).json()) as {
        projects: ProjectBody[];
      };
      expect(projects.projects).toHaveLength(1);
      const rootProject = projects.projects[0];
      if (!rootProject) throw new Error("Expected root project");

      const created = await jsonRequest(app, "/api/projects", {
        method: "POST",
        body: { name: "Nested API", path: "apps/nested", template: "hono-api" },
      });
      expect(created.status).toBe(201);
      const nested = (await created.json()) as CreatedProject;
      expect(nested.project.rootPath).toBe(join(rootDir, "apps/nested"));
      expect(nested.template?.id).toBe("hono-api");
      expect(existsSync(join(nested.project.rootPath, "src", "index.ts"))).toBe(true);
      expect(existsSync(join(nested.project.rootPath, ".ekatools", "state.db"))).toBe(true);

      const listed = (await (await jsonRequest(app, "/api/projects")).json()) as {
        projects: ProjectBody[];
      };
      expect(listed.projects.map((p) => p.id).sort()).toEqual(
        [rootProject.id, nested.project.id].sort(),
      );

      const nestedArtifacts = (await (
        await jsonRequest(app, `/api/projects/${nested.project.id}/artifacts`)
      ).json()) as { artifacts: Array<{ kind: string }> };
      expect(nestedArtifacts.artifacts.map((a) => a.kind).sort()).toEqual(["stack", "tasks"]);
      const rootArtifacts = (await (
        await jsonRequest(app, `/api/projects/${rootProject.id}/artifacts`)
      ).json()) as { artifacts: unknown[] };
      expect(rootArtifacts.artifacts).toEqual([]);

      const nestedTasks = (await (
        await jsonRequest(app, `/api/projects/${nested.project.id}/tasks`)
      ).json()) as { tasks: Array<{ id: string; title: string }> };
      expect(nestedTasks.tasks.map((t) => t.id)).toEqual(["T-01", "T-02", "T-03", "T-04"]);
      const rootTasks = (await (
        await jsonRequest(app, `/api/projects/${rootProject.id}/tasks`)
      ).json()) as { tasks: unknown[] };
      expect(rootTasks.tasks).toEqual([]);

      const firstTask = nestedTasks.tasks[0];
      if (!firstTask) throw new Error("Expected first nested task");
      const patched = await jsonRequest(app, `/api/tasks/${firstTask.id}`, {
        method: "PATCH",
        body: { title: "Updated nested task" },
      });
      expect(patched.status).toBe(200);

      const board = await jsonRequest(app, `/api/projects/${nested.project.id}/board`);
      expect(board.status).toBe(200);

      const nestedChat = await jsonRequest(app, "/api/chat/sessions", {
        method: "POST",
        body: { projectId: nested.project.id, title: "Nested chat" },
      });
      expect(nestedChat.status).toBe(201);
      const nestedChatBody = (await nestedChat.json()) as { session: { id: string } };

      const rootChats = (await (
        await jsonRequest(app, `/api/chat/sessions?projectId=${rootProject.id}`)
      ).json()) as { sessions: unknown[] };
      expect(rootChats.sessions).toEqual([]);
      const nestedChats = (await (
        await jsonRequest(app, `/api/chat/sessions?projectId=${nested.project.id}`)
      ).json()) as { sessions: Array<{ id: string }> };
      expect(nestedChats.sessions.map((s) => s.id)).toEqual([nestedChatBody.session.id]);

      const nestedRuns = await jsonRequest(app, `/api/runs?projectId=${nested.project.id}`);
      expect(nestedRuns.status).toBe(200);
      expect(await nestedRuns.json()).toEqual({ runs: [] });
    } finally {
      close();
    }
  });

  it("removes a nested project from the workspace registry without deleting files", async () => {
    const rootDir = tempDir("eka-workspace-remove-");
    const { app, close } = await createTestApp({ projectRoot: rootDir });
    try {
      const created = await jsonRequest(app, "/api/projects", {
        method: "POST",
        body: { name: "Nested", path: "nested" },
      });
      expect(created.status).toBe(201);
      const nested = (await created.json()) as CreatedProject;

      const removed = await jsonRequest(app, `/api/projects/${nested.project.id}`, {
        method: "DELETE",
      });
      expect(removed.status).toBe(204);
      expect(existsSync(join(nested.project.rootPath, ".ekatools", "project.json"))).toBe(true);
      expect(existsSync(join(nested.project.rootPath, ".ekatools", "state.db"))).toBe(true);

      const fetched = await jsonRequest(app, `/api/projects/${nested.project.id}`);
      expect(fetched.status).toBe(404);
      const listed = (await (await jsonRequest(app, "/api/projects")).json()) as {
        projects: ProjectBody[];
      };
      expect(listed.projects).toHaveLength(1);
      expect(listed.projects[0]?.rootPath).toBe(rootDir);
    } finally {
      close();
    }
  });
});
