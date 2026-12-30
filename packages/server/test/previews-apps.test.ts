import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readProjectConfig, writeProjectConfig } from "@ekatools/core";
import type { PreviewApp, PreviewDto } from "@ekatools/shared";
import { MANAGED_GITIGNORE_BLOCK } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import type { PreviewManagerLike } from "../src/routes/context";
import { cleanupDirs, createTestApp, jsonRequest, readError, seedPlan, tempDir } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

function makePreviewDto(overrides: Partial<PreviewDto> = {}): PreviewDto {
  return {
    id: "pv_base_test",
    taskId: "base",
    appId: "web",
    appLabel: "Web app",
    appDir: "apps/web",
    port: 5173,
    url: "/preview/pv_base_test/",
    status: "ready",
    framework: "custom",
    startedAt: "2026-12-22T10:00:00Z",
    lastActivityAt: "2026-12-22T10:00:05Z",
    ...overrides,
  };
}

interface Started {
  taskId: string;
  appId?: string;
  previewConfig?: unknown;
  command?: string[];
}

function stubManager(started: Started[]): PreviewManagerLike {
  const dto = makePreviewDto();
  return {
    async start(input) {
      started.push(input);
      return {
        ...dto,
        taskId: input.taskId,
        ...(input.appId !== undefined ? { appId: input.appId } : {}),
      };
    },
    async stop() {
      return { status: "stopped" };
    },
    get(id) {
      return id === dto.id ? dto : undefined;
    },
    list() {
      return [dto];
    },
    log() {
      return "";
    },
  };
}

