import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../../src/db/client";
import { runMigrations } from "../../src/db/migrations";
import { getArtifactByKind } from "../../src/db/repositories/artifacts";
import { createChatSession, listChatSessions } from "../../src/db/repositories/chat";
import { deleteProject, getProjectById, listProjects } from "../../src/db/repositories/projects";
import { listTasks } from "../../src/db/repositories/tasks";
import { registerWorkspaceProject, removeProjectFromWorkspace } from "../../src/projects/workspace";
import { makeTempDir, removeDir } from "../helpers";

const dirs: string[] = [];
const handles: DbHandle[] = [];

function temp(): string {
  const dir = makeTempDir("eka-workspace-");
  dirs.push(dir);
  return dir;
}

function workspaceDb(root: string): DbHandle {
  const handle = createDb(join(root, ".ekatools", "state.db"));
  handles.push(handle);
  runMigrations(handle.raw);
  return handle;
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of dirs.splice(0)) removeDir(dir);
});

describe("workspace project registry", () => {
  it("registers multiple projects with isolated state and removes without deleting files", async () => {
    const workspaceRoot = temp();
    const handle = workspaceDb(workspaceRoot);
    const alpha = await registerWorkspaceProject(handle.db, {
      workspaceRoot,
      rootPath: "alpha",
      name: "Alpha",
      idea: "Alpha idea",
    });
    const beta = await registerWorkspaceProject(handle.db, {
      workspaceRoot,
      rootPath: "beta",
      name: "Beta",
      idea: "Beta idea",
    });

    expect(alpha.project.rootPath).toBe(join(workspaceRoot, "alpha"));
    expect(beta.project.rootPath).toBe(join(workspaceRoot, "beta"));
    expect(existsSync(join(alpha.project.rootPath, ".ekatools", "state.db"))).toBe(true);
    expect(existsSync(join(alpha.project.rootPath, ".ekatools", "project.json"))).toBe(true);
    expect(
      readFileSync(join(beta.project.rootPath, ".ekatools", "project.json"), "utf8"),
    ).toContain("Beta");

    const alphaChat = await createChatSession(handle.db, {
      projectId: alpha.project.id,
      title: "Alpha chat",
    });
    expect((await listChatSessions(handle.db, alpha.project.id)).map((s) => s.id)).toEqual([
      alphaChat.id,
    ]);
    expect(await listChatSessions(handle.db, beta.project.id)).toEqual([]);

    const duplicate = registerWorkspaceProject(handle.db, {
      workspaceRoot,
      rootPath: "alpha",
      name: "Duplicate",
    });
    await expect(duplicate).rejects.toMatchObject({ code: "CONFLICT_ALREADY_EXISTS" });

    expect(await removeProjectFromWorkspace(handle.db, alpha.project.id)).toBe(true);
    expect(await getProjectById(handle.db, alpha.project.id)).toBeUndefined();
    expect((await listProjects(handle.db)).map((p) => p.id)).toEqual([beta.project.id]);
    expect(existsSync(join(alpha.project.rootPath, ".ekatools", "project.json"))).toBe(true);
    expect(existsSync(join(alpha.project.rootPath, ".ekatools", "state.db"))).toBe(true);
    expect(await removeProjectFromWorkspace(handle.db, "prj_missing")).toBe(false);
    expect((await getProjectById(handle.db, beta.project.id))?.name).toBe("Beta");
  });

  it("seeds template preset artifacts and tasks only for the new workspace project", async () => {
    const workspaceRoot = temp();
    const handle = workspaceDb(workspaceRoot);
    const plain = await registerWorkspaceProject(handle.db, {
      workspaceRoot,
      rootPath: "plain",
      name: "Plain",
    });
    const seeded = await registerWorkspaceProject(handle.db, {
      workspaceRoot,
      rootPath: "api",
      name: "API",
      template: "hono-api",
    });

    expect(seeded.template?.id).toBe("hono-api");
    expect(existsSync(join(seeded.project.rootPath, "src", "index.ts"))).toBe(true);
    const seededArtifacts = await Promise.all([
      getArtifactByKind(handle.db, seeded.project.id, "stack"),
      getArtifactByKind(handle.db, seeded.project.id, "tasks"),
    ]);
    expect(seededArtifacts.every((artifact) => artifact !== undefined)).toBe(true);
    const seededTasks = await listTasks(handle.db, seeded.project.id);
    expect(seededTasks.map((task) => task.id)).toEqual(["T-01", "T-02", "T-03", "T-04"]);
    expect(await getArtifactByKind(handle.db, plain.project.id, "stack")).toBeUndefined();
    expect(await listTasks(handle.db, plain.project.id)).toEqual([]);

    await deleteProject(handle.db, plain.project.id);
  });
});
