import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EKATOOLS_DIR, EkaError, MANAGED_GITIGNORE_BLOCK, type PreviewDto } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import type { AppHandle } from "../src/app";
import type { PreviewManagerLike } from "../src/routes/context";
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

function makePreviewDto(overrides: Partial<PreviewDto> = {}): PreviewDto {
  return {
    id: "pv_T-01_test",
    taskId: "T-01",
    port: 5173,
    url: "http://127.0.0.1:5173",
    status: "ready",
    framework: "vite",
    startedAt: "2026-12-22T10:00:00Z",
    lastActivityAt: "2026-12-22T10:00:05Z",
    ...overrides,
  };
}

interface StubState {
  started: Array<{
    taskId: string;
    worktree: string;
    command?: string[];
    installFirst?: boolean;
    envOptIn?: boolean;
  }>;
  stopped: string[];
  logCalls: Array<{ id: string; lines?: string }>;
  dto: PreviewDto;
  startError?: Error;
  logText: string;
}

function stubManager(state: StubState): PreviewManagerLike {
  return {
    async start(input) {
      state.started.push(input);
      if (state.startError !== undefined) throw state.startError;
      return state.dto;
    },
    async stop(id) {
      state.stopped.push(id);
      return { status: "stopped" };
    },
    get(id) {
      return id === state.dto.id ? state.dto : undefined;
    },
    list(taskId) {
      return taskId === undefined ? [state.dto] : state.dto.taskId === taskId ? [state.dto] : [];
    },
    log(id, lines) {
      state.logCalls.push({ id, ...(lines !== undefined ? { lines } : {}) });
      return state.logText;
    },
  };
}

interface Planned {
  app: AppHandle["app"];
  close: () => void;
  dir: string;
  projectId: string;
  state: StubState;
}

async function planned(opts: { startError?: Error } = {}): Promise<Planned> {
  const dir = tempDir("eka-preview-");
  makeIgnoredRepo(dir);
  const seeded = await seedPlan({ projectRoot: dir });
  const state: StubState = {
    started: [],
    stopped: [],
    logCalls: [],
    dto: makePreviewDto(),
    ...(opts.startError !== undefined ? { startError: opts.startError } : {}),
    logText: "[preview] spawned pid=123\n[preview] ready\n",
  };
  const testApp = await createTestApp({
    projectRoot: dir,
    homeDir: seeded.homeDir,
    init: false,
    previewManager: stubManager(state),
  });
  return {
    app: testApp.app,
    close: testApp.close,
    dir: testApp.dir,
    projectId: seeded.projectId,
    state,
  };
}

async function startWorktree(app: AppHandle["app"], taskId = "T-01"): Promise<string> {
  const response = await jsonRequest(app, `/api/tasks/${taskId}/start`, {
    method: "POST",
    body: {},
  });
  expect(response.status).toBe(201);
  const body = (await response.json()) as { worktree: { worktreePath: string } };
  return body.worktree.worktreePath;
}

async function readSseUntil(
  response: Response,
  predicate: (text: string) => boolean,
  timeoutMs = 3000,
): Promise<string> {
  const reader = response.body?.getReader();
  const decoder = new TextDecoder();
  let text = "";
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const chunk = await reader?.read();
    if (chunk === undefined) break;
    const { value, done } = chunk;
    if (done) break;
    text += decoder.decode(value, { stream: true });
    if (predicate(text)) break;
  }
  await reader?.cancel().catch(() => {});
  return text;
}

