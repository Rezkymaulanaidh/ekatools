import { cpSync, existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../../src/db/client";
import { runMigrations } from "../../src/db/migrations";
import { insertProject } from "../../src/db/repositories/projects";
import { createTask } from "../../src/db/repositories/tasks";
import { detectPreviewCommand } from "../../src/preview/detect";
import { PreviewManager } from "../../src/preview/manager";
import { makeGitRepo, removeDir } from "../helpers";

const FIXTURE_DIR = join(process.cwd(), "test-fixtures", "vite-app");
const HAS_DEPS = existsSync(join(FIXTURE_DIR, "node_modules"));

const tempDirs: string[] = [];
const handles: DbHandle[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function seedDb(handle: DbHandle, dir: string): Promise<void> {
  await insertProject(handle.db, {
    id: "p-fixture",
    name: "Vite fixture",
    rootPath: dir,
    baseBranch: "main",
    outputLanguage: "en",
    agentDefault: "builtin",
    modelDefault: null,
    budgetTokens: 200000,
    autoApprove: false,
  });
  await createTask(handle.db, "p-fixture", {
    id: "T-01",
    title: "Fixture task",
    description: "Vite fixture preview task",
    acceptance: ["Previews"],
    priority: 2,
    estimateRuns: 1,
    requirementIds: [],
    filesHint: [],
    dependsOn: [],
  });
  await createTask(handle.db, "p-fixture", {
    id: "T-CRASH",
    title: "Crash task",
    description: "Crashing preview task",
    acceptance: ["Reports crash"],
    priority: 2,
    estimateRuns: 1,
    requirementIds: [],
    filesHint: [],
    dependsOn: [],
  });
}

async function freshHandle(dir: string): Promise<DbHandle> {
  const handle = createDb(join(tempDir("ekatools-preview-db-"), "state.db"));
  runMigrations(handle.raw);
  handles.push(handle);
  await seedDb(handle, dir);
  return handle;
}

function copyFixtureToGitRepo(): string {
  const dir = tempDir("ekatools-vite-fixture-");
  cpSync(FIXTURE_DIR, dir, {
    recursive: true,
    filter: (src) => !src.includes("node_modules"),
  });
  // The manager does not install deps itself (explicit install per plan.md
  // §20.2), so the test reuses the fixture's installed node_modules.
  if (HAS_DEPS) {
    cpSync(join(FIXTURE_DIR, "node_modules"), join(dir, "node_modules"), {
      recursive: true,
    });
  }
  makeGitRepo(dir);
  return dir;
}

function crashWorktree(): string {
  const dir = tempDir("ekatools-crash-fixture-");
  makeGitRepo(dir);
  return dir;
}

async function isPortClosed(port: number): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/`, {
      signal: AbortSignal.timeout(1000),
    });
    await response.body?.cancel();
    return false;
  } catch {
    return true;
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

afterAll(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of tempDirs.splice(0)) removeDir(dir);
});

describe.skipIf(!HAS_DEPS)("PreviewManager against the Vite fixture", () => {
  let worktree: string;
  let handle: DbHandle;
  let manager: PreviewManager;

  beforeEach(async () => {
    worktree = copyFixtureToGitRepo();
    handle = await freshHandle(worktree);
    manager = new PreviewManager({
      db: handle,
      projectRoot: worktree,
      projectId: "p-fixture",
      readinessIntervalMs: 250,
      readinessTimeoutMs: 30_000,
      stopGraceMs: 3_000,
      restartBackoffMs: 200,
      maxRestarts: 2,
    });
  });

  it("detects vite on the fixture", () => {
    const detected = detectPreviewCommand(worktree);
    expect(detected).not.toBeNull();
    expect(detected?.framework).toBe("vite");
    expect(detected?.defaultPort).toBe(5173);
    expect(detected?.command).toContain("dev");
  });

  it("reaches ready, serves 200, upgrades the HMR websocket, and stops with no orphan", async () => {
    await manager.start();
    const session = await manager.startPreview({ taskId: "T-01", worktree });
    try {
      expect(session.status).toBe("ready");
      expect(session.framework).toBe("vite");
      expect(session.port).toBeGreaterThanOrEqual(5173);

      const response = await fetch(`http://127.0.0.1:${session.port}/`, {
        signal: AbortSignal.timeout(5000),
      });
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain('src="/src/main.ts"');

      const ws = new WebSocket(`ws://127.0.0.1:${session.port}/`, "vite-hmr");
      const upgraded = await new Promise<boolean>((resolvePromise) => {
        const timer = setTimeout(() => resolvePromise(false), 5000);
        ws.onopen = () => {
          clearTimeout(timer);
          resolvePromise(true);
        };
        ws.onerror = () => {
          clearTimeout(timer);
          resolvePromise(false);
        };
      });
      ws.close();
      expect(upgraded).toBe(true);
    } finally {
      await manager.stop(session.id);
      await manager.dispose();
    }

    expect(await isPortClosed(session.port)).toBe(true);
    const pid = session.pid;
    if (pid !== null) {
      expect(pidAlive(pid)).toBe(false);
    }
  }, 60_000);

  it("reports crashed status with exit code in the log when the command exits", async () => {
    await manager.start();
    const badWorktree = crashWorktree();
    const badManager = new PreviewManager({
      db: handle,
      projectRoot: badWorktree,
      projectId: "p-fixture",
      readinessIntervalMs: 100,
      readinessTimeoutMs: 8_000,
      stopGraceMs: 1_000,
      restartBackoffMs: 50,
      maxRestarts: 2,
    });
    await expect(
      badManager.startPreview({
        taskId: "T-CRASH",
        worktree: badWorktree,
        command: ["node", "-e", "process.exit(7)"],
      }),
    ).rejects.toThrow();

    // Wait for the last restart cycle to exhaust.
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 2000));
    const sessions = badManager.list();
    const crashed = sessions.find((s) => s.taskId === "T-CRASH");
    expect(crashed?.status).toBe("crashed");
    expect(crashed?.restarts).toBe(2);
    const log = badManager.getLastLogLines(crashed?.id ?? "", 100).join("\n");
    expect(log).toContain("exit");
    expect(log).toContain("7");
    await badManager.dispose();
  }, 30_000);
});
