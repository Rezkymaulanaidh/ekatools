import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createDb, type DbHandle } from "../../src/db/client";
import { runMigrations } from "../../src/db/migrations";
import {
  getArtifactById,
  getArtifactByKind,
  getArtifactVersion,
  listArtifacts,
  listArtifactVersions,
  saveArtifactVersion,
} from "../../src/db/repositories/artifacts";
import {
  getProjectById,
  getProjectByRootPath,
  insertProject,
  listProjects,
  type NewProjectRow,
  type ProjectRow,
  updateProject,
} from "../../src/db/repositories/projects";
import {
  deleteSetting,
  getJsonSetting,
  getSetting,
  setJsonSetting,
  setSetting,
} from "../../src/db/repositories/settings";
import {
  createTask,
  getTaskById,
  listTasks,
  markTasksStale,
  replaceTasksForProject,
  updateTask,
} from "../../src/db/repositories/tasks";
import { makeTempDir, removeDir } from "../helpers";

const tempDirs: string[] = [];
const handles: DbHandle[] = [];

function freshDb(): DbHandle {
  const dir = makeTempDir();
  tempDirs.push(dir);
  const handle = createDb(join(dir, "state.db"));
  runMigrations(handle.raw);
  handles.push(handle);
  return handle;
}

afterEach(() => {
  for (const handle of handles.splice(0)) {
    handle.close();
  }
  for (const dir of tempDirs.splice(0)) {
    removeDir(dir);
  }
});

function newProject(overrides: Partial<NewProjectRow> = {}): NewProjectRow {
  return {
    id: "prj_test",
    name: "Test Project",
    rootPath: "/tmp/prj_test",
    baseBranch: "main",
    outputLanguage: "en",
    agentDefault: "builtin",
    modelDefault: null,
    budgetTokens: 200000,
    autoApprove: false,
    ...overrides,
  };
}

async function seedProject(
  handle: DbHandle,
  overrides: Partial<NewProjectRow> = {},
): Promise<ProjectRow> {
  return insertProject(handle.db, newProject(overrides));
}

const taskBase = {
  title: "Task",
  description: "Description",
  acceptance: ["Works"],
  priority: 2,
  estimateRuns: 1,
  requirementIds: ["R-01"],
  filesHint: ["src/index.ts"],
};

describe("projects repository", () => {
  it("inserts, gets, lists and updates projects", async () => {
    const handle = freshDb();
    const inserted = await seedProject(handle);
    expect(inserted.createdAt).toBeTruthy();
    expect(inserted.updatedAt).toBe(inserted.createdAt);
    expect(inserted.autoApprove).toBe(false);

    const byId = await getProjectById(handle.db, "prj_test");
    expect(byId?.name).toBe("Test Project");
    expect(byId?.autoApprove).toBe(false);

    const byRoot = await getProjectByRootPath(handle.db, "/tmp/prj_test");
    expect(byRoot?.id).toBe("prj_test");

    expect(await listProjects(handle.db)).toHaveLength(1);

    const updated = await updateProject(handle.db, "prj_test", {
      name: "Renamed",
      autoApprove: true,
      modelDefault: "openai/gpt-4.1",
    });
    expect(updated?.name).toBe("Renamed");
    expect(updated?.autoApprove).toBe(true);
    expect(updated?.modelDefault).toBe("openai/gpt-4.1");
    expect((updated?.updatedAt ?? "") >= inserted.updatedAt).toBe(true);
  });

  it("rejects duplicate root paths with a conflict error", async () => {
    const handle = freshDb();
    await seedProject(handle);
    await expect(
      insertProject(handle.db, newProject({ id: "prj_other", name: "Other" })),
    ).rejects.toMatchObject({ code: "CONFLICT_ALREADY_EXISTS" });
  });
});

