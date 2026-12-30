import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createBuiltinRegistry,
  createDb,
  createRun,
  createTask,
  type DbHandle,
  getRunById,
  getTaskById,
  insertProject,
  type ProjectRow,
  runMigrations,
  updateTask,
  writeProjectConfig,
} from "@ekatools/core";
import { defaultProjectConfig, MANAGED_GITIGNORE_BLOCK } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import type { RouteContext } from "../src/routes/context";
import { RunRegistry } from "../src/runs/store";
import { cleanupDirs, tempDir } from "./helpers";

const handles: DbHandle[] = [];

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  cleanupDirs();
});

function git(dir: string, args: string[]): string {
  const proc = Bun.spawnSync(["git", "-C", dir, ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${proc.stderr.toString()}`);
  }
  return proc.stdout.toString().trim();
}

function makeIgnoredRepo(dir: string): void {
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Test User"]);
  writeFileSync(join(dir, ".gitignore"), `${MANAGED_GITIGNORE_BLOCK}\n`);
  writeFileSync(join(dir, "README.md"), "# test\n");
  git(dir, ["add", ".gitignore", "README.md"]);
  git(dir, ["-c", "commit.gpgsign=false", "commit", "-m", "initial"]);
}

async function makeFixture(): Promise<{
  handle: DbHandle;
  repoDir: string;
  project: ProjectRow;
  ctx: RouteContext;
}> {
  const repoDir = tempDir("eka-registry-repo-");
  const dbDir = tempDir("eka-registry-db-");
  mkdirSync(repoDir, { recursive: true });
  makeIgnoredRepo(repoDir);
  const handle = createDb(join(dbDir, "state.db"));
  handles.push(handle);
  runMigrations(handle.raw);
  const project = await insertProject(handle.db, {
    id: "prj_registry",
    name: "Registry Test",
    rootPath: repoDir,
    baseBranch: "main",
    outputLanguage: "en",
    agentDefault: "builtin",
    modelDefault: null,
    budgetTokens: 100000,
    autoApprove: false,
  });
  writeProjectConfig(repoDir, defaultProjectConfig({ id: project.id, name: project.name }));
  const ctx: RouteContext = {
    db: handle.db,
    projectRoot: repoDir,
    env: {},
    homeDir: tempDir("eka-registry-home-"),
    now: () => Date.now(),
    token: "token",
    csrfToken: "csrf",
    version: "test",
    pluginRegistry: createBuiltinRegistry(),
  };
  return { handle, repoDir, project, ctx };
}

async function createReadyRun(
  handle: DbHandle,
  project: ProjectRow,
  taskId: string,
): Promise<{ taskId: string; runId: string }> {
  const task = await createTask(handle.db, project.id, {
    id: taskId,
    title: `Task ${taskId}`,
    description: "Task for registry tests",
    acceptance: ["done"],
    priority: 1,
    estimateRuns: 1,
    requirementIds: [],
    filesHint: [],
    dependsOn: [],
  });
  const run = await createRun(handle.db, {
    taskId: task.id,
    agent: "builtin",
    queueSource: "manual",
  });
  return { taskId: task.id, runId: run.id };
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("waitFor timed out");
}

describe("RunRegistry completion hooks", () => {
  it("tracks active runs and invokes finish listeners after active removal", async () => {
    const { handle, project, ctx } = await makeFixture();
    const registry = new RunRegistry(ctx);
    const { taskId, runId } = await createReadyRun(handle, project, "T-01");
    await updateTask(handle.db, taskId, { status: "running" });

    const gate = deferred<{ status: "succeeded"; exitCode: number }>();
    let listenerSawInactive = false;
    let listenerCalls = 0;
    const unsubscribe = registry.onRunFinished((finishedRunId) => {
      listenerCalls += 1;
      if (finishedRunId === runId && registry.activeCount() === 0 && !registry.isRunning(runId)) {
        listenerSawInactive = true;
      }
    });

    expect(registry.activeCount()).toBe(0);
    expect(registry.isRunning(runId)).toBe(false);

    registry.start({
      runId,
      taskId,
      agent: "builtin",
      starter: () => gate.promise,
    });

    expect(registry.activeCount()).toBe(1);
    expect(registry.isRunning(runId)).toBe(true);

    gate.resolve({ status: "succeeded", exitCode: 0 });
    await waitFor(() => listenerCalls === 1);

    expect(listenerSawInactive).toBe(true);
    expect(registry.activeCount()).toBe(0);
    expect(registry.isRunning(runId)).toBe(false);
    expect((await getRunById(handle.db, runId))?.status).toBe("succeeded");
    expect((await getTaskById(handle.db, taskId))?.status).toBe("review");

    unsubscribe();
    const second = await createReadyRun(handle, project, "T-02");
    registry.start({
      runId: second.runId,
      taskId: second.taskId,
      starter: async () => ({ status: "succeeded", exitCode: 0 }),
    });
    await waitFor(() => !registry.isRunning(second.runId));
    expect(listenerCalls).toBe(1);
  });
});
