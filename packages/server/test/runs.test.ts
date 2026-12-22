import type { RunEvent } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import type { AppHandle } from "../src/app";
import {
  authHeaders,
  cleanupDirs,
  createTestApp,
  jsonRequest,
  readError,
  seedPlan,
  TEST_CSRF,
  TEST_TOKEN,
  tempDir,
} from "./helpers";

afterEach(() => {
  cleanupDirs();
});

type Starter = NonNullable<Parameters<typeof createTestApp>[0]>["runStarter"];

interface PlannedResult {
  app: AppHandle["app"];
  close: () => void;
  started: Array<{ taskId: string; runId: string; signal: AbortSignal }>;
  script: (input: {
    runId: string;
    taskId: string;
    signal: AbortSignal;
    emit: (event: RunEvent) => void;
  }) => Promise<void>;
}

async function planned(script: PlannedResult["script"]): Promise<PlannedResult> {
  const dir = tempDir("eka-runs-");
  const seeded = await seedPlan({ projectRoot: dir });
  const started: PlannedResult["started"] = [];
  const starter: Starter = async (
    input: NonNullable<Starter> extends (args: infer A) => unknown ? A : never,
  ) => {
    started.push({ taskId: input.taskId, runId: input.runId, signal: input.signal });
    await script(input);
    return { status: "succeeded", exitCode: 0 };
  };
  const testApp = await createTestApp({
    projectRoot: dir,
    homeDir: seeded.homeDir,
    init: false,
    runStarter: starter,
  });
  return {
    app: testApp.app,
    close: testApp.close,
    started,
    script,
  };
}

function makeEvent(runId: string, seq: number): RunEvent {
  if (seq === 1)
    return { runId, seq, at: "2026-12-22T10:00:00Z", type: "run.started", agent: "builtin" };
  if (seq === 2)
    return {
      runId,
      seq,
      at: "2026-12-22T10:00:01Z",
      type: "tool.call",
      tool: "write_file",
      input: { path: "src/a.ts" },
    };
  if (seq === 3)
    return {
      runId,
      seq,
      at: "2026-12-22T10:00:02Z",
      type: "tool.result",
      tool: "write_file",
      ok: true,
      summary: "wrote src/a.ts",
    };
  return {
    runId,
    seq,
    at: "2026-12-22T10:00:03Z",
    type: "run.finished",
    status: "done",
    summary: "done",
    diffStat: { files: 1, additions: 5, deletions: 1 },
  };
}

async function startRun(app: AppHandle["app"], taskId = "T-01"): Promise<string> {
  const response = await jsonRequest(app, `/api/tasks/${taskId}/run`, {
    method: "POST",
    body: {},
  });
  const body = (await response.json()) as { runId: string };
  return body.runId;
}

