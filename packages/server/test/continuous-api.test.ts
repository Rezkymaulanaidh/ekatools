import {
  type DockerCli,
  getProjectById,
  getRunById,
  getRunExecution,
  getTaskById,
  listAuditEvents,
  listRunEvents,
  listRunsByTask,
  openProject,
  readProjectConfig,
  writeProjectConfig,
} from "@ekatools/core";
import type { ContinuousStatusDto, ProjectConfig, RunEvent } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import type { AppDatabase, RunStarter } from "../src/routes/context";
import {
  authHeaders,
  cleanupDirs,
  createTestApp,
  jsonRequest,
  readError,
  seedPlan,
  TEST_TOKEN,
} from "./helpers";

afterEach(() => {
  cleanupDirs();
});

async function withDb<T>(dir: string, fn: (db: AppDatabase) => Promise<T>): Promise<T> {
  const opened = openProject(dir);
  try {
    return await fn(opened.dbHandle.db);
  } finally {
    opened.dbHandle.close();
  }
}

interface StarterResult {
  status: "succeeded" | "failed" | "cancelled";
  exitCode: number;
}

interface GatedStarter {
  starter: RunStarter;
  calls: Array<{
    taskId: string;
    runId: string;
    agent?: string;
    model?: string;
    budgetTokens?: number;
    signal: AbortSignal;
  }>;
  pending: Map<string, (result: StarterResult) => void>;
  resolve(runId: string, result?: StarterResult): void;
  drain(): void;
}

interface GatedStarterOptions {
  onStart?: (input: Parameters<RunStarter>[0]) => void;
}

function makeGatedStarter(opts: GatedStarterOptions = {}): GatedStarter {
  const calls: GatedStarter["calls"] = [];
  const pending = new Map<string, (result: StarterResult) => void>();
  const starter: RunStarter = (input) => {
    calls.push({
      taskId: input.taskId,
      runId: input.runId,
      ...(input.agent !== undefined ? { agent: input.agent } : {}),
      ...(input.model !== undefined ? { model: input.model } : {}),
      ...(input.budgetTokens !== undefined ? { budgetTokens: input.budgetTokens } : {}),
      signal: input.signal,
    });
    opts.onStart?.(input);
    return new Promise<StarterResult>((resolve) => {
      let settled = false;
      const finish = (result: StarterResult): void => {
        if (settled) return;
        settled = true;
        pending.delete(input.runId);
        resolve(result);
      };
      pending.set(input.runId, finish);
      input.signal.addEventListener(
        "abort",
        () => {
          finish({ status: "cancelled", exitCode: 130 });
        },
        { once: true },
      );
    });
  };
  return {
    starter,
    calls,
    pending,
    resolve(runId, result = { status: "succeeded", exitCode: 0 }) {
      const finish = pending.get(runId);
      if (!finish) throw new Error(`No pending starter for ${runId}`);
      finish(result);
    },
    drain() {
      for (const finish of [...pending.values()]) {
        finish({ status: "succeeded", exitCode: 0 });
      }
    },
  };
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 2500): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("waitFor timed out");
}

async function readWithTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  timeoutMs = 2000,
): Promise<{ done: boolean; value?: Uint8Array }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("SSE read timed out")), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function readSseUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  decoder: TextDecoder,
  current: string,
  predicate: (text: string) => boolean,
  timeoutMs = 3000,
): Promise<string> {
  let text = current;
  const deadline = Date.now() + timeoutMs;
  while (!predicate(text)) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error(`SSE condition timed out; text=${text}`);
    const chunk = await readWithTimeout(reader, remaining);
    if (chunk.done) break;
    text += decoder.decode(chunk.value ?? new Uint8Array(), { stream: true });
  }
  if (!predicate(text)) throw new Error(`SSE stream ended early; text=${text}`);
  return text;
}

