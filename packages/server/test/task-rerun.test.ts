import {
  createBuiltinRegistry,
  createRun,
  createTask,
  getRunById,
  getRunExecution,
  listAuditEvents,
  listRunsByTask,
  updateRunStatus,
  updateTask,
} from "@ekatools/core";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import type { RouteContext } from "../src/routes/context";
import { registerRunRoutes } from "../src/routes/runs";
import { RunRegistry } from "../src/runs/store";
import {
  cleanupDirs,
  createTestApp,
  jsonRequest,
  readError,
  TEST_CSRF,
  TEST_TOKEN,
  type TestApp,
} from "./helpers";

const apps: TestApp[] = [];

afterEach(() => {
  for (const app of apps.splice(0)) app.close();
  cleanupDirs();
});

async function fixture(
  opts: { pendingStarter?: boolean } = {},
): Promise<TestApp & { projectId: string }> {
  const app = await createTestApp({
    schedulerIntervalMs: 60_000,
    ...(opts.pendingStarter === false
      ? { schedulerStarter: async () => ({ status: "succeeded" as const, exitCode: 0 }) }
      : { schedulerStarter: async () => await new Promise<never>(() => {}) }),
  });
  apps.push(app);
  if (!app.init) throw new Error("project not initialized");
  return { ...app, projectId: app.init.project.id };
}

async function seedFailedTask(
  app: TestApp & { projectId: string },
  id: string,
  options: {
    taskStatus?: "failed" | "ready" | "running" | "done";
    runStatus?: "failed" | "succeeded" | "running" | "cancelled";
    withPrevious?: boolean;
  } = {},
) {
  const db = app.handle.db;
  const taskStatus = options.taskStatus ?? "failed";
  const runStatus = options.runStatus ?? "failed";
  await createTask(db, app.projectId, {
    id,
    title: `Task ${id}`,
    description: "Do work",
    acceptance: ["works"],
    priority: 1,
    estimateRuns: 1,
    requirementIds: [],
    filesHint: [],
    dependsOn: [],
  });
  const oldRun = await createRun(db, {
    taskId: id,
    agent: "old-agent",
    model: "openai/old-model",
    budgetTokens: 100,
    attempt: 1,
    now: "2026-12-29T00:00:00.000Z",
  });
  await updateRunStatus(db, oldRun.id, {
    status: "succeeded",
    finishedAt: "2026-12-29T00:01:00.000Z",
  });

  let previousRun = oldRun;
  if (options.withPrevious !== false) {
    previousRun = await createRun(db, {
      taskId: id,
      agent: "custom-agent",
      model: "openai/gpt-4.1",
      budgetTokens: 4096,
      attempt: 2,
      now: "2026-12-29T00:02:00.000Z",
    });
    await updateRunStatus(db, previousRun.id, {
      status: runStatus,
      finishedAt: "2026-12-29T00:03:00.000Z",
    });
  }
  await updateTask(db, id, { status: taskStatus });
  return { oldRun, previousRun };
}