describe("settings repository", () => {
  it("gets, sets, deletes and round-trips JSON settings", async () => {
    const handle = freshDb();
    expect(await getSetting(handle.db, "missing")).toBeUndefined();

    await setSetting(handle.db, "theme", "dark");
    expect(await getSetting(handle.db, "theme")).toBe("dark");
    await setSetting(handle.db, "theme", "light");
    expect(await getSetting(handle.db, "theme")).toBe("light");
    await deleteSetting(handle.db, "theme");
    expect(await getSetting(handle.db, "theme")).toBeUndefined();

    const schema = z.object({ model: z.string(), stale: z.array(z.string()) });
    await setJsonSetting(handle.db, "last_plan", {
      model: "openai/gpt-4.1",
      stale: ["T-01"],
    });
    expect(await getJsonSetting(handle.db, "last_plan", schema)).toEqual({
      model: "openai/gpt-4.1",
      stale: ["T-01"],
    });
    expect(await getJsonSetting(handle.db, "missing", schema)).toBeUndefined();
  });
});

describe("artifacts repository", () => {
  it("saves artifact versions and retains history", async () => {
    const handle = freshDb();
    await seedProject(handle);

    const v1 = await saveArtifactVersion(handle.db, {
      projectId: "prj_test",
      kind: "prd",
      content: { problem: "original", version: 1 },
      source: "model",
      model: "openai/gpt-4.1",
      promptHash: "abc123",
    });
    expect(v1.id.startsWith("art_")).toBe(true);
    expect(v1.currentVersion).toBe(1);
    expect(v1.kind).toBe("prd");
    expect(v1.content).toMatchObject({ problem: "original", version: 1 });

    const v2 = await saveArtifactVersion(handle.db, {
      projectId: "prj_test",
      kind: "prd",
      content: { version: 99, problem: "updated" },
      source: "user",
    });
    expect(v2.id).toBe(v1.id);
    expect(v2.currentVersion).toBe(2);
    expect(v2.content).toMatchObject({ problem: "updated", version: 2 });

    const byId = await getArtifactById(handle.db, v1.id);
    expect(byId?.currentVersion).toBe(2);
    expect(byId?.content).toMatchObject({ version: 2 });

    const byKind = await getArtifactByKind(handle.db, "prj_test", "prd");
    expect(byKind?.id).toBe(v1.id);
    expect(await listArtifacts(handle.db, "prj_test")).toHaveLength(1);

    const versions = await listArtifactVersions(handle.db, v1.id);
    expect(versions.map((version) => version.version)).toEqual([2, 1]);
    expect(versions[0]?.source).toBe("user");
    expect(versions[1]?.source).toBe("model");
    expect(versions[1]?.model).toBe("openai/gpt-4.1");
    expect(versions[1]?.promptHash).toBe("abc123");

    const first = await getArtifactVersion(handle.db, v1.id, 1);
    expect(first?.content).toMatchObject({ problem: "original", version: 1 });
    expect(first?.meta.version).toBe(1);
    expect(await getArtifactVersion(handle.db, v1.id, 99)).toBeUndefined();
  });
});

