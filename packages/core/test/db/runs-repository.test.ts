import { join } from "node:path";
import type { RunEvent } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../../src/db/client";
import { runMigrations } from "../../src/db/migrations";
import {
  appendRunEvent,
  createRun,
  getRunById,
  getRunExecution,
  hasQueuedRunForTask,
  listQueuedRuns,
  listRunEvents,
  listRuns,
  listRunsByTask,
  reconcileInterruptedRuns,
  updateRunStatus,
} from "../../src/db/repositories/runs";
import { makeTempDir, removeDir } from "../helpers";

const tempDirs: string[] = [];
const handles: DbHandle[] = [];

function freshHandle(): DbHandle {
  const dir = makeTempDir();
  tempDirs.push(dir);
  const handle = createDb(join(dir, "state.db"));
  handles.push(handle);
  runMigrations(handle.raw);
  return handle;
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of tempDirs.splice(0)) removeDir(dir);
});

function seedTask(handle: DbHandle, taskId: string): void {
  handle.raw.exec(`
    INSERT OR IGNORE INTO projects (id, name, root_path, base_branch, output_language, agent_default, created_at, updated_at)
    VALUES ('prj_1', 'Demo', '/tmp/demo', 'main', 'en', 'builtin', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z');
    INSERT INTO tasks (id, project_id, title, description, acceptance, created_at, updated_at)
    VALUES ('${taskId}', 'prj_1', 'Task one', 'Do it', '["works"]', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z');
  `);
}

function event(runId: string, seq: number, type: RunEvent["type"]): RunEvent {
  const base = { runId, seq, at: "2026-12-22T10:00:00Z" };
  switch (type) {
    case "run.started":
      return { ...base, type, agent: "builtin" };
    case "tool.call":
      return { ...base, type, tool: "write_file", input: { path: "src/a.ts" } };
    case "tool.result":
      return { ...base, type, tool: "write_file", ok: true, summary: "wrote src/a.ts" };
    case "usage.updated":
      return { ...base, type, prompt: 1000, output: 500, costUsd: 0.01 };
    case "run.finished":
      return {
        ...base,
        type,
        status: "done",
        summary: "done",
        diffStat: { files: 1, additions: 5, deletions: 1 },
      };
    default:
      return { ...base, type: "agent.message", text: "working" } as RunEvent;
  }
}

