import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultProjectConfig, EkaError, MANAGED_GITIGNORE_BLOCK } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../../src/db/client";
import { runMigrations } from "../../src/db/migrations";
import { acquireTaskLock, getTaskLock, releaseTaskLock } from "../../src/db/repositories/locks";
import { insertProject, type ProjectRow } from "../../src/db/repositories/projects";
import { createTask, updateTask } from "../../src/db/repositories/tasks";
import {
  assertWipCapacity,
  detectTaskConflictWarnings,
  enqueueApprovedTask,
  getMergeQueue,
  processMergeQueue,
} from "../../src/workspace/execution";
import { startTaskWorktree } from "../../src/workspace/manager";
import { makeGitRepo, makeTempDir, removeDir, runGit } from "../helpers";

const dirs: string[] = [];
const handles: DbHandle[] = [];
function temp(prefix = "ekatools-exec-"): string {
  const dir = makeTempDir(prefix);
  dirs.push(dir);
  return dir;
}
function openDb(): DbHandle {
  const handle = createDb(join(temp(), "state.db"));
  handles.push(handle);
  return handle;
}
async function setup(): Promise<{ handle: DbHandle; project: ProjectRow; root: string }> {
  const root = temp();
  makeGitRepo(root);
  writeFileSync(join(root, ".gitignore"), `${MANAGED_GITIGNORE_BLOCK}\n`);
  runGit(root, ["add", ".gitignore"]);
  runGit(root, ["-c", "commit.gpgsign=false", "commit", "-m", "chore: init"]);
  const handle = openDb();
  runMigrations(handle.raw);
  const project = await insertProject(handle.db, {
    id: "prj_1",
    name: "Demo",
    rootPath: root,
    baseBranch: "main",
    outputLanguage: "en",
    agentDefault: "builtin",
    modelDefault: null,
    budgetTokens: 200000,
    autoApprove: false,
  });
  return { handle, project, root };
}
async function makeTask(handle: DbHandle, projectId: string, id: string, filesHint: string[] = []) {
  return createTask(handle.db, projectId, {
    id,
    title: `Task ${id}`,
    description: "Do work",
    acceptance: ["Works"],
    priority: 1,
    estimateRuns: 1,
    requirementIds: [],
    filesHint,
    dependsOn: [],
  });
}
async function expectEkaError(promise: Promise<unknown>, code: string): Promise<EkaError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(EkaError);
    expect((error as EkaError).code).toBe(code);
    return error as EkaError;
  }
  throw new Error(`Expected ${code}`);
}
afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of dirs.splice(0)) removeDir(dir);
});

describe("task locks and execution controls", () => {
  it("acquires, rejects conflicting owners, releases, and reclaims expired locks", async () => {
    const { handle, project } = await setup();
    await makeTask(handle, project.id, "T-01");
    const lock = await acquireTaskLock(handle.db, {
      taskId: "T-01",
      owner: "run_1",
      ttlMinutes: 10,
      now: new Date("2026-12-31T00:00:00.000Z"),
    });
    expect(lock.owner).toBe("run_1");
    expect(lock.expiresAt).toBe("2026-12-31T00:10:00.000Z");

    await expectEkaError(
      acquireTaskLock(handle.db, {
        taskId: "T-01",
        owner: "run_2",
        ttlMinutes: 10,
        now: new Date("2026-12-31T00:05:00.000Z"),
      }),
      "CONFLICT_TASK_LOCKED",
    );
    expect(await releaseTaskLock(handle.db, "T-01", "wrong-owner")).toBe(false);
    expect(await releaseTaskLock(handle.db, "T-01", "run_1")).toBe(true);
    expect(await getTaskLock(handle.db, "T-01")).toBeUndefined();

    await acquireTaskLock(handle.db, {
      taskId: "T-01",
      owner: "run_old",
      ttlMinutes: 1,
      now: new Date("2026-12-31T00:00:00.000Z"),
    });
    const reclaimed = await acquireTaskLock(handle.db, {
      taskId: "T-01",
      owner: "run_new",
      ttlMinutes: 5,
      now: new Date("2026-12-31T01:00:00.000Z"),
    });
    expect(reclaimed.owner).toBe("run_new");
  });

  it("enforces the WIP limit from execution config", async () => {
    const { handle, project } = await setup();
    const task1 = await makeTask(handle, project.id, "T-01");
    await makeTask(handle, project.id, "T-02");
    await updateTask(handle.db, task1.id, { status: "running" });
    const config = defaultProjectConfig({
      id: project.id,
      name: project.name,
      execution: { maxConcurrentTasks: 2, maxWipTasks: 1, lockTtlMinutes: 120, mergeQueue: true },
    });
    const error = await expectEkaError(
      assertWipCapacity({ db: handle.db, project, taskId: "T-02", config }),
      "CONFLICT_WIP_LIMIT",
    );
    expect(error.details).toMatchObject({ maxWipTasks: 1, activeTaskIds: ["T-01"] });
  });

  it("warns about overlapping files with another active task before starting", async () => {
    const { handle, project } = await setup();
    const first = await makeTask(handle, project.id, "T-01", ["src/a.ts"]);
    await startTaskWorktree({ db: handle.db, project, task: first });
    const second = await makeTask(handle, project.id, "T-02", ["src/a.ts"]);
    const warnings = await detectTaskConflictWarnings({
      db: handle.db,
      project,
      task: second,
    });
    expect(warnings.join(" ")).toContain("T-01");
    expect(warnings.join(" ")).toContain("src/a.ts");
    const started = await startTaskWorktree({ db: handle.db, project, task: second });
    expect(started.warnings.join(" ")).toContain("src/a.ts");
  });
});

describe("merge queue", () => {
  it("enqueues an approved task and processes it in order", async () => {
    const { handle, project, root } = await setup();
    const task = await makeTask(handle, project.id, "T-01");
    const started = await startTaskWorktree({ db: handle.db, project, task });
    writeFileSync(join(started.worktree.worktreePath, "feature.txt"), "hello\n");

    const queued = await enqueueApprovedTask({ db: handle.db, project, taskId: task.id });
    expect(queued.status).toBe("queued");
    expect(queued.position).toBe(1);
    expect((await getMergeQueue(handle.db, project.id)).map((item) => item.id)).toEqual([
      queued.id,
    ]);
    expect((await enqueueApprovedTask({ db: handle.db, project, taskId: task.id })).id).toBe(
      queued.id,
    );

    const result = await processMergeQueue({ db: handle.db, project });
    expect(result.processed).toHaveLength(1);
    expect(result.processed[0]).toMatchObject({ taskId: task.id, status: "merged" });
    expect(existsSync(join(root, "feature.txt"))).toBe(true);
    expect((await getMergeQueue(handle.db, project.id))[0]?.status).toBe("merged");
  });
});
