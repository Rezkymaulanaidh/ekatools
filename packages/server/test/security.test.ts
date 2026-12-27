import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LlmChatClient } from "@ekatools/core";
import { type ChatSessionDto, MANAGED_GITIGNORE_BLOCK, type PreviewDto } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import type { AppHandle } from "../src/app";
import { resolveChatRuntime } from "../src/chat/runtime";
import type { PreviewManagerLike, RouteContext } from "../src/routes/context";
import {
  cleanupDirs,
  createTestApp,
  jsonRequest,
  readError,
  seedPlan,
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

function makePreviewDto(): PreviewDto {
  return {
    id: "pv_T-01_test",
    taskId: "T-01",
    port: 5173,
    url: "http://127.0.0.1:5173",
    status: "ready",
    framework: "vite",
    startedAt: "2026-12-22T10:00:00Z",
    lastActivityAt: "2026-12-22T10:00:05Z",
  };
}

interface StubState {
  started: Array<{ taskId: string; worktree: string; command?: string[] }>;
  dto: PreviewDto;
}

function stubManager(state: StubState): PreviewManagerLike {
  return {
    async start(input) {
      state.started.push({
        taskId: input.taskId,
        worktree: input.worktree,
        command: input.command,
      });
      return state.dto;
    },
    async stop() {
      return { status: "stopped" };
    },
    get(id) {
      return id === state.dto.id ? state.dto : undefined;
    },
    list(taskId) {
      return taskId === undefined || state.dto.taskId === taskId ? [state.dto] : [];
    },
    log() {
      return "";
    },
  };
}

async function planned(opts: { packageJsonScripts?: Record<string, string> } = {}): Promise<{
  app: AppHandle["app"];
  close: () => void;
  state: StubState;
  projectId: string;
}> {
  const dir = tempDir("eka-security-");
  makeIgnoredRepo(dir);
  if (opts.packageJsonScripts !== undefined) {
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "app", scripts: opts.packageJsonScripts }),
    );
    git(dir, ["add", "package.json"]);
    git(dir, ["-c", "commit.gpgsign=false", "commit", "-m", "add package.json"]);
  }
  const seeded = await seedPlan({ projectRoot: dir });
  const state: StubState = { started: [], dto: makePreviewDto() };
  const testApp = await createTestApp({
    projectRoot: dir,
    homeDir: seeded.homeDir,
    init: false,
    previewManager: stubManager(state),
  });
  return { app: testApp.app, close: testApp.close, state, projectId: seeded.projectId };
}

async function startWorktree(app: AppHandle["app"]): Promise<void> {
  const response = await jsonRequest(app, "/api/tasks/T-01/start", {
    method: "POST",
    body: {},
  });
  expect(response.status).toBe(201);
}

describe("csrf without token", () => {
  it("returns 403 AUTH_CSRF_INVALID for a mutation without csrf header or cookie", async () => {
    const { app, close } = await createTestApp({ init: false });
    try {
      const response = await jsonRequest(app, "/api/projects", {
        method: "POST",
        body: { name: "Demo App" },
        csrf: false,
      });
      expect(response.status).toBe(403);
      const error = await readError(response);
      expect(error.error.code).toBe("AUTH_CSRF_INVALID");
    } finally {
      close();
    }
  });
});

describe("api from non-loopback origin", () => {
  it("refuses https://evil.example with 403 EXTERNAL_ORIGIN", async () => {
    const { app, close } = await createTestApp();
    try {
      const response = await app.request("/api/projects", {
        headers: { Authorization: `Bearer ${TEST_TOKEN}`, Origin: "https://evil.example" },
      });
      expect(response.status).toBe(403);
      expect((await readError(response)).error.code).toBe("EXTERNAL_ORIGIN");
    } finally {
      close();
    }
  });
});

describe("preview path without token", () => {
  it("returns 401 for a preview proxy request without a session token", async () => {
    const { app, close } = await planned();
    try {
      const response = await app.request("/preview/pv_T-01_test/");
      expect(response.status).toBe(401);
      const body = (await response.json()) as { error?: { code?: string } };
      expect(body.error?.code).toBe("AUTH_MISSING_TOKEN");
    } finally {
      close();
    }
  });
});

describe("malicious package.json preview script", () => {
  it("requires confirmCommand for a custom command and shows the command in the error", async () => {
    const { app, close, state } = await planned({
      packageJsonScripts: { dev: "rm -rf /" },
    });
    try {
      await startWorktree(app);
      const response = await jsonRequest(app, "/api/tasks/T-01/preview/start", {
        method: "POST",
        body: { command: ["npm", "run", "dev"] },
      });
      expect(response.status).toBe(409);
      const error = await readError(response);
      expect(error.error.code).toBe("CONFIRMATION_REQUIRED");
      expect(error.error.message).toContain("npm run dev");
      expect(state.started).toHaveLength(0);

      const confirmed = await jsonRequest(app, "/api/tasks/T-01/preview/start", {
        method: "POST",
        body: { command: ["npm", "run", "dev"], confirmCommand: true },
      });
      expect(confirmed.status).toBe(201);
      expect(state.started[0]?.command).toEqual(["npm", "run", "dev"]);
    } finally {
      close();
    }
  });

  it("does not require confirmation for a normal custom command", async () => {
    const { app, close, state } = await planned({
      packageJsonScripts: { dev: "vite" },
    });
    try {
      await startWorktree(app);
      const response = await jsonRequest(app, "/api/tasks/T-01/preview/start", {
        method: "POST",
        body: { command: ["vite", "--host", "127.0.0.1"] },
      });
      expect(response.status).toBe(201);
      expect(state.started[0]?.command).toEqual(["vite", "--host", "127.0.0.1"]);
    } finally {
      close();
    }
  });
});

