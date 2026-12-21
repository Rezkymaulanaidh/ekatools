import { join } from "node:path";
import type { TaskStatus } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../../src/db/client";
import { runMigrations } from "../../src/db/migrations";
import { listAuditEvents } from "../../src/db/repositories/audit";
import { insertProject, type ProjectRow } from "../../src/db/repositories/projects";
import { createTask, updateTask } from "../../src/db/repositories/tasks";
import { buildTaskBoard, promoteReadyTasks } from "../../src/workspace/board";
import { makeTempDir, removeDir } from "../helpers";

const dirs: string[] = [];
const handles: DbHandle[] = [];

function tempDir(prefix = "ekatools-board-"): string {
  const dir = makeTempDir(prefix);
  dirs.push(dir);
  return dir;
}

function openDb(dir: string): DbHandle {
  const handle = createDb(join(dir, "state.db"));
  handles.push(handle);
  return handle;
}

async function setup(): Promise<{ handle: DbHandle; project: ProjectRow }> {
  const handle = openDb(tempDir("ekatools-board-db-"));
  runMigrations(handle.raw);
  const project = await insertProject(handle.db, {
    id: "prj_1",
    name: "Demo",
    rootPath: tempDir("ekatools-board-repo-"),
    baseBranch: "main",
    outputLanguage: "en",
    agentDefault: "builtin",
    modelDefault: null,
    budgetTokens: 200000,
    autoApprove: false,
  });
  return { handle, project };
}

async function addTask(
  handle: DbHandle,
  project: ProjectRow,
  id: string,
  opts: { title?: string; dependsOn?: string[]; status?: TaskStatus } = {},
): Promise<void> {
  await createTask(handle.db, project.id, {
    id,
    title: opts.title ?? `Task ${id}`,
    description: `Description for ${id}`,
    acceptance: ["Works"],
    priority: 2,
    estimateRuns: 1,
    requirementIds: [],
    filesHint: [],
    dependsOn: opts.dependsOn ?? [],
  });
  if (opts.status && opts.status !== "backlog") {
    await updateTask(handle.db, id, { status: opts.status });
  }
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of dirs.splice(0)) removeDir(dir);
});

describe("buildTaskBoard", () => {
  it("derives ready and blocked statuses and names blocking dependencies", async () => {
    const { handle, project } = await setup();
    await addTask(handle, project, "T-01", { title: "Create invoice" });
    await addTask(handle, project, "T-02", { title: "Track status", dependsOn: ["T-01"] });
    await addTask(handle, project, "T-03", {
      title: "Email invoice",
      dependsOn: ["T-01"],
      status: "ready",
    });
    await addTask(handle, project, "T-04", { title: "Run agent", status: "running" });
    await addTask(handle, project, "T-05", { title: "Ship it", status: "done" });

    const board = await buildTaskBoard(handle.db, project.id);

    expect(board.projectId).toBe(project.id);
    expect(board.tasks.map((task) => task.id)).toEqual(["T-01", "T-02", "T-03", "T-04", "T-05"]);
    expect(board.tasks[0]?.boardStatus).toBe("ready");
    expect(board.tasks[1]?.boardStatus).toBe("blocked");
    expect(board.tasks[1]?.blockedBy).toEqual([
      { id: "T-01", title: "Create invoice", status: "backlog" },
    ]);
    expect(board.tasks[2]?.boardStatus).toBe("blocked");
    expect(board.tasks[3]?.boardStatus).toBe("running");
    expect(board.tasks[4]?.boardStatus).toBe("done");
    expect(board.counts).toEqual({
      backlog: 0,
      ready: 1,
      running: 1,
      review: 0,
      changes: 0,
      done: 1,
      blocked: 2,
      failed: 0,
      cancelled: 0,
    });
    expect(board.progress).toEqual({ done: 1, total: 5, percent: 20 });
  });

  it("unblocks ready and backlog tasks once dependencies are done", async () => {
    const { handle, project } = await setup();
    await addTask(handle, project, "T-01", { status: "done" });
    await addTask(handle, project, "T-02", { dependsOn: ["T-01"] });
    await addTask(handle, project, "T-03", { dependsOn: ["T-01"], status: "ready" });

    const board = await buildTaskBoard(handle.db, project.id);

    expect(board.tasks[1]?.boardStatus).toBe("ready");
    expect(board.tasks[1]?.blockedBy).toEqual([]);
    expect(board.tasks[2]?.boardStatus).toBe("ready");
    expect(board.counts.ready).toBe(2);
    expect(board.counts.blocked).toBe(0);
  });

  it("returns zero counts and progress for an empty project", async () => {
    const { handle, project } = await setup();

    const board = await buildTaskBoard(handle.db, project.id);

    expect(board.tasks).toEqual([]);
    expect(board.progress).toEqual({ done: 0, total: 0, percent: 0 });
    expect(board.counts).toEqual({
      backlog: 0,
      ready: 0,
      running: 0,
      review: 0,
      changes: 0,
      done: 0,
      blocked: 0,
      failed: 0,
      cancelled: 0,
    });
  });

  it("floors progress percentages", async () => {
    const { handle, project } = await setup();
    await addTask(handle, project, "T-01", { status: "done" });
    await addTask(handle, project, "T-02");
    await addTask(handle, project, "T-03");

    const board = await buildTaskBoard(handle.db, project.id);

    expect(board.progress.percent).toBe(33);
  });
});

describe("promoteReadyTasks", () => {
  it("promotes only unblocked backlog tasks and audits each transition", async () => {
    const { handle, project } = await setup();
    await addTask(handle, project, "T-01", { status: "done" });
    await addTask(handle, project, "T-02", { dependsOn: ["T-01"] });
    await addTask(handle, project, "T-03", { dependsOn: ["T-02"] });
    await addTask(handle, project, "T-04");

    const promoted = await promoteReadyTasks(handle.db, project.id);

    expect(promoted).toEqual(["T-02", "T-04"]);
    const board = await buildTaskBoard(handle.db, project.id);
    const statuses = Object.fromEntries(board.tasks.map((task) => [task.id, task.status]));
    expect(statuses).toEqual({
      "T-01": "done",
      "T-02": "ready",
      "T-03": "backlog",
      "T-04": "ready",
    });

    const events = await listAuditEvents(handle.db, project.id);
    const transitions = events.filter((event) => event.type === "task.status_changed");
    expect(transitions.map((event) => event.payload)).toEqual([
      { taskId: "T-02", from: "backlog", to: "ready", reason: "dependencies_satisfied" },
      { taskId: "T-04", from: "backlog", to: "ready", reason: "dependencies_satisfied" },
    ]);

    const again = await promoteReadyTasks(handle.db, project.id);
    expect(again).toEqual([]);
  });
});