describe("run routes", () => {
  it("starts a run with 202 and returns eventsUrl", async () => {
    const { app, close } = await planned(async (input) => {
      input.emit(makeEvent(input.runId, 1));
    });
    try {
      const response = await jsonRequest(app, "/api/tasks/T-01/run", {
        method: "POST",
        body: { agent: "builtin" },
      });
      expect(response.status).toBe(202);
      const body = (await response.json()) as {
        runId: string;
        taskId: string;
        status: string;
        eventsUrl: string;
      };
      expect(body.taskId).toBe("T-01");
      expect(["queued", "running"]).toContain(body.status);
      expect(body.eventsUrl).toBe(`/api/runs/${body.runId}/events`);
      expect(body.runId).toMatch(/^run_/);
    } finally {
      close();
    }
  });

  it("rejects unknown fields and unknown tasks", async () => {
    const { app, close } = await planned(async () => {});
    try {
      const bad = await jsonRequest(app, "/api/tasks/T-01/run", {
        method: "POST",
        body: { agent: "builtin", extra: true },
      });
      expect(bad.status).toBe(400);
      const missing = await jsonRequest(app, "/api/tasks/T-99/run", {
        method: "POST",
        body: {},
      });
      expect(missing.status).toBe(404);
      const error = await readError(missing);
      expect(error.error.code).toBe("NOT_FOUND");
    } finally {
      close();
    }
  });

  it("requires auth and CSRF", async () => {
    const { app, close } = await planned(async () => {});
    try {
      const noAuth = await app.request("/api/tasks/T-01/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(noAuth.status).toBe(401);
      const noCsrf = await app.request("/api/tasks/T-01/run", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${TEST_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
      });
      expect(noCsrf.status).toBe(403);
      const csrfHeader = await app.request("/api/tasks/T-01/run", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${TEST_TOKEN}`,
          Cookie: `eka_csrf=${TEST_CSRF}`,
          "X-EKA-CSRF": TEST_CSRF,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
      });
      expect(csrfHeader.status).toBe(202);
    } finally {
      close();
    }
  });

  it("lists and gets runs", async () => {
    const { app, close } = await planned(async (input) => {
      input.emit(makeEvent(input.runId, 1));
    });
    try {
      const runId = await startRun(app);
      const list = await jsonRequest(app, "/api/runs?taskId=T-01");
      expect(list.status).toBe(200);
      const listBody = (await list.json()) as { runs: Array<{ id: string; taskId: string }> };
      expect(listBody.runs).toHaveLength(1);
      expect(listBody.runs[0]?.taskId).toBe("T-01");

      const detail = await jsonRequest(app, `/api/runs/${runId}`);
      expect(detail.status).toBe(200);
      const detailBody = (await detail.json()) as { run: { id: string } };
      expect(detailBody.run.id).toBe(runId);

      const unknown = await jsonRequest(app, "/api/runs/run_missing");
      expect(unknown.status).toBe(404);
    } finally {
      close();
    }
  });

  it("returns 404 when cancelling an unknown run", async () => {
    const { app, close } = await planned(async () => {});
    try {
      const response = await jsonRequest(app, "/api/runs/run_missing/cancel", {
        method: "POST",
        body: {},
      });
      expect(response.status).toBe(404);
    } finally {
      close();
    }
  });

  it("replays persisted events from Last-Event-ID in an SSE stream", async () => {
    let release: (() => void) | undefined;
    const { app, close } = await planned(
      (input) =>
        new Promise<void>((resolve) => {
          input.emit(makeEvent(input.runId, 1));
          input.emit(makeEvent(input.runId, 2));
          release = resolve;
        }),
    );
    try {
      const runId = await startRun(app);
      await new Promise((resolve) => setTimeout(resolve, 80));

      const response = await app.request(`/api/runs/${runId}/events?lastEventId=1`, {
        headers: authHeaders(),
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/event-stream");
      const reader = response.body?.getReader();
      expect(reader).toBeDefined();
      const decoder = new TextDecoder();
      let text = "";
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline) {
        const chunk = await reader?.read();
        if (chunk === undefined) break;
        const { value, done } = chunk;
        if (done) break;
        text += decoder.decode(value, { stream: true });
        if (text.includes("id: 2\n")) break;
      }
      // Persisted event 1 must NOT be replayed; event 2 must be.
      expect(text).not.toContain("id: 1\n");
      expect(text).toContain("id: 2\n");
      expect(text).toContain("event: tool.call");
      release?.();
    } finally {
      close();
    }
  });

  it("sends heartbeat comments on live SSE streams", async () => {
    let release: (() => void) | undefined;
    const { app, close } = await planned(
      (input) =>
        new Promise<void>((resolve) => {
          input.emit(makeEvent(input.runId, 1));
          release = resolve;
        }),
    );
    try {
      const runId = await startRun(app);
      await new Promise((resolve) => setTimeout(resolve, 80));
      const response = await app.request(`/api/runs/${runId}/events`, {
        headers: authHeaders(),
      });
      const reader = response.body?.getReader();
      const decoder = new TextDecoder();
      let text = "";
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline) {
        const chunk = await reader?.read();
        if (chunk === undefined) break;
        const { value, done } = chunk;
        if (done) break;
        text += decoder.decode(value, { stream: true });
        if (text.includes(": heartbeat")) break;
      }
      expect(text).toContain(": heartbeat");
      release?.();
    } finally {
      close();
    }
  });

  it("renders a plain-text log for a run", async () => {
    const { app, close } = await planned(async (input) => {
      input.emit(makeEvent(input.runId, 1));
      input.emit(makeEvent(input.runId, 2));
      input.emit(makeEvent(input.runId, 3));
    });
    try {
      const runId = await startRun(app);
      await new Promise((resolve) => setTimeout(resolve, 80));
      const response = await jsonRequest(app, `/api/runs/${runId}/log`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/plain");
      const text = await response.text();
      expect(text).toContain("started agent=builtin");
      expect(text).toContain("write_file");
      expect(text).toContain("wrote src/a.ts");
    } finally {
      close();
    }
  });
});