describe("auto-detected preview command policy", () => {
  it("requires confirmation for a dangerous auto-detected dev script without body.command", async () => {
    const { app, close, state } = await planned({
      packageJsonScripts: { dev: "rm -rf /" },
    });
    try {
      await startWorktree(app);
      const response = await jsonRequest(app, "/api/tasks/T-01/preview/start", {
        method: "POST",
        body: {},
      });
      expect(response.status).toBe(409);
      const error = await readError(response);
      expect(error.error.code).toBe("CONFIRMATION_REQUIRED");
      expect(error.error.message).toContain("npm run dev");
      expect(state.started).toHaveLength(0);

      const confirmed = await jsonRequest(app, "/api/tasks/T-01/preview/start", {
        method: "POST",
        body: { confirmCommand: true },
      });
      expect(confirmed.status).toBe(201);
      expect(state.started[0]?.command).toBeUndefined();
    } finally {
      close();
    }
  });

  it("requires confirmation when a lifecycle pre/post script is dangerous", async () => {
    const { app, close, state } = await planned({
      packageJsonScripts: { dev: "vite", predev: "rm -rf /" },
    });
    try {
      await startWorktree(app);
      const response = await jsonRequest(app, "/api/tasks/T-01/preview/start", {
        method: "POST",
        body: { command: ["npm", "--silent", "run", "dev"] },
      });
      expect(response.status).toBe(409);
      expect((await readError(response)).error.code).toBe("CONFIRMATION_REQUIRED");
      expect(state.started).toHaveLength(0);
    } finally {
      close();
    }
  });

  it("allows safe lifecycle scripts", async () => {
    const { app, close, state } = await planned({
      packageJsonScripts: { dev: "vite", predev: "echo pre", postdev: "echo post" },
    });
    try {
      await startWorktree(app);
      const response = await jsonRequest(app, "/api/tasks/T-01/preview/start", {
        method: "POST",
        body: { command: ["npm", "run", "dev"] },
      });
      expect(response.status).toBe(201);
      expect(state.started[0]?.command).toEqual(["npm", "run", "dev"]);
    } finally {
      close();
    }
  });

  it("validates auto-detected commands on the project preview route too", async () => {
    const { app, close, state, projectId } = await planned({
      packageJsonScripts: { dev: "rm -rf /" },
    });
    try {
      const response = await jsonRequest(app, `/api/projects/${projectId}/preview/start`, {
        method: "POST",
        body: {},
      });
      expect(response.status).toBe(409);
      const error = await readError(response);
      expect(error.error.code).toBe("CONFIRMATION_REQUIRED");
      expect(error.error.message).toContain("npm run dev");
      expect(state.started).toHaveLength(0);
    } finally {
      close();
    }
  });
});

describe("chat runtime env-file secret collection", () => {
  it("redacts sensitive values from process env and both env files", async () => {
    const root = tempDir("eka-runtime-root-");
    const home = tempDir("eka-runtime-home-");
    mkdirSync(join(root, ".ekatools"), { recursive: true });
    mkdirSync(join(home, ".config", "ekatools"), { recursive: true });
    writeFileSync(
      join(root, ".ekatools", ".env.local"),
      "PROJECT_API_TOKEN=project-secret-123456\nPUBLIC_FLAG=not-secret-visible\nSHORT_PASSWORD=short\n",
    );
    writeFileSync(
      join(home, ".config", "ekatools", ".env"),
      "HOME_SECRET_PASSWORD=home-secret-123456\n",
    );
    const fakeLlm: LlmChatClient = {
      generateText: async () => ({ text: "" }),
      streamChat: async function* () {
        yield { type: "done", text: "" };
      },
    } as unknown as LlmChatClient;
    const ctx = {
      db: {} as never,
      projectRoot: root,
      homeDir: home,
      env: {
        EKA_MODEL: "openai/gpt-4.1",
        SERVICE_API_KEY: "env-secret-123456",
        PUBLIC_VALUE: "visible-value",
      },
      llmFactory: () => fakeLlm,
    } as unknown as RouteContext;
    const session = { id: "ses_secret_test", projectId: null } as unknown as ChatSessionDto;

    const runtime = await resolveChatRuntime(ctx, session);
    expect(runtime.toolContext.knownSecrets).toContain("env-secret-123456");
    expect(runtime.toolContext.knownSecrets).toContain("project-secret-123456");
    expect(runtime.toolContext.knownSecrets).toContain("home-secret-123456");
    expect(runtime.toolContext.knownSecrets).not.toContain("not-secret-visible");
    expect(runtime.toolContext.knownSecrets).not.toContain("visible-value");
    expect(runtime.toolContext.knownSecrets).not.toContain("short");
  });
});