describe("run repository", () => {
  it("creates a run with a run_ id and defaults", async () => {
    const handle = freshHandle();
    seedTask(handle, "T-01");
    seedTask(handle, "T-02");
    const db = handle.db;
    try {
      const run = await createRun(db, { taskId: "T-01", agent: "builtin" });
      expect(run.id).toMatch(/^run_/);
      expect(run.taskId).toBe("T-01");
      expect(run.agent).toBe("builtin");
      expect(run.status).toBe("queued");
      expect(run.model).toBeNull();
      expect(run.promptTokens).toBe(0);
      expect(run.outputTokens).toBe(0);
      expect(run.steps).toBe(0);
      const fetched = await getRunById(db, run.id);
      expect(fetched?.id).toBe(run.id);
    } finally {
      handle.close();
    }
  });

  it("appends events in order and replays after a seq", async () => {
    const handle = freshHandle();
    seedTask(handle, "T-01");
    seedTask(handle, "T-02");
    const db = handle.db;
    try {
      const run = await createRun(db, { taskId: "T-01", agent: "builtin" });
      await appendRunEvent(db, run.id, event(run.id, 1, "run.started"));
      await appendRunEvent(db, run.id, event(run.id, 2, "tool.call"));
      await appendRunEvent(db, run.id, event(run.id, 3, "tool.result"));
      await appendRunEvent(db, run.id, event(run.id, 4, "usage.updated"));
      await appendRunEvent(db, run.id, event(run.id, 5, "run.finished"));

      const all = await listRunEvents(db, run.id);
      expect(all.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
      expect(all[0]?.type).toBe("run.started");

      const replay = await listRunEvents(db, run.id, 2);
      expect(replay.map((e) => e.seq)).toEqual([3, 4, 5]);
      expect(replay[0]?.type).toBe("tool.result");
      const toolResult = replay[0];
      if (toolResult?.type !== "tool.result") throw new Error("wrong event type");
      expect(toolResult.event.type).toBe("tool.result");
      if (toolResult.event.type !== "tool.result") throw new Error("wrong payload");
      expect(toolResult.event.summary).toBe("wrote src/a.ts");
    } finally {
      handle.close();
    }
  });

  it("updates run status, tokens and exit code", async () => {
    const handle = freshHandle();
    seedTask(handle, "T-01");
    seedTask(handle, "T-02");
    const db = handle.db;
    try {
      const run = await createRun(db, { taskId: "T-01", agent: "builtin" });
      const updated = await updateRunStatus(db, run.id, {
        status: "succeeded",
        promptTokens: 31000,
        outputTokens: 10000,
        costUsd: 0.62,
        steps: 7,
        exitCode: 0,
      });
      expect(updated?.status).toBe("succeeded");
      expect(updated?.promptTokens).toBe(31000);
      expect(updated?.steps).toBe(7);
      expect(updated?.exitCode).toBe(0);
      expect(updated?.startedAt).not.toBeNull();
      expect(updated?.finishedAt).not.toBeNull();
    } finally {
      handle.close();
    }
  });

  it("lists runs filtered by task", async () => {
    const handle = freshHandle();
    seedTask(handle, "T-01");
    seedTask(handle, "T-02");
    const db = handle.db;
    try {
      const runA = await createRun(db, { taskId: "T-01", agent: "builtin" });
      const runB = await createRun(db, { taskId: "T-02", agent: "opencode" });
      const forTask = await listRuns(db, { taskId: "T-01" });
      expect(forTask.map((run) => run.id)).toEqual([runA.id]);
      const all = await listRuns(db);
      expect(all).toHaveLength(2);
      const expected = [runA, runB]
        .sort(
          (left, right) =>
            left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
        )
        .map((run) => run.id);
      expect(all.map((run) => run.id)).toEqual(expected);
    } finally {
      handle.close();
    }
  });

  it("persists queue metadata and filters runs by status and source", async () => {
    const handle = freshHandle();
    seedTask(handle, "T-01");
    seedTask(handle, "T-02");
    const db = handle.db;
    try {
      const manual = await createRun(db, {
        taskId: "T-01",
        agent: "builtin",
        budgetTokens: 1234,
        now: "2026-12-22T10:00:00.000Z",
      });
      const continuous = await createRun(db, {
        taskId: "T-02",
        agent: "opencode",
        model: "openai/gpt-4.1",
        budgetTokens: 4321,
        queueSource: "continuous",
        now: "2026-12-22T10:01:00.000Z",
      });
      expect(manual).toMatchObject({
        queueSource: "manual",
        cancelReason: null,
        status: "queued",
      });
      expect(continuous).toMatchObject({
        queueSource: "continuous",
        cancelReason: null,
      });
      expect(await listRuns(db, { queueSource: "continuous" })).toEqual([continuous]);
      expect(await listRuns(db, { status: "queued", queueSource: "manual" })).toEqual([manual]);
      expect(await listRunsByTask(db, "T-02")).toEqual([continuous]);
      expect(await hasQueuedRunForTask(db, "T-01")).toBe(true);

      const execution = await getRunExecution(db, continuous.id);
      expect(execution).toEqual({
        runId: continuous.id,
        taskId: "T-02",
        agent: "opencode",
        model: "openai/gpt-4.1",
        budgetTokens: 4321,
        queueSource: "continuous",
        status: "queued",
        createdAt: "2026-12-22T10:01:00.000Z",
      });
      expect((await listQueuedRuns(db)).map((run) => run.runId)).toEqual([
        manual.id,
        continuous.id,
      ]);

      const cancelled = await updateRunStatus(db, manual.id, {
        status: "cancelled",
        cancelReason: "continuous_stop",
      });
      expect(cancelled?.cancelReason).toBe("continuous_stop");
      expect(await hasQueuedRunForTask(db, "T-01")).toBe(false);
      expect(await listQueuedRuns(db)).toEqual([expect.objectContaining({ runId: continuous.id })]);
    } finally {
      handle.close();
    }
  });

  it("reconciles only running runs and their running tasks on boot", async () => {
    const handle = freshHandle();
    seedTask(handle, "T-01");
    seedTask(handle, "T-02");
    const db = handle.db;
    try {
      const running = await createRun(db, { taskId: "T-01", agent: "builtin" });
      const queued = await createRun(db, { taskId: "T-02", agent: "builtin" });
      await updateRunStatus(db, running.id, { status: "running" });
      await updateRunStatus(db, queued.id, { status: "queued" });
      handle.raw.exec("UPDATE tasks SET status = 'running' WHERE id = 'T-01'");
      handle.raw.exec("UPDATE tasks SET status = 'review' WHERE id = 'T-02'");

      const result = await reconcileInterruptedRuns(db, "2026-12-22T11:00:00.000Z");
      expect(result).toEqual({ runIds: [running.id], taskIds: ["T-01"] });
      const interrupted = await getRunById(db, running.id);
      expect(interrupted).toMatchObject({
        status: "interrupted",
        finishedAt: "2026-12-22T11:00:00.000Z",
        error: "Server restarted while run was active",
      });
      expect((await getRunById(db, queued.id))?.status).toBe("queued");
      const tasks = handle.raw.query("SELECT id, status FROM tasks ORDER BY id").all() as Array<{
        id: string;
        status: string;
      }>;
      expect(tasks).toEqual([
        { id: "T-01", status: "failed" },
        { id: "T-02", status: "review" },
      ]);
      expect(await reconcileInterruptedRuns(db, "2026-12-22T11:01:00.000Z")).toEqual({
        runIds: [],
        taskIds: [],
      });
    } finally {
      handle.close();
    }
  });

  it("rejects duplicate seq for the same run", async () => {
    const handle = freshHandle();
    seedTask(handle, "T-01");
    seedTask(handle, "T-02");
    const db = handle.db;
    try {
      const run = await createRun(db, { taskId: "T-01", agent: "builtin" });
      await appendRunEvent(db, run.id, event(run.id, 1, "run.started"));
      await expect(appendRunEvent(db, run.id, event(run.id, 1, "agent.message"))).rejects.toThrow();
    } finally {
      handle.close();
    }
  });
});