describe("tasks repository", () => {
  it("replaces tasks, preserves status by id and syncs dependencies", async () => {
    const handle = freshDb();
    await seedProject(handle);

    let tasks = await replaceTasksForProject(handle.db, "prj_test", [
      { ...taskBase, id: "T-01", title: "First", dependsOn: [] },
      { ...taskBase, id: "T-02", title: "Second", dependsOn: ["T-01"] },
    ]);
    expect(tasks.map((task) => task.id)).toEqual(["T-01", "T-02"]);
    expect(tasks[0]?.status).toBe("backlog");
    expect(tasks[1]?.dependsOn).toEqual(["T-01"]);
    expect(tasks[1]?.requirementIds).toEqual(["R-01"]);
    expect(tasks[1]?.acceptance).toEqual(["Works"]);
    expect(tasks[1]?.filesHint).toEqual(["src/index.ts"]);
    expect(tasks[1]?.stale).toBe(false);

    await updateTask(handle.db, "T-01", { status: "running" });

    tasks = await replaceTasksForProject(handle.db, "prj_test", [
      { ...taskBase, id: "T-01", title: "First updated", dependsOn: [] },
      { ...taskBase, id: "T-03", title: "Third", dependsOn: ["T-01"] },
    ]);
    expect(tasks.map((task) => task.id)).toEqual(["T-01", "T-03"]);
    expect(tasks[0]?.title).toBe("First updated");
    expect(tasks[0]?.status).toBe("running");
    expect(tasks[1]?.dependsOn).toEqual(["T-01"]);
    expect(await getTaskById(handle.db, "T-02")).toBeUndefined();
  });

  it("marks targeted and all tasks stale", async () => {
    const handle = freshDb();
    await seedProject(handle);
    await replaceTasksForProject(handle.db, "prj_test", [
      { ...taskBase, id: "T-01", dependsOn: [] },
      { ...taskBase, id: "T-02", dependsOn: [] },
      { ...taskBase, id: "T-03", dependsOn: [] },
    ]);
    await updateTask(handle.db, "T-01", { status: "done" });
    await updateTask(handle.db, "T-02", { status: "ready" });

    const targeted = await markTasksStale(handle.db, "prj_test", ["T-01", "T-02"]);
    expect(targeted).toEqual(["T-02"]);
    const afterTargeted = await listTasks(handle.db, "prj_test");
    expect(afterTargeted.find((task) => task.id === "T-01")?.stale).toBe(false);
    expect(afterTargeted.find((task) => task.id === "T-02")?.stale).toBe(true);

    const all = await markTasksStale(handle.db, "prj_test", "all");
    expect([...all].sort()).toEqual(["T-01", "T-02", "T-03"]);
    const afterAll = await listTasks(handle.db, "prj_test");
    expect(afterAll.every((task) => task.stale)).toBe(true);
  });

  it("updates task dependencies and creates tasks", async () => {
    const handle = freshDb();
    await seedProject(handle);
    await replaceTasksForProject(handle.db, "prj_test", [
      { ...taskBase, id: "T-01", dependsOn: [] },
      { ...taskBase, id: "T-02", dependsOn: [] },
    ]);

    const updated = await updateTask(handle.db, "T-02", {
      dependsOn: ["T-01"],
      title: "Renamed",
      risk: "high",
      complexity: "medium",
    });
    expect(updated?.dependsOn).toEqual(["T-01"]);
    expect(updated?.title).toBe("Renamed");
    expect(updated?.risk).toBe("high");
    expect(updated?.complexity).toBe("medium");
    expect(await updateTask(handle.db, "T-99", { title: "Missing" })).toBeUndefined();

    const created = await createTask(handle.db, "prj_test", {
      title: "Created",
      description: "From CLI",
      acceptance: ["Exists"],
      priority: 3,
      estimateRuns: 2,
      requirementIds: ["R-01"],
      filesHint: [],
      dependsOn: ["T-01"],
      risk: "low",
      complexity: "high",
    });
    expect(created.id).toMatch(/^tsk_[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(created.status).toBe("backlog");
    expect(created.dependsOn).toEqual(["T-01"]);
    expect(created.risk).toBe("low");
    expect(created.complexity).toBe("high");

    const injected = await createTask(handle.db, "prj_test", {
      id: "T-10",
      title: "Injected",
      description: "Explicit id",
      acceptance: ["Exists"],
      priority: 1,
      estimateRuns: 1,
      requirementIds: [],
      filesHint: [],
      dependsOn: [],
    });
    expect(injected.id).toBe("T-10");

    const listed = await listTasks(handle.db, "prj_test");
    expect(listed.map((task) => task.id).sort()).toEqual(
      ["T-01", "T-02", "T-10", created.id].sort(),
    );
  });
});
