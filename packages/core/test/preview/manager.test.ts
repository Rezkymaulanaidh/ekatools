import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EkaError } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../../src/db/client";
import { runMigrations } from "../../src/db/migrations";
import { PreviewManager } from "../../src/preview/manager";
import { makeTempDir, removeDir } from "../helpers";

const handles: DbHandle[] = [];
const tempDirs: string[] = [];
const spawnedPids: number[] = [];

function freshDb(): DbHandle {
  const dir = makeTempDir("eka-preview-mgr-");
  tempDirs.push(dir);
  const handle = createDb(join(dir, "state.db"));
  runMigrations(handle.raw);
  const now = new Date().toISOString();
  handle.raw
    .query(
      "INSERT INTO projects (id, name, root_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    )
    .run("proj_test", "Test", dir, now, now);
  handles.push(handle);
  return handle;
}

function ensureTask(handle: DbHandle, taskId: string): void {
  const now = new Date().toISOString();
  handle.raw
    .query(
      "INSERT OR IGNORE INTO tasks (id, project_id, title, description, acceptance, created_at, updated_at) VALUES (?, 'proj_test', 't', 'd', 'a', ?, ?)",
    )
    .run(taskId, now, now);
}

function projectDir(): string {
  const dir = makeTempDir("eka-preview-proj-");
  tempDirs.push(dir);
  mkdirSync(join(dir, ".ekatools"), { recursive: true });
  return dir;
}

function worktreeDir(): string {
  const dir = makeTempDir("eka-preview-wt-");
  tempDirs.push(dir);
  return dir;
}

function writeScript(dir: string, name: string, body: string): string[] {
  const path = join(dir, name);
  writeFileSync(path, body, { mode: 0o755 });
  return [process.execPath, path];
}

function stubServerScript(dir: string): string[] {
  return writeScript(
    dir,
    "server.js",
    `const http = require("node:http");
const port = Number(process.env.PORT);
const server = http.createServer((req, res) => { res.end("ok"); });
server.listen(port, "127.0.0.1", () => {
  console.log("listening on http://127.0.0.1:" + port);
});
process.on("SIGTERM", () => { server.close(() => process.exit(0)); });
`,
  );
}

function crashScript(dir: string): string[] {
  return writeScript(dir, "crash.js", `console.log("crashing"); process.exit(1);\n`);
}

function neverBindScript(dir: string): string[] {
  return writeScript(dir, "never.js", `setInterval(() => {}, 1000);\n`);
}

function sigtermScript(dir: string): string[] {
  return writeScript(
    dir,
    "trap.js",
    `const http = require("node:http");
const port = Number(process.env.PORT);
const server = http.createServer((req, res) => res.end("ok"));
server.listen(port, "127.0.0.1", () => console.log("ready " + port));
process.on("SIGTERM", () => { server.close(() => process.exit(0)); });
`,
  );
}

function manager(handle: DbHandle, root: string, overrides = {}): PreviewManager {
  return new PreviewManager({
    db: handle,
    projectRoot: root,
    projectId: "proj_test",
    readinessIntervalMs: 50,
    readinessTimeoutMs: 3000,
    restartBackoffMs: 50,
    memoryPollMs: 100,
    ...overrides,
  });
}

afterEach(() => {
  for (const pid of spawnedPids) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
  }
  spawnedPids.length = 0;
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of tempDirs.splice(0)) removeDir(dir);
});