describe("preview routes", () => {
  it("starts a preview for a task with a worktree (201)", async () => {
    const { app, close, dir, state } = await planned();
    try {
      const worktree = await startWorktree(app);
      const response = await jsonRequest(app, "/api/tasks/T-01/preview/start", {
        method: "POST",
        body: {},
      });
      expect(response.status).toBe(201);
      const body = (await response.json()) as { preview: PreviewDto };
      expect(body.preview.id).toBe("pv_T-01_test");
      expect(body.preview.status).toBe("ready");
      expect(body.preview.url).toBe("http://127.0.0.1:5173");
      expect(state.started).toHaveLength(1);
      expect(state.started[0]?.taskId).toBe("T-01");
      expect(state.started[0]?.worktree).toBe(join(dir, EKATOOLS_DIR, "worktrees", "T-01"));
      expect(worktree).toBe(join(dir, EKATOOLS_DIR, "worktrees", "T-01"));
    } finally {
      close();
    }
  });

  it("starts a base-branch preview from the project root (201)", async () => {
    const { app, close, dir, projectId, state } = await planned();
    try {
      const response = await jsonRequest(app, `/api/projects/${projectId}/preview/start`, {
        method: "POST",
        body: {},
      });
      expect(response.status).toBe(201);
      const body = (await response.json()) as { preview: PreviewDto };
      expect(body.preview.id).toBe("pv_T-01_test");
      expect(state.started).toHaveLength(1);
      expect(state.started[0]?.taskId).toBe("base");
      expect(state.started[0]?.worktree).toBe(dir);
    } finally {
      close();
    }
  });

  it("returns 404 when starting a base preview for an unknown project", async () => {
    const { app, close, state } = await planned();
    try {
      const response = await jsonRequest(app, "/api/projects/proj_missing/preview/start", {
        method: "POST",
        body: {},
      });
      expect(response.status).toBe(404);
      const error = await readError(response);
      expect(error.error.code).toBe("NOT_FOUND");
      expect(state.started).toHaveLength(0);
    } finally {
      close();
    }
  });

  it("rejects unknown body fields on base preview start with 400", async () => {
    const { app, close, projectId } = await planned();
    try {
      const response = await jsonRequest(app, `/api/projects/${projectId}/preview/start`, {
        method: "POST",
        body: { unknown: true },
      });
      expect(response.status).toBe(400);
      const error = await readError(response);
      expect(error.error.code).toBe("VALIDATION_ERROR");
    } finally {
      close();
    }
  });

  it("requires command confirmation for dangerous base preview commands", async () => {
    const { app, close, projectId, state } = await planned();
    try {
      const response = await jsonRequest(app, `/api/projects/${projectId}/preview/start`, {
        method: "POST",
        body: { command: ["sudo", "rm", "-rf", "/"] },
      });
      expect(response.status).toBe(409);
      const error = await readError(response);
      expect(error.error.code).toBe("CONFIRMATION_REQUIRED");
      expect(state.started).toHaveLength(0);
    } finally {
      close();
    }
  });

  it("returns 404 for an unknown task", async () => {
    const { app, close } = await planned();
    try {
      const response = await jsonRequest(app, "/api/tasks/T-99/preview/start", {
        method: "POST",
        body: {},
      });
      expect(response.status).toBe(404);
      const error = await readError(response);
      expect(error.error.code).toBe("NOT_FOUND");
    } finally {
      close();
    }
  });

  it("returns 409 with PREVIEW_NO_WORKTREE when the task has no worktree", async () => {
    const { app, close, state } = await planned();
    try {
      const response = await jsonRequest(app, "/api/tasks/T-01/preview/start", {
        method: "POST",
        body: {},
      });
      expect(response.status).toBe(409);
      const error = await readError(response);
      expect(error.error.code).toBe("PREVIEW_NO_WORKTREE");
      expect(error.error.remediation).toContain("eka task start");
      expect(state.started).toHaveLength(0);
    } finally {
      close();
    }
  });

  it("maps PREVIEW_ALREADY_RUNNING from the manager to 409", async () => {
    const { app, close } = await planned({
      startError: new EkaError("PREVIEW_ALREADY_RUNNING", "A preview is already running"),
    });
    try {
      await startWorktree(app);
      const response = await jsonRequest(app, "/api/tasks/T-01/preview/start", {
        method: "POST",
        body: {},
      });
      expect(response.status).toBe(409);
      const error = await readError(response);
      expect(error.error.code).toBe("PREVIEW_ALREADY_RUNNING");
    } finally {
      close();
    }
  });

  it("stops a preview and returns the dto (200)", async () => {
    const { app, close, state } = await planned();
    try {
      const response = await jsonRequest(app, "/api/previews/pv_T-01_test/stop", {
        method: "POST",
        body: {},
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as { preview: PreviewDto };
      expect(body.preview.status).toBe("stopped");
      expect(state.stopped).toEqual(["pv_T-01_test"]);
    } finally {
      close();
    }
  });

  it("returns 404 when stopping an unknown preview", async () => {
    const { app, close, state } = await planned();
    try {
      const response = await jsonRequest(app, "/api/previews/pv_missing/stop", {
        method: "POST",
        body: {},
      });
      expect(response.status).toBe(404);
      expect(state.stopped).toHaveLength(0);
    } finally {
      close();
    }
  });

  it("lists previews with an optional task filter", async () => {
    const { app, close } = await planned();
    try {
      const all = await jsonRequest(app, "/api/previews");
      expect(all.status).toBe(200);
      const allBody = (await all.json()) as { previews: PreviewDto[] };
      expect(allBody.previews).toHaveLength(1);

      const filtered = await jsonRequest(app, "/api/previews?taskId=T-01");
      expect(filtered.status).toBe(200);
      const filteredBody = (await filtered.json()) as { previews: PreviewDto[] };
      expect(filteredBody.previews).toHaveLength(1);

      const empty = await jsonRequest(app, "/api/previews?taskId=T-02");
      expect(empty.status).toBe(200);
      const emptyBody = (await empty.json()) as { previews: PreviewDto[] };
      expect(emptyBody.previews).toHaveLength(0);
    } finally {
      close();
    }
  });

  it("gets a preview by id and 404s on unknown ids", async () => {
    const { app, close } = await planned();
    try {
      const found = await jsonRequest(app, "/api/previews/pv_T-01_test");
      expect(found.status).toBe(200);
      const foundBody = (await found.json()) as { preview: PreviewDto };
      expect(foundBody.preview.id).toBe("pv_T-01_test");

      const missing = await jsonRequest(app, "/api/previews/pv_missing");
      expect(missing.status).toBe(404);
    } finally {
      close();
    }
  });

  it("returns a plain-text log and forwards the lines param", async () => {
    const { app, close, state } = await planned();
    try {
      const response = await jsonRequest(app, "/api/previews/pv_T-01_test/log?lines=5");
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/plain");
      const text = await response.text();
      expect(text).toContain("[preview] spawned pid=123");
      expect(text).toContain("[preview] ready");
      expect(state.logCalls[0]?.id).toBe("pv_T-01_test");
      expect(state.logCalls[0]?.lines).toBe("5");
    } finally {
      close();
    }
  });

  it("returns 404 for the log of an unknown preview", async () => {
    const { app, close } = await planned();
    try {
      const response = await jsonRequest(app, "/api/previews/pv_missing/log");
      expect(response.status).toBe(404);
    } finally {
      close();
    }
  });

  it("streams an initial status event with heartbeats over SSE", async () => {
    const { app, close } = await planned();
    try {
      const response = await app.request("/api/previews/pv_T-01_test/events", {
        headers: authHeaders(),
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/event-stream");
      const text = await readSseUntil(response, (current) => current.includes(": heartbeat"));
      expect(text).toContain("event: preview.status");
      expect(text).toContain('"status":"ready"');
      expect(text).toContain("id: pv_T-01_test:");
      expect(text).toContain(": heartbeat");
    } finally {
      close();
    }
  });

  it("emits a status-change event when the manager status changes", async () => {
    const { app, close, state } = await planned();
    try {
      const response = await app.request("/api/previews/pv_T-01_test/events", {
        headers: authHeaders(),
      });
      expect(response.status).toBe(200);
      state.dto = { ...state.dto, status: "crashed" };
      const text = await readSseUntil(response, (current) =>
        current.includes('"status":"crashed"'),
      );
      expect(text).toContain('"status":"crashed"');
    } finally {
      close();
    }
  });

  it("returns 404 for the events stream of an unknown preview", async () => {
    const { app, close } = await planned();
    try {
      const response = await app.request("/api/previews/pv_missing/events", {
        headers: authHeaders(),
      });
      expect(response.status).toBe(404);
    } finally {
      close();
    }
  });

  it("accepts an explicit command and installFirst in the body", async () => {
    const { app, close, state } = await planned();
    try {
      await startWorktree(app);
      const response = await jsonRequest(app, "/api/tasks/T-01/preview/start", {
        method: "POST",
        body: { command: ["bun", "run", "dev"], installFirst: true },
      });
      expect(response.status).toBe(201);
      expect(state.started[0]?.command).toEqual(["bun", "run", "dev"]);
      expect(state.started[0]?.installFirst).toBe(true);
    } finally {
      close();
    }
  });

  it("forwards the envOptIn opt-in flag to the preview manager", async () => {
    const { app, close, state } = await planned();
    try {
      await startWorktree(app);
      const response = await jsonRequest(app, "/api/tasks/T-01/preview/start", {
        method: "POST",
        body: { envOptIn: true },
      });
      expect(response.status).toBe(201);
      expect(state.started[0]?.envOptIn).toBe(true);
    } finally {
      close();
    }
  });

  it("omits optional fields when the body is empty", async () => {
    const { app, close, state } = await planned();
    try {
      await startWorktree(app);
      const response = await jsonRequest(app, "/api/tasks/T-01/preview/start", {
        method: "POST",
        body: {},
      });
      expect(response.status).toBe(201);
      expect(state.started[0]?.installFirst).toBeUndefined();
      expect(state.started[0]?.command).toBeUndefined();
    } finally {
      close();
    }
  });

  it("rejects unknown body fields with 400", async () => {
    const { app, close } = await planned();
    try {
      await startWorktree(app);
      const response = await jsonRequest(app, "/api/tasks/T-01/preview/start", {
        method: "POST",
        body: { unknown: true },
      });
      expect(response.status).toBe(400);
      const error = await readError(response);
      expect(error.error.code).toBe("VALIDATION_ERROR");
    } finally {
      close();
    }
  });

  it("requires auth and CSRF on mutating routes", async () => {
    const { app, close } = await planned();
    try {
      const noAuth = await app.request("/api/tasks/T-01/preview/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(noAuth.status).toBe(401);
      const noCsrf = await app.request("/api/tasks/T-01/preview/start", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${TEST_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
      });
      expect(noCsrf.status).toBe(403);
      const csrfHeader = await app.request("/api/previews/pv_T-01_test/stop", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${TEST_TOKEN}`,
          Cookie: `eka_csrf=${TEST_CSRF}`,
          "X-EKA-CSRF": TEST_CSRF,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
      });
      expect(csrfHeader.status).toBe(200);
    } finally {
      close();
    }
  });

  it("requires auth on read routes", async () => {
    const { app, close } = await planned();
    try {
      const paths = [
        "/api/previews",
        "/api/previews/pv_T-01_test",
        "/api/previews/pv_T-01_test/log",
        "/api/previews/pv_T-01_test/events",
      ];
      for (const path of paths) {
        const response = await app.request(path);
        expect(response.status).toBe(401);
      }
    } finally {
      close();
    }
  });

  it("does not create the worktree directory when starting a preview for a task without one", async () => {
    const { app, close, dir } = await planned();
    try {
      const response = await jsonRequest(app, "/api/tasks/T-01/preview/start", {
        method: "POST",
        body: {},
      });
      expect(response.status).toBe(409);
      expect(existsSync(join(dir, EKATOOLS_DIR, "worktrees", "T-01"))).toBe(false);
    } finally {
      close();
    }
  });
});