function git(dir: string, args: string[]): void {
  const proc = Bun.spawnSync(["git", "-C", dir, ...args], { stdout: "pipe", stderr: "pipe" });
  if (proc.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${proc.stderr.toString()}`);
  }
}

function makeRepo(dir: string): void {
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Test User"]);
  writeFileSync(join(dir, ".gitignore"), `${MANAGED_GITIGNORE_BLOCK}\n`);
  writeFileSync(join(dir, "README.md"), "# test\n");
  mkdirSync(join(dir, "apps", "web"), { recursive: true });
  mkdirSync(join(dir, "apps", "api"), { recursive: true });
  writeFileSync(join(dir, "apps", "web", ".gitkeep"), "");
  writeFileSync(join(dir, "apps", "api", ".gitkeep"), "");
  git(dir, ["add", ".gitignore", "README.md", "apps"]);
  git(dir, ["-c", "commit.gpgsign=false", "commit", "-m", "initial"]);
}

async function setup() {
  const dir = tempDir("eka-preview-apps-");
  makeRepo(dir);
  const seeded = await seedPlan({ projectRoot: dir });
  const config = readProjectConfig(dir);
  writeProjectConfig(dir, {
    ...config,
    preview: {
      ...config.preview,
      apps: [
        {
          id: "web",
          label: "Web app",
          dir: "apps/web",
          command: ["bun", "run", "dev"],
          port: null,
        },
        { id: "api", label: "API", dir: "apps/api", command: ["node", "server.js"], port: null },
      ],
    },
  });
  const started: Started[] = [];
  const testApp = await createTestApp({
    projectRoot: dir,
    homeDir: seeded.homeDir,
    init: false,
    previewManager: stubManager(started),
  });
  return { ...testApp, projectId: seeded.projectId, started, root: dir };
}

async function startWorktree(app: Awaited<ReturnType<typeof setup>>["app"]): Promise<string> {
  const response = await jsonRequest(app, "/api/tasks/T-01/start", {
    method: "POST",
    body: {},
  });
  expect(response.status).toBe(201);
  const body = (await response.json()) as { worktree: { worktreePath: string } };
  return body.worktree.worktreePath;
}

describe("preview apps API", () => {
  it("returns configured apps for the base project and requires auth", async () => {
    const { app, close, projectId } = await setup();
    try {
      const unauthenticated = await app.request(`/api/projects/${projectId}/preview/apps`);
      expect(unauthenticated.status).toBe(401);
      const response = await jsonRequest(app, `/api/projects/${projectId}/preview/apps`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as { apps: PreviewApp[] };
      expect(body.apps.map((app) => app.id)).toEqual(["web", "api"]);
      expect(body.apps[0]).toMatchObject({
        id: "web",
        label: "Web app",
        dir: "apps/web",
        command: ["bun", "run", "dev"],
      });
    } finally {
      close();
    }
  });

  it("returns apps for a task worktree and 404s for unknown tasks", async () => {
    const { app, close, projectId, root } = await setup();
    try {
      const worktree = await startWorktree(app);
      const response = await jsonRequest(
        app,
        `/api/projects/${projectId}/preview/apps?taskId=T-01`,
      );
      expect(response.status).toBe(200);
      const body = (await response.json()) as { apps: PreviewApp[] };
      expect(body.apps.map((app) => app.id)).toEqual(["web", "api"]);
      expect(worktree).toContain(join(root, ".ekatools", "worktrees", "T-01"));

      const missing = await jsonRequest(app, `/api/projects/${projectId}/preview/apps?taskId=T-99`);
      expect(missing.status).toBe(404);
      expect((await readError(missing)).error.code).toBe("NOT_FOUND");

      const noWorktree = await jsonRequest(
        app,
        `/api/projects/${projectId}/preview/apps?taskId=T-02`,
      );
      expect(noWorktree.status).toBe(409);
      expect((await readError(noWorktree)).error.code).toBe("PREVIEW_NO_WORKTREE");
    } finally {
      close();
    }
  });

  it("passes the selected appId and preview config to the manager", async () => {
    const { app, close, projectId, started } = await setup();
    try {
      const response = await jsonRequest(app, `/api/projects/${projectId}/preview/start`, {
        method: "POST",
        body: { appId: "web" },
      });
      expect(response.status).toBe(201);
      const body = (await response.json()) as { preview: PreviewDto };
      expect(body.preview.appId).toBe("web");
      expect(started).toHaveLength(1);
      expect(started[0]?.appId).toBe("web");
      expect(started[0]?.previewConfig).toMatchObject({
        apps: [{ id: "web" }, { id: "api" }],
      });
    } finally {
      close();
    }
  });

  it("requires an appId when multiple apps are detected and rejects unknown apps", async () => {
    const { app, close, projectId, started } = await setup();
    try {
      const required = await jsonRequest(app, `/api/projects/${projectId}/preview/start`, {
        method: "POST",
        body: {},
      });
      expect(required.status).toBe(409);
      const error = await readError(required);
      expect(error.error.code).toBe("PREVIEW_APP_REQUIRED");
      expect(error.error.details).toEqual({ appIds: ["web", "api"] });
      expect(started).toHaveLength(0);

      const unknown = await jsonRequest(app, `/api/projects/${projectId}/preview/start`, {
        method: "POST",
        body: { appId: "missing" },
      });
      expect(unknown.status).toBe(400);
      const unknownError = await readError(unknown);
      expect(unknownError.error.code).toBe("VALIDATION_ERROR");
      expect(unknownError.error.details).toMatchObject({ appId: "missing" });
    } finally {
      close();
    }
  });

  it("validates dangerous commands against the selected app directory", async () => {
    const { app, close, projectId, started, root } = await setup();
    try {
      const dangerous = await jsonRequest(app, `/api/projects/${projectId}/preview/start`, {
        method: "POST",
        body: { appId: "web", command: ["sudo", "rm", "-rf", "/"] },
      });
      expect(dangerous.status).toBe(409);
      expect((await readError(dangerous)).error.code).toBe("CONFIRMATION_REQUIRED");
      expect(started).toHaveLength(0);

      writeFileSync(
        join(root, "apps", "web", "package.json"),
        JSON.stringify({ scripts: { dev: "rm -rf /" } }),
      );
      const config = readProjectConfig(root);
      writeProjectConfig(root, {
        ...config,
        preview: {
          ...config.preview,
          apps: [
            {
              id: "script",
              label: "Script",
              dir: "apps/web",
              command: ["npm", "run", "dev"],
              port: null,
            },
          ],
        },
      });
      const scripted = await jsonRequest(app, `/api/projects/${projectId}/preview/start`, {
        method: "POST",
        body: { appId: "script" },
      });
      expect(scripted.status).toBe(409);
      expect((await readError(scripted)).error.code).toBe("CONFIRMATION_REQUIRED");

      const confirmed = await jsonRequest(app, `/api/projects/${projectId}/preview/start`, {
        method: "POST",
        body: { appId: "script", confirmCommand: true },
      });
      expect(confirmed.status).toBe(201);
      expect(started[0]?.appId).toBe("script");
    } finally {
      close();
    }
  });

  it("returns 404 for unknown projects", async () => {
    const { app, close } = await setup();
    try {
      const response = await jsonRequest(app, "/api/projects/proj_missing/preview/apps");
      expect(response.status).toBe(404);
      expect((await readError(response)).error.code).toBe("NOT_FOUND");
    } finally {
      close();
    }
  });
});