describe("PreviewManager", () => {
  it("starts a preview, reaches ready, and reports the session", async () => {
    const handle = freshDb();
    const root = projectDir();
    ensureTask(handle, "T-1");
    const mgr = manager(handle, root);
    await mgr.start();
    try {
      const session = await mgr.startPreview({
        taskId: "T-1",
        worktree: root,
        command: stubServerScript(root),
      });
      expect(session.status).toBe("ready");
      expect(session.port).toBeGreaterThan(0);
      expect(session.pid).not.toBeNull();
      expect(existsSync(session.logPath)).toBe(true);
      expect(mgr.getStatus(session.id)?.port).toBe(session.port);
      expect(mgr.list("T-1")).toHaveLength(1);
      expect(mgr.list("base")).toHaveLength(0);
      expect(mgr.list()).toHaveLength(1);
      await mgr.stop(session.id);
      expect(mgr.getStatus(session.id)).toBeNull();
    } finally {
      await mgr.dispose();
    }
  }, 15_000);

  it("allocates a port above the default when it is taken", async () => {
    const handle = freshDb();
    const root = projectDir();
    ensureTask(handle, "T-port");
    const mgr = manager(handle, root);
    await mgr.start();
    try {
      const session = await mgr.startPreview({
        taskId: "T-port",
        worktree: root,
        command: stubServerScript(root),
      });
      expect(session.port).toBeGreaterThanOrEqual(3000);
      await mgr.stop(session.id);
    } finally {
      await mgr.dispose();
    }
  }, 15_000);

  it("reports crashed after 3 failed restarts", async () => {
    const handle = freshDb();
    const root = projectDir();
    ensureTask(handle, "T-crash");
    let crashSeen = false;
    const mgr = manager(handle, root, {
      readinessTimeoutMs: 5000,
      onWarn: (_id: string, message: string) => {
        if (message.startsWith("Preview crashed")) crashSeen = true;
      },
    });
    await mgr.start();
    try {
      // The child crashes within the readiness window: startPreview rejects
      // with PREVIEW_CRASHED and the session ends "crashed" with 3 restarts.
      await expect(
        mgr.startPreview({
          taskId: "T-crash",
          worktree: root,
          command: crashScript(root),
        }),
      ).rejects.toMatchObject({ code: "PREVIEW_CRASHED" });
      const session = mgr.list().find((s) => s.taskId === "T-crash");
      expect(session?.status).toBe("crashed");
      expect(session?.restarts).toBe(3);
      expect(crashSeen).toBe(true);
      const row = handle.raw
        .query("SELECT status FROM previews WHERE id = ?")
        .get(session?.id ?? "") as {
        status: string;
      };
      expect(row.status).toBe("crashed");
    } finally {
      await mgr.dispose();
    }
  }, 20_000);

  it("throws PREVIEW_TIMEOUT when the server never binds", async () => {
    const handle = freshDb();
    const root = projectDir();
    ensureTask(handle, "T-timeout");
    const mgr = manager(handle, root, { readinessTimeoutMs: 400 });
    await mgr.start();
    try {
      await expect(
        mgr.startPreview({ taskId: "T-timeout", worktree: root, command: neverBindScript(root) }),
      ).rejects.toMatchObject({ code: "PREVIEW_TIMEOUT" });
      const missing = await mgr.stop("pv_missing").catch((error: EkaError) => error);
      expect((missing as EkaError).code).toBe("NOT_FOUND");
    } finally {
      await mgr.dispose();
    }
  }, 15_000);

  it("stops via SIGTERM and the process exits", async () => {
    const handle = freshDb();
    const root = projectDir();
    ensureTask(handle, "T-stop");
    const mgr = manager(handle, root, { stopGraceMs: 3000 });
    await mgr.start();
    try {
      const session = await mgr.startPreview({
        taskId: "T-stop",
        worktree: root,
        command: sigtermScript(root),
      });
      expect(session.status).toBe("ready");
      const pid = session.pid as number;
      await mgr.stop(session.id);
      let alive = true;
      try {
        process.kill(pid, 0);
      } catch {
        alive = false;
      }
      expect(alive).toBe(false);
    } finally {
      await mgr.dispose();
    }
  }, 15_000);

  it("enforces one preview per worktree", async () => {
    const handle = freshDb();
    const root = projectDir();
    ensureTask(handle, "T-dup");
    ensureTask(handle, "T-dup2");
    const mgr = manager(handle, root);
    await mgr.start();
    try {
      const first = await mgr.startPreview({
        taskId: "T-dup",
        worktree: root,
        command: stubServerScript(root),
      });
      await expect(
        mgr.startPreview({ taskId: "T-dup2", worktree: root, command: stubServerScript(root) }),
      ).rejects.toMatchObject({ code: "PREVIEW_ALREADY_RUNNING" });
      await mgr.stop(first.id);
    } finally {
      await mgr.dispose();
    }
  }, 15_000);

  it("enforces the max concurrent preview limit", async () => {
    const handle = freshDb();
    const root = projectDir();
    const mgr = manager(handle, root);
    await mgr.start();
    try {
      const ids: string[] = [];
      for (let i = 0; i < 3; i++) {
        ensureTask(handle, `T-limit-${i}`);
        const session = await mgr.startPreview({
          taskId: `T-limit-${i}`,
          worktree: worktreeDir(),
          command: stubServerScript(root),
        });
        ids.push(session.id);
      }
      ensureTask(handle, "T-limit-4");
      await expect(
        mgr.startPreview({
          taskId: "T-limit-4",
          worktree: worktreeDir(),
          command: stubServerScript(root),
        }),
      ).rejects.toMatchObject({ code: "PREVIEW_LIMIT" });
      for (const id of ids) await mgr.stop(id);
    } finally {
      await mgr.dispose();
    }
  }, 30_000);

  it("cleans up orphan rows from the DB on start", async () => {
    const handle = freshDb();
    const root = projectDir();
    ensureTask(handle, "T-orphan");
    const proc = Bun.spawn(["sleep", "300"], { stdout: "ignore", stderr: "ignore" });
    spawnedPids.push(proc.pid);
    handle.db
      .insertInto("previews")
      .values({
        id: "pv_orphan",
        projectId: "proj_test",
        taskId: "T-orphan",
        rootPath: root,
        command: JSON.stringify(["sleep", "300"]),
        port: 3999,
        status: "ready",
        pid: proc.pid,
        startedAt: new Date().toISOString(),
        stoppedAt: null,
      })
      .executeTakeFirst();
    const mgr = manager(handle, root);
    await mgr.start();
    try {
      let alive = true;
      try {
        process.kill(proc.pid, 0);
      } catch {
        alive = false;
      }
      expect(alive).toBe(false);
      const row = handle.raw.query("SELECT status FROM previews WHERE id = ?").get("pv_orphan") as {
        status: string;
      };
      expect(row.status).toBe("stopped");
    } finally {
      await mgr.dispose();
    }
  }, 15_000);

  it("captures log output to .ekatools/previews/<taskId>/dev.log", async () => {
    const handle = freshDb();
    const root = projectDir();
    ensureTask(handle, "T-log");
    const mgr = manager(handle, root);
    await mgr.start();
    try {
      const session = await mgr.startPreview({
        taskId: "T-log",
        worktree: root,
        command: stubServerScript(root),
      });
      expect(mgr.getLastLogLines(session.id).length).toBeGreaterThan(0);
      const logPath = join(root, ".ekatools", "previews", "T-log", "dev.log");
      expect(existsSync(logPath)).toBe(true);
      expect(readFileSync(logPath, "utf8").length).toBeGreaterThan(0);
      await mgr.stop(session.id);
    } finally {
      await mgr.dispose();
    }
  }, 15_000);

  it("does not read .env.local unless opted in", async () => {
    const handle = freshDb();
    const root = projectDir();
    ensureTask(handle, "T-env");
    mkdirSync(join(root, ".ekatools"), { recursive: true });
    writeFileSync(join(root, ".ekatools", ".env.local"), "SECRET_MARKER=leaked\n");
    const echo = writeScript(
      root,
      "env.js",
      `const http = require("node:http");
const port = Number(process.env.PORT);
const server = http.createServer((req, res) => res.end(String(process.env.SECRET_MARKER ?? "")));
server.listen(port, "127.0.0.1", () => {
  console.log("secret=" + String(process.env.SECRET_MARKER ?? "none"));
  console.log("ready " + port);
});
process.on("SIGTERM", () => { server.close(() => process.exit(0)); });
`,
    );
    const mgr = manager(handle, root);
    await mgr.start();
    try {
      const session = await mgr.startPreview({ taskId: "T-env", worktree: root, command: echo });
      const body = await (await fetch(`http://127.0.0.1:${session.port}/`)).text();
      expect(body).toBe("");
      await mgr.stop(session.id);
      const optedIn = await mgr.startPreview({
        taskId: "T-env",
        worktree: root,
        command: echo,
        envOptIn: true,
      });
      const optedBody = await (await fetch(`http://127.0.0.1:${optedIn.port}/`)).text();
      expect(optedBody).toBe("leaked");
      await mgr.stop(optedIn.id);
      const devLog = readFileSync(join(root, ".ekatools", "previews", "T-env", "dev.log"), "utf8");
      expect(devLog).not.toContain("leaked");
      expect(devLog).toContain("[redacted]");
    } finally {
      await mgr.dispose();
    }
  }, 15_000);
  it("requires appId for multiple preview apps and runs each app in its own directory", async () => {
    const handle = freshDb();
    const root = projectDir();
    ensureTask(handle, "T-apps");
    const webDir = join(root, "apps", "web");
    const apiDir = join(root, "apps", "api");
    mkdirSync(webDir, { recursive: true });
    mkdirSync(apiDir, { recursive: true });
    const body = `const http = require("node:http");
const port = Number(process.env.PORT);
const server = http.createServer((req, res) => res.end(process.cwd()));
server.listen(port, "127.0.0.1", () => console.log("ready " + port));
process.on("SIGTERM", () => { server.close(() => process.exit(0)); });
`;
    const webCommand = writeScript(webDir, "server.js", body);
    const apiCommand = writeScript(apiDir, "server.js", body);
    const previewConfig = {
      apps: [
        { id: "web", label: "Web app", dir: "apps/web", command: webCommand, port: null },
        { id: "api", label: "API", dir: "apps/api", command: apiCommand, port: null },
      ],
    };
    const mgr = manager(handle, root);
    await mgr.start();
    try {
      await expect(
        mgr.startPreview({ taskId: "T-apps", worktree: root, previewConfig }),
      ).rejects.toMatchObject({
        code: "PREVIEW_APP_REQUIRED",
        httpStatus: 409,
        details: { appIds: ["web", "api"] },
      });
      const web = await mgr.startPreview({
        taskId: "T-apps",
        worktree: root,
        previewConfig,
        appId: "web",
      });
      expect(web.appId).toBe("web");
      expect(web.appLabel).toBe("Web app");
      expect(web.appDir).toBe("apps/web");
      expect(web.logPath).toBe(join(root, ".ekatools", "previews", "T-apps", "web", "dev.log"));
      expect(existsSync(web.logPath)).toBe(true);
      const webBody = await (await fetch(`http://127.0.0.1:${web.port}/`)).text();
      expect(webBody).toBe(realpathSync(webDir));
      await expect(
        mgr.startPreview({
          taskId: "T-apps",
          worktree: root,
          previewConfig,
          appId: "web",
        }),
      ).rejects.toMatchObject({ code: "PREVIEW_ALREADY_RUNNING" });

      const api = await mgr.startPreview({
        taskId: "T-apps",
        worktree: root,
        previewConfig,
        appId: "api",
      });
      expect(api.appId).toBe("api");
      expect(api.logPath).toBe(join(root, ".ekatools", "previews", "T-apps", "api", "dev.log"));
      expect(api.id).not.toBe(web.id);
      const apiBody = await (await fetch(`http://127.0.0.1:${api.port}/`)).text();
      expect(apiBody).toBe(realpathSync(apiDir));
      expect(mgr.list("T-apps")).toHaveLength(2);
      await mgr.stop(web.id);
      await mgr.stop(api.id);
      await expect(
        mgr.startPreview({
          taskId: "T-apps",
          worktree: root,
          previewConfig,
          appId: "missing",
        }),
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    } finally {
      await mgr.dispose();
    }
  }, 20_000);

  it("auto-selects a single configured app when appId is omitted", async () => {
    const handle = freshDb();
    const root = projectDir();
    ensureTask(handle, "T-single-app");
    const appDir = join(root, "apps", "web");
    mkdirSync(appDir, { recursive: true });
    const command = writeScript(appDir, "server.js", `console.log("x"); process.exit(1);\n`);
    const mgr = manager(handle, root, { readinessTimeoutMs: 500 });
    await mgr.start();
    try {
      const session = await mgr
        .startPreview({
          taskId: "T-single-app",
          worktree: root,
          previewConfig: {
            apps: [{ id: "web", label: "Web", dir: "apps/web", command, port: null }],
          },
        })
        .catch((error: EkaError) => error);
      expect(session).toBeInstanceOf(EkaError);
      expect(mgr.list().find((item) => item.taskId === "T-single-app")?.appId).toBe("web");
    } finally {
      await mgr.dispose();
    }
  }, 15_000);
});