describe("task rerun endpoint", () => {
  it("creates a new run copying the failed attempt and preserves old runs", async () => {
    const app = await fixture();
    const { oldRun, previousRun } = await seedFailedTask(app, "T-01");
    const oldRunsBefore = await listRunsByTask(app.handle.db, "T-01");

    const response = await jsonRequest(app.app, "/api/tasks/T-01/rerun", { method: "POST" });
    expect(response.status).toBe(202);
    const body = (await response.json()) as {
      runId: string;
      taskId: string;
      attempt: number;
      parentRunId: string;
      status: string;
      eventsUrl: string;
    };
    expect(body.taskId).toBe("T-01");
    expect(body.attempt).toBe(3);
    expect(body.parentRunId).toBe(previousRun.id);
    expect(body.runId).not.toBe(previousRun.id);
    expect(body.eventsUrl).toBe(`/api/runs/${body.runId}/events`);
    expect(["queued", "running"]).toContain(body.status);

    const newRun = await getRunById(app.handle.db, body.runId);
    expect(newRun).toMatchObject({
      taskId: "T-01",
      agent: "custom-agent",
      model: "openai/gpt-4.1",
      attempt: 3,
      parentRunId: previousRun.id,
      queueSource: "manual",
    });
    const execution = await getRunExecution(app.handle.db, body.runId);
    expect(execution?.budgetTokens).toBe(4096);

    const oldAfter = await getRunById(app.handle.db, oldRun.id);
    const previousAfter = await getRunById(app.handle.db, previousRun.id);
    expect(oldAfter).toEqual(oldRunsBefore[0]);
    expect(previousAfter).toEqual(oldRunsBefore[1]);
    expect(previousAfter?.status).toBe("failed");

    const audit = await listAuditEvents(app.handle.db, app.projectId, "T-01");
    expect(audit.some((event) => event.type === "task.rerun_requested")).toBe(true);
    expect(JSON.stringify(audit)).not.toContain("secret");
  });

  it("accepts an optional model override for model-swap comparison reruns", async () => {
    const app = await fixture();
    const { previousRun } = await seedFailedTask(app, "T-01");
    const response = await jsonRequest(app.app, "/api/tasks/T-01/rerun", {
      method: "POST",
      body: { model: "anthropic/claude-sonnet-4-5" },
    });
    expect(response.status).toBe(202);
    const body = (await response.json()) as { runId: string };
    const newRun = await getRunById(app.handle.db, body.runId);
    expect(newRun).toMatchObject({
      agent: "custom-agent",
      model: "anthropic/claude-sonnet-4-5",
      attempt: 3,
      parentRunId: previousRun.id,
    });

    const invalid = await jsonRequest(app.app, "/api/tasks/T-01/rerun", {
      method: "POST",
      body: { model: "not-a-model" },
    });
    expect(invalid.status).toBe(400);
    expect((await readError(invalid)).error.code).toBe("VALIDATION_ERROR");
  });

  it("rejects non-failed tasks and failed tasks whose latest run is not failed", async () => {
    const app = await fixture();
    for (const status of ["ready", "running", "done"] as const) {
      await seedFailedTask(app, `T-${status}`, { taskStatus: status });
      const response = await jsonRequest(app.app, `/api/tasks/T-${status}/rerun`, {
        method: "POST",
      });
      expect(response.status).toBe(409);
      expect((await readError(response)).error.code).toBe("CONFLICT_TASK_NOT_RERUNNABLE");
    }
    await seedFailedTask(app, "T-done-run", { runStatus: "succeeded" });
    const response = await jsonRequest(app.app, "/api/tasks/T-done-run/rerun", {
      method: "POST",
    });
    expect(response.status).toBe(409);
    expect((await readError(response)).error.code).toBe("CONFLICT_TASK_NOT_RERUNNABLE");
  });

  it("returns 404 for unknown tasks and enforces auth and CSRF", async () => {
    const app = await fixture();
    await seedFailedTask(app, "T-01");

    const missing = await jsonRequest(app.app, "/api/tasks/T-999/rerun", { method: "POST" });
    expect(missing.status).toBe(404);
    expect((await readError(missing)).error.code).toBe("NOT_FOUND");

    const noAuth = await app.app.request("/api/tasks/T-01/rerun", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(noAuth.status).toBe(401);
    const noCsrf = await app.app.request("/api/tasks/T-01/rerun", {
      method: "POST",
      headers: { Authorization: `Bearer ${TEST_TOKEN}`, "Content-Type": "application/json" },
      body: "{}",
    });
    expect(noCsrf.status).toBe(403);
    const withCsrf = await app.app.request("/api/tasks/T-01/rerun", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TEST_TOKEN}`,
        Cookie: `eka_csrf=${TEST_CSRF}`,
        "X-EKA-CSRF": TEST_CSRF,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(withCsrf.status).toBe(202);
  });

  it("rejects active and queued runs with CONFLICT_TASK_RUNNING", async () => {
    const app = await fixture();
    await seedFailedTask(app, "T-active");
    const start = await jsonRequest(app.app, "/api/tasks/T-active/run", {
      method: "POST",
      body: {},
    });
    expect(start.status).toBe(202);
    await updateTask(app.handle.db, "T-active", { status: "failed" });
    const active = await jsonRequest(app.app, "/api/tasks/T-active/rerun", { method: "POST" });
    expect(active.status).toBe(409);
    expect((await readError(active)).error.code).toBe("CONFLICT_TASK_RUNNING");

    await seedFailedTask(app, "T-queued");
    await createRun(app.handle.db, {
      taskId: "T-queued",
      agent: "builtin",
      queueSource: "manual",
    });
    const queued = await jsonRequest(app.app, "/api/tasks/T-queued/rerun", { method: "POST" });
    expect(queued.status).toBe(409);
    expect((await readError(queued)).error.code).toBe("CONFLICT_TASK_RUNNING");
  });

  it("atomically allows only one of two concurrent rerun requests", async () => {
    const app = await fixture();
    await seedFailedTask(app, "T-01");
    const before = await listRunsByTask(app.handle.db, "T-01");

    const [first, second] = await Promise.all([
      jsonRequest(app.app, "/api/tasks/T-01/rerun", { method: "POST" }),
      jsonRequest(app.app, "/api/tasks/T-01/rerun", { method: "POST" }),
    ]);
    const statuses = [first.status, second.status].sort((a, b) => a - b);
    expect(statuses).toEqual([202, 409]);
    const conflict = first.status === 409 ? first : second;
    expect((await readError(conflict)).error.code).toBe("CONFLICT_TASK_RUNNING");
    const after = await listRunsByTask(app.handle.db, "T-01");
    expect(after).toHaveLength(before.length + 1);
    expect(after.filter((run) => run.attempt === 3)).toHaveLength(1);
  });

  it("starts a rerun through the manual path when no scheduler is present", async () => {
    const app = await fixture();
    const { previousRun } = await seedFailedTask(app, "T-manual");
    const started: Array<{ runId: string; taskId: string; agent: string }> = [];
    const ctx: RouteContext = {
      db: app.handle.db,
      projectRoot: app.dir,
      env: {},
      homeDir: app.homeDir,
      now: () => Date.now(),
      token: TEST_TOKEN,
      csrfToken: TEST_CSRF,
      version: "test",
      pluginRegistry: createBuiltinRegistry(),
      runStarter: async (input) => {
        started.push({ runId: input.runId, taskId: input.taskId, agent: input.agent ?? "" });
        return await new Promise<never>(() => {});
      },
    };
    const registry = new RunRegistry(ctx);
    const hono = new Hono();
    registerRunRoutes(hono, ctx, registry);

    const response = await hono.request("/api/tasks/T-manual/rerun", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(202);
    const body = (await response.json()) as { runId: string; status: string };
    expect(body.status).toBe("running");
    expect(started).toHaveLength(1);
    expect(started[0]?.runId).toBe(body.runId);
    expect(started[0]?.agent).toBe("custom-agent");
    const run = await getRunById(app.handle.db, body.runId);
    expect(run?.status).toBe("running");
    expect(run?.parentRunId).toBe(previousRun.id);
  });
});