function fakeDockerCli(overrides: Partial<DockerCli> = {}): DockerCli {
  return {
    async info() {
      return true;
    },
    async imageExists() {
      return true;
    },
    async removeContainer() {},
    async listManagedContainers() {
      return [];
    },
    ...overrides,
  };
}

describe("continuous API", () => {
  it("reads status and runs start, pause, resume, and stop actions", async () => {
    const seeded = await seedPlan();
    const testApp = await createTestApp({
      projectRoot: seeded.dir,
      homeDir: seeded.homeDir,
      init: false,
      schedulerIntervalMs: 60_000,
      runStarter: async () => ({ status: "succeeded", exitCode: 0 }),
    });
    try {
      const statusRes = await jsonRequest(
        testApp.app,
        `/api/projects/${seeded.projectId}/continuous`,
      );
      expect(statusRes.status).toBe(200);
      const initial = (await statusRes.json()) as { status: ContinuousStatusDto };
      expect(initial.status).toMatchObject({
        projectId: seeded.projectId,
        state: "stopped",
        enabled: false,
        paused: false,
        autoApprove: false,
        maxConcurrentRuns: 2,
        activeRunIds: [],
        queuedRunIds: [],
      });
      expect(Array.isArray(initial.status.readyTaskIds)).toBe(true);

      const startRes = await jsonRequest(
        testApp.app,
        `/api/projects/${seeded.projectId}/continuous/start`,
        { method: "POST", body: {} },
      );
      expect(startRes.status).toBe(200);
      const started = (await startRes.json()) as { status: ContinuousStatusDto };
      expect(started.status).toMatchObject({
        state: "running",
        enabled: true,
        paused: false,
      });

      const pauseRes = await jsonRequest(
        testApp.app,
        `/api/projects/${seeded.projectId}/continuous/pause`,
        { method: "POST", body: {} },
      );
      expect(pauseRes.status).toBe(200);
      const paused = (await pauseRes.json()) as { status: ContinuousStatusDto };
      expect(paused.status).toMatchObject({ state: "paused", enabled: true, paused: true });

      const resumeRes = await jsonRequest(
        testApp.app,
        `/api/projects/${seeded.projectId}/continuous/resume`,
        { method: "POST", body: {} },
      );
      expect(resumeRes.status).toBe(200);
      const resumed = (await resumeRes.json()) as { status: ContinuousStatusDto };
      expect(resumed.status).toMatchObject({ state: "running", enabled: true, paused: false });

      const stopRes = await jsonRequest(
        testApp.app,
        `/api/projects/${seeded.projectId}/continuous/stop`,
        { method: "POST", body: {} },
      );
      expect(stopRes.status).toBe(200);
      const stopped = (await stopRes.json()) as { status: ContinuousStatusDto };
      expect(stopped.status).toMatchObject({ state: "stopped", enabled: false, paused: false });

      const auditTypes = await withDb(seeded.dir, async (db) =>
        (await listAuditEvents(db, seeded.projectId)).map((event) => event.type),
      );
      expect(auditTypes).toContain("continuous.started");
      expect(auditTypes).toContain("continuous.paused");
      expect(auditTypes).toContain("continuous.resumed");
      expect(auditTypes).toContain("continuous.stopped");
    } finally {
      testApp.close();
    }
  });

  it("requires auth and CSRF, and returns 404 for unknown projects", async () => {
    const seeded = await seedPlan();
    const testApp = await createTestApp({
      projectRoot: seeded.dir,
      homeDir: seeded.homeDir,
      init: false,
      schedulerIntervalMs: 60_000,
    });
    try {
      const noAuth = await testApp.app.request(`/api/projects/${seeded.projectId}/continuous`);
      expect(noAuth.status).toBe(401);

      const noCsrf = await testApp.app.request(
        `/api/projects/${seeded.projectId}/continuous/pause`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${TEST_TOKEN}`,
            "Content-Type": "application/json",
          },
          body: "{}",
        },
      );
      expect(noCsrf.status).toBe(403);

      const missingStatus = await jsonRequest(testApp.app, "/api/projects/prj_missing/continuous");
      expect(missingStatus.status).toBe(404);
      expect((await readError(missingStatus)).error.code).toBe("NOT_FOUND");

      const missingStart = await jsonRequest(
        testApp.app,
        "/api/projects/prj_missing/continuous/start",
        { method: "POST", body: {} },
      );
      expect(missingStart.status).toBe(404);
    } finally {
      testApp.close();
    }
  });

  it("returns 422 SANDBOX_UNAVAILABLE when Docker is not ready on start", async () => {
    const seeded = await seedPlan();
    const current = readProjectConfig(seeded.dir);
    writeProjectConfig(seeded.dir, {
      ...current,
      sandbox: { mode: "docker", image: "node:20", network: "none", envAllowlist: [] },
    });
    const testApp = await createTestApp({
      projectRoot: seeded.dir,
      homeDir: seeded.homeDir,
      init: false,
      schedulerIntervalMs: 60_000,
      dockerCli: fakeDockerCli({
        async info() {
          return false;
        },
      }),
    });
    try {
      const response = await jsonRequest(
        testApp.app,
        `/api/projects/${seeded.projectId}/continuous/start`,
        { method: "POST", body: {} },
      );
      expect(response.status).toBe(422);
      expect((await readError(response)).error.code).toBe("SANDBOX_UNAVAILABLE");

      const statusRes = await jsonRequest(
        testApp.app,
        `/api/projects/${seeded.projectId}/continuous`,
      );
      const status = (await statusRes.json()) as { status: ContinuousStatusDto };
      expect(status.status).toMatchObject({ state: "stopped", enabled: false });

      const audits = await withDb(seeded.dir, (db) => listAuditEvents(db, seeded.projectId));
      expect(audits.some((event) => event.type === "continuous.sandbox_preflight_failed")).toBe(
        true,
      );
    } finally {
      testApp.close();
    }
  });

  it("round-trips continuous and sandbox config and syncs project autoApprove", async () => {
    const seeded = await seedPlan();
    const testApp = await createTestApp({
      projectRoot: seeded.dir,
      homeDir: seeded.homeDir,
      init: false,
      schedulerIntervalMs: 60_000,
    });
    try {
      const updatedRes = await jsonRequest(
        testApp.app,
        `/api/projects/${seeded.projectId}/config`,
        {
          method: "PUT",
          body: {
            continuous: { enabled: true, autoApprove: true },
            sandbox: {
              mode: "docker",
              image: "node:20",
              network: "none",
              envAllowlist: ["OPENAI_API_KEY"],
            },
          },
        },
      );
      expect(updatedRes.status).toBe(200);
      const body = (await updatedRes.json()) as { config: ProjectConfig };
      expect(body.config.continuous).toEqual({ enabled: true, autoApprove: true });
      expect(body.config.sandbox).toEqual({
        mode: "docker",
        image: "node:20",
        network: "none",
        envAllowlist: ["OPENAI_API_KEY"],
      });
      expect(readProjectConfig(seeded.dir)).toMatchObject({
        continuous: { enabled: true, autoApprove: true },
        sandbox: {
          mode: "docker",
          image: "node:20",
          network: "none",
          envAllowlist: ["OPENAI_API_KEY"],
        },
      });

      const syncedOn = await withDb(seeded.dir, async (db) => {
        const project = await getProjectById(db, seeded.projectId);
        return project?.autoApprove;
      });
      expect(syncedOn).toBe(true);

      const patchRes = await jsonRequest(testApp.app, `/api/projects/${seeded.projectId}/config`, {
        method: "PUT",
        body: { continuous: { autoApprove: false } },
      });
      expect(patchRes.status).toBe(200);
      const patched = (await patchRes.json()) as { config: ProjectConfig };
      expect(patched.config.continuous).toEqual({ enabled: true, autoApprove: false });
      expect(patched.config.sandbox).toEqual({
        mode: "docker",
        image: "node:20",
        network: "none",
        envAllowlist: ["OPENAI_API_KEY"],
      });
      const syncedOff = await withDb(seeded.dir, async (db) => {
        const project = await getProjectById(db, seeded.projectId);
        return project?.autoApprove;
      });
      expect(syncedOff).toBe(false);

      const legacyRes = await jsonRequest(testApp.app, "/api/config", {
        method: "PUT",
        body: { sandbox: { network: "bridge" } },
      });
      expect(legacyRes.status).toBe(200);
      const legacy = (await legacyRes.json()) as { config: ProjectConfig };
      expect(legacy.config.continuous).toEqual({ enabled: true, autoApprove: false });
      expect(legacy.config.sandbox).toEqual({
        mode: "docker",
        image: "node:20",
        network: "bridge",
        envAllowlist: ["OPENAI_API_KEY"],
      });
      expect(readProjectConfig(seeded.dir).sandbox.network).toBe("bridge");

      const invalid = await jsonRequest(testApp.app, "/api/config", {
        method: "PUT",
        body: { continuous: { enabled: "yes" } },
      });
      expect(invalid.status).toBe(400);
      expect((await readError(invalid)).error.code).toBe("VALIDATION_ERROR");
    } finally {
      testApp.close();
    }
  });

  it("queues a manual run when both slots are occupied and starts it when one finishes", async () => {
    const seeded = await seedPlan();
    const gated = makeGatedStarter();
    const testApp = await createTestApp({
      projectRoot: seeded.dir,
      homeDir: seeded.homeDir,
      init: false,
      schedulerIntervalMs: 60_000,
      maxConcurrentRuns: 2,
      runStarter: gated.starter,
    });
    try {
      const first = await jsonRequest(testApp.app, "/api/tasks/T-01/run", {
        method: "POST",
        body: { budgetTokens: 1000 },
      });
      expect(first.status).toBe(202);
      const firstBody = (await first.json()) as {
        runId: string;
        status: string;
        eventsUrl: string;
      };
      expect(firstBody.status).toBe("running");
      expect(firstBody.eventsUrl).toBe(`/api/runs/${firstBody.runId}/events`);

      const second = await jsonRequest(testApp.app, "/api/tasks/T-02/run", {
        method: "POST",
        body: { budgetTokens: 1000 },
      });
      expect(second.status).toBe(202);
      const secondBody = (await second.json()) as { runId: string; status: string };
      expect(secondBody.status).toBe("running");

      const third = await jsonRequest(testApp.app, "/api/tasks/T-03/run", {
        method: "POST",
        body: { budgetTokens: 1234 },
      });
      expect(third.status).toBe(202);
      const thirdBody = (await third.json()) as {
        runId: string;
        status: string;
        eventsUrl: string;
      };
      expect(thirdBody.status).toBe("queued");
      expect(thirdBody.eventsUrl).toBe(`/api/runs/${thirdBody.runId}/events`);
      expect(gated.calls).toHaveLength(2);

      const queuedRun = await withDb(seeded.dir, (db) => getRunExecution(db, thirdBody.runId));
      expect(queuedRun).toMatchObject({
        status: "queued",
        queueSource: "manual",
        budgetTokens: 1234,
      });

      const duplicate = await jsonRequest(testApp.app, "/api/tasks/T-03/run", {
        method: "POST",
        body: {},
      });
      expect(duplicate.status).toBe(409);
      expect((await readError(duplicate)).error.code).toBe("CONFLICT_TASK_RUNNING");

      gated.resolve(firstBody.runId);
      await waitFor(() => gated.calls.length === 3);
      await waitFor(async () => {
        const run = await withDb(seeded.dir, (db) => getRunById(db, thirdBody.runId));
        return run?.status === "running";
      });
      const thirdCall = gated.calls.find((call) => call.runId === thirdBody.runId);
      expect(thirdCall?.taskId).toBe("T-03");
      expect(thirdCall?.budgetTokens).toBe(1234);

      const terminalRuns = await withDb(seeded.dir, (db) => listRunsByTask(db, "T-01"));
      expect(terminalRuns.find((run) => run.id === firstBody.runId)?.status).toBe("succeeded");

      const cancelTerminal = await jsonRequest(testApp.app, `/api/runs/${firstBody.runId}/cancel`, {
        method: "POST",
        body: {},
      });
      expect(cancelTerminal.status).toBe(409);
      expect((await readError(cancelTerminal)).error.code).toBe("CONFLICT_TASK_NOT_REVIEWABLE");
    } finally {
      gated.drain();
      await new Promise((resolve) => setTimeout(resolve, 30));
      testApp.close();
    }
  });

  it("cancels queued and active runs with user reason and records terminal events", async () => {
    const seeded = await seedPlan();
    const gated = makeGatedStarter();
    const testApp = await createTestApp({
      projectRoot: seeded.dir,
      homeDir: seeded.homeDir,
      init: false,
      schedulerIntervalMs: 60_000,
      maxConcurrentRuns: 2,
      runStarter: gated.starter,
    });
    try {
      const firstRes = await jsonRequest(testApp.app, "/api/tasks/T-01/run", {
        method: "POST",
        body: {},
      });
      const secondRes = await jsonRequest(testApp.app, "/api/tasks/T-02/run", {
        method: "POST",
        body: {},
      });
      const queuedRes = await jsonRequest(testApp.app, "/api/tasks/T-03/run", {
        method: "POST",
        body: {},
      });
      const first = ((await firstRes.json()) as { runId: string }).runId;
      const second = ((await secondRes.json()) as { runId: string }).runId;
      const queuedBody = (await queuedRes.json()) as { runId: string; status: string };
      expect(queuedBody.status).toBe("queued");
      const queued = queuedBody.runId;

      const cancelQueued = await jsonRequest(testApp.app, `/api/runs/${queued}/cancel`, {
        method: "POST",
        body: {},
      });
      expect(cancelQueued.status).toBe(202);
      expect((await cancelQueued.json()) as { runId: string; status: string }).toEqual({
        runId: queued,
        status: "cancelled",
      });

      const queuedRun = await withDb(seeded.dir, (db) => getRunById(db, queued));
      expect(queuedRun).toMatchObject({
        status: "cancelled",
        cancelReason: "user",
        startedAt: null,
      });
      expect(queuedRun?.finishedAt).not.toBeNull();
      const queuedEvents = await withDb(seeded.dir, (db) => listRunEvents(db, queued));
      expect(queuedEvents.length).toBe(1);
      expect(queuedEvents[0]?.event.type).toBe("run.cancelled");
      const cancelledEvent = queuedEvents[0]?.event as
        | Extract<RunEvent, { type: "run.cancelled" }>
        | undefined;
      expect(cancelledEvent?.reason).toBe("user");
      expect(gated.calls.some((call) => call.runId === queued)).toBe(false);

      const audits = await withDb(seeded.dir, (db) => listAuditEvents(db, seeded.projectId));
      expect(
        audits.some(
          (event) => event.type === "continuous.queue_cancelled" && event.taskId === "T-03",
        ),
      ).toBe(true);

      const cancelActive = await jsonRequest(testApp.app, `/api/runs/${first}/cancel`, {
        method: "POST",
        body: {},
      });
      expect(cancelActive.status).toBe(202);
      await waitFor(async () => {
        const run = await withDb(seeded.dir, (db) => getRunById(db, first));
        return run?.status === "cancelled" && run.cancelReason === "user";
      });
      const secondRun = await withDb(seeded.dir, (db) => getRunById(db, second));
      expect(secondRun?.status).toBe("running");

      const cancelTerminal = await jsonRequest(testApp.app, `/api/runs/${first}/cancel`, {
        method: "POST",
        body: {},
      });
      expect(cancelTerminal.status).toBe(409);
    } finally {
      gated.drain();
      await new Promise((resolve) => setTimeout(resolve, 30));
      testApp.close();
    }
  });

  it("streams queued run snapshots, live events after start, and closes on terminal", async () => {
    const seeded = await seedPlan();
    let queuedRunId: string | undefined;
    const gated = makeGatedStarter({
      onStart(input) {
        if (input.taskId === "T-03") {
          queuedRunId = input.runId;
          input.emit({
            type: "tool.call",
            runId: input.runId,
            seq: 1,
            at: new Date().toISOString(),
            tool: "write_file",
            input: { path: "docs/note.md" },
          });
        }
      },
    });
    const testApp = await createTestApp({
      projectRoot: seeded.dir,
      homeDir: seeded.homeDir,
      init: false,
      schedulerIntervalMs: 60_000,
      maxConcurrentRuns: 2,
      runStarter: gated.starter,
    });
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const firstRes = await jsonRequest(testApp.app, "/api/tasks/T-01/run", {
        method: "POST",
        body: {},
      });
      const first = ((await firstRes.json()) as { runId: string }).runId;
      const secondRes = await jsonRequest(testApp.app, "/api/tasks/T-02/run", {
        method: "POST",
        body: {},
      });
      const second = ((await secondRes.json()) as { runId: string }).runId;
      const queuedRes = await jsonRequest(testApp.app, "/api/tasks/T-03/run", {
        method: "POST",
        body: {},
      });
      const queuedBody = (await queuedRes.json()) as { runId: string; status: string };
      expect(queuedBody.status).toBe("queued");
      const queued = queuedBody.runId;

      const response = await testApp.app.request(`/api/runs/${queued}/events`, {
        headers: authHeaders(),
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/event-stream");
      reader = response.body?.getReader();
      if (!reader) throw new Error("Missing SSE body");
      const decoder = new TextDecoder();
      let text = "";
      text = await readSseUntil(reader, decoder, text, (chunk) => chunk.includes(": snapshot"));
      expect(text).toContain(`"runId":"${queued}"`);
      expect(text).toContain('"status":"queued"');

      gated.resolve(first);
      text = await readSseUntil(reader, decoder, text, (chunk) =>
        chunk.includes("event: tool.call"),
      );
      expect(text).toContain(`id: 1\n`);
      expect(text).toContain('"path":"docs/note.md"');
      expect(text.split("event: tool.call").length - 1).toBe(1);
      expect(queuedRunId).toBe(queued);

      gated.resolve(second);
      gated.resolve(queued);
      text = await readSseUntil(reader, decoder, text, (chunk) =>
        chunk.includes("event: run.finished"),
      );
      expect(text).toContain(`"runId":"${queued}"`);
      expect(text.split("event: run.finished").length - 1).toBe(1);

      let done = false;
      const deadline = Date.now() + 2000;
      while (!done && Date.now() < deadline) {
        const chunk = await readWithTimeout(reader, Math.max(1, deadline - Date.now()));
        if (chunk.done) {
          done = true;
          break;
        }
        text += decoder.decode(chunk.value ?? new Uint8Array(), { stream: true });
      }
      expect(done).toBe(true);
      expect(text).not.toContain("event: snapshot");

      const run = await withDb(seeded.dir, (db) => getRunById(db, queued));
      expect(run?.status).toBe("succeeded");
      const task = await withDb(seeded.dir, (db) => getTaskById(db, "T-03"));
      expect(task?.status).toBe("review");
    } finally {
      gated.drain();
      await reader?.cancel().catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 30));
      testApp.close();
    }
  });
});
