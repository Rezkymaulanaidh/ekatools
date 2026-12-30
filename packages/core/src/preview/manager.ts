import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  truncateSync,
} from "node:fs";
import { join } from "node:path";
import { EkaError, type PreviewApp } from "@ekatools/shared";
import type { DbHandle } from "../db/client";
import { createStreamRedactor, type StreamRedactor } from "../deploy/secrets";
import { detectPreviewApps, type PreviewAppsConfig, resolveAppDirectory } from "./apps";
import { type PreviewCommand, resolvePreviewCommand } from "./detect";

export type PreviewStatus = "starting" | "ready" | "stopping" | "stopped" | "crashed";

export interface PreviewSession {
  id: string;
  taskId: string;
  appId: string | null;
  appLabel: string | null;
  appDir: string | null;
  worktree: string;
  command: string[];
  framework: string;
  port: number;
  pid: number | null;
  status: PreviewStatus;
  restarts: number;
  startedAt: string;
  logPath: string;
}

export interface PreviewManagerOptions {
  db: DbHandle;
  /** Root directory that contains `.ekatools/` (log home). */
  projectRoot: string;
  /** Project id recorded in the previews table. */
  projectId: string;
  clock?: () => number;
  readinessIntervalMs?: number;
  readinessTimeoutMs?: number;
  stopGraceMs?: number;
  restartBackoffMs?: number;
  maxRestarts?: number;
  idleTimeoutMs?: number;
  memoryPollMs?: number;
  memoryWarnBytes?: number;
  memoryStopBytes?: number;
  portCheck?: (port: number) => Promise<boolean>;
  onWarn?: (previewId: string, message: string) => void;
}

interface InternalSession {
  session: PreviewSession;
  cwd: string;
  projectId: string;
  proc: Bun.Subprocess<"ignore", "pipe", "pipe"> | null;
  stopping: boolean;
  lastActivity: number;
  exitCode: number | null;
  signal: string | null;
  envOptIn: boolean;
  secrets: string[];
  logRedactor: StreamRedactor;
  pumpPromises: Promise<void>[];
  restartTimer: ReturnType<typeof setTimeout> | null;
}

const PREVIEW_ENV_NON_SECRET_KEYS = new Set([
  "PATH",
  "HOME",
  "PORT",
  "NODE_ENV",
  "EKA_PREVIEW",
  "EKA_TASK_ID",
]);

function collectPreviewEnvSecrets(env: Record<string, string>): string[] {
  const values = new Set<string>();
  for (const [key, value] of Object.entries(env)) {
    if (PREVIEW_ENV_NON_SECRET_KEYS.has(key.toUpperCase())) continue;
    if (value.length > 0) values.add(value);
  }
  return [...values];
}

const MAX_CONCURRENT_PREVIEWS = 3;
const MAX_LOG_BYTES = 5 * 1024 * 1024;
const LOG_TAIL_BYTES = 1024 * 1024;
const DEFAULT_READINESS_INTERVAL_MS = 500;
const DEFAULT_READINESS_TIMEOUT_MS = 60_000;
const DEFAULT_STOP_GRACE_MS = 5_000;
const DEFAULT_RESTART_BACKOFF_MS = 1_000;
const DEFAULT_MAX_RESTARTS = 3;
const DEFAULT_IDLE_TIMEOUT_MS = 60 * 60 * 1000;
const DEFAULT_MEMORY_POLL_MS = 30_000;
const DEFAULT_MEMORY_WARN_BYTES = 1.5 * 1024 * 1024 * 1024;
const DEFAULT_MEMORY_STOP_BYTES = 3 * 1024 * 1024 * 1024;
const PORT_SCAN_CEILING = 65535;
const IDLE_CHECK_MS = 30_000;

function nowIso(ms: number): string {
  return new Date(ms).toISOString();
}

function sanitizeAppId(appId: string): string {
  const safe = appId.replace(/[^a-zA-Z0-9_-]/g, "-").replace(/^-+|-+$/g, "");
  return safe.length > 0 ? safe : "app";
}

function previewId(
  taskId: string,
  clock: () => number,
  appId: string | null,
  sessions: Map<string, InternalSession>,
): string {
  const appSegment = appId === null ? "" : `${sanitizeAppId(appId)}_`;
  const base = `pv_${taskId}_${appSegment}${clock().toString(36)}`;
  let candidate = base;
  let suffix = 2;
  while (sessions.has(candidate)) {
    candidate = `${base}_${suffix}`;
    suffix += 1;
  }
  return candidate;
}

async function defaultPortCheck(port: number): Promise<boolean> {
  const listener = Bun.listen({
    hostname: "127.0.0.1",
    port,
    socket: {
      data() {},
      close() {},
      error() {},
    },
  });
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 0));
  listener.stop(true);
  return true;
}

async function httpReady(port: number): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/`, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(2000),
    });
    return response.status >= 200 && response.status <= 399;
  } catch {
    return false;
  }
}

function rssOfPid(pid: number): number | null {
  try {
    const status = readFileSync(`/proc/${pid}/status`, "utf8");
    const match = /VmRSS:\s+(\d+)\s+kB/.exec(status);
    if (match === null) return null;
    const kb = Number.parseInt(match[1] ?? "0", 10);
    return Number.isFinite(kb) ? kb * 1024 : null;
  } catch {
    return null;
  }
}

export class PreviewManager {
  private readonly db: DbHandle;
  private readonly projectRoot: string;
  private readonly projectId: string;
  private readonly clock: () => number;
  private readonly readinessIntervalMs: number;
  private readonly readinessTimeoutMs: number;
  private readonly stopGraceMs: number;
  private readonly restartBackoffMs: number;
  private readonly maxRestarts: number;
  private readonly idleTimeoutMs: number;
  private readonly memoryPollMs: number;
  private readonly memoryWarnBytes: number;
  private readonly memoryStopBytes: number;
  private readonly portCheck: (port: number) => Promise<boolean>;
  private readonly onWarn: (previewId: string, message: string) => void;
  private readonly sessions = new Map<string, InternalSession>();
  private idleTimer: ReturnType<typeof setInterval> | null = null;
  private memoryTimer: ReturnType<typeof setInterval> | null = null;
  private started = false;

  constructor(options: PreviewManagerOptions) {
    this.db = options.db;
    this.projectRoot = options.projectRoot;
    this.projectId = options.projectId;
    this.clock = options.clock ?? Date.now;
    this.readinessIntervalMs = options.readinessIntervalMs ?? DEFAULT_READINESS_INTERVAL_MS;
    this.readinessTimeoutMs = options.readinessTimeoutMs ?? DEFAULT_READINESS_TIMEOUT_MS;
    this.stopGraceMs = options.stopGraceMs ?? DEFAULT_STOP_GRACE_MS;
    this.restartBackoffMs = options.restartBackoffMs ?? DEFAULT_RESTART_BACKOFF_MS;
    this.maxRestarts = options.maxRestarts ?? DEFAULT_MAX_RESTARTS;
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    this.memoryPollMs = options.memoryPollMs ?? DEFAULT_MEMORY_POLL_MS;
    this.memoryWarnBytes = options.memoryWarnBytes ?? DEFAULT_MEMORY_WARN_BYTES;
    this.memoryStopBytes = options.memoryStopBytes ?? DEFAULT_MEMORY_STOP_BYTES;
    this.portCheck = options.portCheck ?? defaultPortCheck;
    this.onWarn = options.onWarn ?? (() => {});
  }

  /** Clean up orphans, start supervision loops. */
  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    await this.cleanupOrphans();
    this.idleTimer = setInterval(() => this.enforceIdleTimeout(), IDLE_CHECK_MS);
    this.idleTimer.unref();
    this.memoryTimer = setInterval(() => this.checkMemory(), this.memoryPollMs);
    this.memoryTimer.unref();
  }

  async startPreview(input: {
    taskId: string;
    worktree: string;
    projectRoot?: string;
    projectId?: string;
    appId?: string;
    previewConfig?: PreviewAppsConfig;
    command?: string[];
    installFirst?: boolean;
    envOptIn?: boolean;
    storedCommand?: PreviewCommand | null;
  }): Promise<PreviewSession> {
    if (this.sessions.size >= MAX_CONCURRENT_PREVIEWS) {
      throw new EkaError(
        "PREVIEW_LIMIT",
        `At most ${MAX_CONCURRENT_PREVIEWS} previews can run at once`,
        { details: { running: this.sessions.size } },
      );
    }

    const apps = detectPreviewApps(input.worktree, input.previewConfig);
    let selected: PreviewApp | undefined;
    if (input.appId !== undefined) {
      selected = apps.find((app) => app.id === input.appId);
      if (selected === undefined) {
        throw new EkaError("VALIDATION_ERROR", `Unknown preview app: ${input.appId}`, {
          details: { appId: input.appId, appIds: apps.map((app) => app.id) },
        });
      }
    } else if (apps.length === 1) {
      selected = apps[0];
    } else if (apps.length > 1) {
      throw new EkaError(
        "PREVIEW_APP_REQUIRED",
        "Multiple preview apps were detected; choose one with appId",
        {
          httpStatus: 409,
          details: { appIds: apps.map((app) => app.id) },
          remediation: "Select an app in the preview screen or pass appId when starting a preview.",
        },
      );
    }

    const selectedDirectory =
      selected === undefined ? null : resolveAppDirectory(input.worktree, selected.dir);
    const cwd = selectedDirectory?.abs ?? input.worktree;
    const appId = selected?.id ?? null;
    const appLabel = selected?.label ?? null;
    const appDir = selected?.dir ?? null;
    for (const internal of this.sessions.values()) {
      const sameTaskApp =
        internal.session.taskId === input.taskId && internal.session.appId === appId;
      const legacyWorktreeConflict =
        internal.session.appId === null &&
        appId === null &&
        internal.session.worktree === input.worktree;
      if (sameTaskApp || legacyWorktreeConflict) {
        throw new EkaError(
          "PREVIEW_ALREADY_RUNNING",
          `A preview is already running for ${appId === null ? `worktree ${input.worktree}` : `app ${appId} of task ${input.taskId}`}`,
          { details: { previewId: internal.session.id, ...(appId !== null ? { appId } : {}) } },
        );
      }
    }

    const stored = input.storedCommand ?? null;
    let resolved: PreviewCommand;
    if (selected !== undefined) {
      resolved =
        input.command !== undefined
          ? { command: input.command, framework: "custom", defaultPort: selected.defaultPort }
          : {
              command: selected.command,
              framework: selected.framework,
              defaultPort: selected.defaultPort,
            };
    } else {
      resolved =
        input.command !== undefined
          ? { command: input.command, framework: "custom", defaultPort: 3000 }
          : resolvePreviewCommand(input.worktree, stored);
    }
    const command = resolved.command;
    const id = previewId(input.taskId, this.clock, appId, this.sessions);
    const logRoot = input.projectRoot ?? this.projectRoot;
    const logBase = join(logRoot, ".ekatools", "previews", input.taskId);
    const logDir = appId === null ? logBase : join(logBase, sanitizeAppId(appId));
    mkdirSync(logDir, { recursive: true });
    const logPath = join(logDir, "dev.log");
    if (existsSync(logPath)) truncateSync(logPath);

    if (input.installFirst === true) {
      appendFileSync(
        logPath,
        `[preview] installing dependencies with ${resolved.command[0] ?? "npm"}\n`,
      );
      await this.installDependencies(cwd, resolved);
      appendFileSync(logPath, "[preview] dependency install finished\n");
    }

    const port = await this.allocatePort(resolved.defaultPort);
    const session: PreviewSession = {
      id,
      taskId: input.taskId,
      appId,
      appLabel,
      appDir,
      worktree: input.worktree,
      command,
      framework: resolved.framework,
      port,
      pid: null,
      status: "starting",
      restarts: 0,
      startedAt: nowIso(this.clock()),
      logPath,
    };
    const internal: InternalSession = {
      session,
      cwd,
      projectId: input.projectId ?? this.projectId,
      proc: null,
      stopping: false,
      lastActivity: this.clock(),
      exitCode: null,
      signal: null,
      envOptIn: input.envOptIn === true,
      secrets: [],
      logRedactor: createStreamRedactor([]),
      pumpPromises: [],
      restartTimer: null,
    };
    this.sessions.set(id, internal);
    this.persistSession(internal);

    await this.spawnChild(internal, command, internal.envOptIn);
    try {
      await this.awaitReadiness(internal);
    } catch (error) {
      if (error instanceof EkaError && error.code === "PREVIEW_TIMEOUT") {
        // A preview that never became ready must not linger as an orphan
        // process or occupy the worktree slot. Crashed sessions stay visible
        // with their exit code and log for diagnosis.
        if (internal.restartTimer !== null) clearTimeout(internal.restartTimer);
        internal.stopping = true;
        if (internal.proc !== null) {
          this.killGroup(internal.proc.pid, "SIGTERM");
          const exited = await Promise.race([
            internal.proc.exited,
            new Promise((resolvePromise) => setTimeout(resolvePromise, this.stopGraceMs)),
          ]);
          if (exited === undefined && internal.proc !== null) {
            this.killGroup(internal.proc.pid, "SIGKILL");
          }
        }
        await Promise.all(internal.pumpPromises);
        this.flushLog(internal);
        internal.session.status = "crashed";
        internal.session.pid = null;
        internal.proc = null;
        this.persistSession(internal);
        this.sessions.delete(id);
      }
      throw error;
    }
    return { ...internal.session };
  }

  async stop(previewId: string): Promise<void> {
    const internal = this.sessions.get(previewId);
    if (internal === undefined) {
      throw new EkaError("NOT_FOUND", `Preview ${previewId} not running in this process`, {
        details: { previewId },
      });
    }
    if (internal.session.status === "stopping" || internal.session.status === "stopped") return;
    internal.session.status = "stopping";
    internal.stopping = true;
    this.persistSession(internal);
    if (internal.proc !== null) {
      this.killGroup(internal.proc.pid, "SIGTERM");
      const exited = await Promise.race([
        internal.proc.exited,
        new Promise((resolvePromise) => setTimeout(resolvePromise, this.stopGraceMs)),
      ]);
      if (exited === undefined && internal.proc !== null) {
        this.killGroup(internal.proc.pid, "SIGKILL");
        await internal.proc.exited;
      }
    }
    if (internal.restartTimer !== null) {
      clearTimeout(internal.restartTimer);
      internal.restartTimer = null;
    }
    await Promise.all(internal.pumpPromises);
    this.flushLog(internal);
    internal.session.status = "stopped";
    internal.session.pid = null;
    internal.proc = null;
    this.persistSession(internal);
    this.sessions.delete(previewId);
  }

  getStatus(previewId: string): PreviewSession | null {
    const internal = this.sessions.get(previewId);
    return internal === undefined ? null : { ...internal.session };
  }

  list(taskId?: string): PreviewSession[] {
    return [...this.sessions.values()]
      .filter((internal) => taskId === undefined || internal.session.taskId === taskId)
      .map((internal) => ({ ...internal.session }));
  }

  getLastLogLines(previewId: string, count = 100): string[] {
    const internal = this.sessions.get(previewId);
    if (internal === undefined) return [];
    return this.readLogTail(internal.session.logPath, count);
  }

  /** Look up a live session by id (server adapter surface). */
  get(previewId: string): PreviewSession | null {
    return this.getStatus(previewId);
  }

  /** Last log lines as plain text (server adapter surface). */
  log(previewId: string, lines?: string): string {
    const count = lines === undefined ? 100 : Number.parseInt(lines, 10);
    return this.getLastLogLines(previewId, Number.isFinite(count) ? count : 100).join("\n");
  }

  /** Called by the proxy on every forwarded HTTP hit. */
  touch(previewId: string): void {
    const internal = this.sessions.get(previewId);
    if (internal !== undefined) internal.lastActivity = this.clock();
  }

  async dispose(): Promise<void> {
    if (this.idleTimer !== null) clearInterval(this.idleTimer);
    if (this.memoryTimer !== null) clearInterval(this.memoryTimer);
    const ids = [...this.sessions.keys()];
    for (const id of ids) {
      try {
        await this.stop(id);
      } catch {
        // Best effort: process is going away anyway.
      }
    }
  }

  /** Kill previews recorded in the DB as running whose process is still alive. */
  async cleanupOrphans(): Promise<void> {
    const rows = await this.db.db
      .selectFrom("previews")
      .selectAll()
      .where("status", "in", ["starting", "ready"])
      .execute();
    for (const row of rows) {
      const pid = row.pid;
      if (pid === null) continue;
      this.killGroup(pid, "SIGTERM");
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 2000));
      this.killGroup(pid, "SIGKILL");
      await this.db.db
        .updateTable("previews")
        .set({ status: "stopped", stoppedAt: nowIso(this.clock()) })
        .where("id", "=", row.id)
        .execute()
        .catch(() => {
          // A row that vanished or a locked DB must not abort cleanup.
        });
    }
  }

  private async installDependencies(worktree: string, resolved: PreviewCommand): Promise<void> {
    const pm = resolved.command[0] ?? "npm";
    const install = pm === "bun" ? ["bun", "install"] : [pm, "install"];
    const proc = Bun.spawn(install, {
      cwd: worktree,
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
      env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "/tmp" },
    });
    const exitCode = await proc.exited;
    if (exitCode !== 0) {
      const stderr = await new Response(proc.stderr).text();
      throw new EkaError("PREVIEW_INSTALL_FAILED", `Dependency install failed (${exitCode})`, {
        details: { worktree, tail: stderr.slice(-2000) },
      });
    }
  }

  private async allocatePort(defaultPort: number): Promise<number> {
    for (let port = defaultPort; port <= PORT_SCAN_CEILING; port++) {
      try {
        const free = await this.portCheck(port);
        if (free) return port;
      } catch {
        // Port busy: keep scanning.
      }
    }
    throw new EkaError("PREVIEW_NO_PORT", `No free port at or above ${defaultPort}`, {
      details: { defaultPort },
    });
  }

  private spawnChild(internal: InternalSession, command: string[], envOptIn: boolean): void {
    const env: Record<string, string> = {
      PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
      HOME: process.env.HOME ?? "/tmp",
      PORT: String(internal.session.port),
      EKA_PREVIEW: "1",
      EKA_TASK_ID: internal.session.taskId,
    };
    if (envOptIn) {
      const envPath = join(internal.cwd, ".ekatools", ".env.local");
      if (existsSync(envPath)) {
        const parsed = this.parseEnvFile(envPath);
        internal.secrets = collectPreviewEnvSecrets(parsed);
        internal.logRedactor = createStreamRedactor(internal.secrets);
        for (const [key, value] of Object.entries(parsed)) {
          if (key === "PATH" || key === "HOME") continue;
          env[key] = value;
        }
      }
    }
    const proc = Bun.spawn(command, {
      cwd: internal.cwd,
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
      detached: true,
      env,
    });
    internal.proc = proc;
    internal.session.pid = proc.pid;
    internal.session.status = "starting";
    this.appendLog(internal, `[preview] spawned pid=${proc.pid} command=${command.join(" ")}\n`);
    internal.pumpPromises = [
      this.pumpStream(proc.stdout, internal),
      this.pumpStream(proc.stderr, internal),
    ];
    void this.superviseExit(internal);
  }

  private async superviseExit(internal: InternalSession): Promise<void> {
    const proc = internal.proc;
    if (proc === null) return;
    const exitCode = await proc.exited;
    await Promise.all(internal.pumpPromises);
    this.flushLog(internal);
    if (internal.stopping) return;
    internal.exitCode = exitCode ?? -1;
    internal.signal = null;
    if (internal.session.restarts < this.maxRestarts) {
      internal.session.restarts += 1;
      this.appendLog(
        internal,
        `[preview] exited code=${internal.exitCode}; restart ${internal.session.restarts}/${this.maxRestarts}\n`,
      );
      internal.restartTimer = setTimeout(() => {
        internal.restartTimer = null;
        if (internal.stopping) return;
        const proc2 = internal.proc;
        const command = internal.session.command;
        if (proc2 === null) return;
        this.spawnChild(internal, command, internal.envOptIn);
      }, this.restartBackoffMs);
      internal.restartTimer.unref();
      return;
    }
    internal.session.status = "crashed";
    this.appendLog(internal, `[preview] crashed code=${internal.exitCode}\n`);
    this.persistSession(internal);
    this.onWarn(internal.session.id, `Preview crashed with exit code ${internal.exitCode}`);
  }

  private async awaitReadiness(internal: InternalSession): Promise<void> {
    const deadline = this.clock() + this.readinessTimeoutMs;
    while (this.clock() < deadline) {
      if (internal.session.status === "crashed") {
        throw new EkaError(
          "PREVIEW_CRASHED",
          `Preview ${internal.session.id} crashed before becoming ready (exit code ${internal.exitCode ?? "unknown"})`,
          {
            details: {
              previewId: internal.session.id,
              port: internal.session.port,
              exitCode: internal.exitCode,
              log: this.readLogTail(internal.session.logPath, 100),
            },
          },
        );
      }
      if (await httpReady(internal.session.port)) {
        internal.session.status = "ready";
        this.persistSession(internal);
        return;
      }
      if (this.logHasPortLine(internal)) {
        internal.session.status = "ready";
        this.persistSession(internal);
        return;
      }
      await new Promise((resolvePromise) => setTimeout(resolvePromise, this.readinessIntervalMs));
    }
    throw new EkaError(
      "PREVIEW_TIMEOUT",
      `Preview did not become ready within ${this.readinessTimeoutMs}ms`,
      {
        details: {
          previewId: internal.session.id,
          port: internal.session.port,
          log: this.readLogTail(internal.session.logPath, 100),
        },
      },
    );
  }

  private logHasPortLine(internal: InternalSession): boolean {
    const lines = this.readLogTail(internal.session.logPath, 200);
    const pattern = new RegExp(`(?:localhost|127\\.0\\.0\\.1):${internal.session.port}\\b`);
    return lines.some((line) => pattern.test(line));
  }

  private enforceIdleTimeout(): void {
    const now = this.clock();
    for (const internal of this.sessions.values()) {
      if (now - internal.lastActivity > this.idleTimeoutMs) {
        void this.stop(internal.session.id).catch(() => {});
      }
    }
  }

  private checkMemory(): void {
    for (const internal of this.sessions.values()) {
      const pid = internal.session.pid;
      if (pid === null) continue;
      const rss = rssOfPid(pid);
      if (rss === null) continue;
      if (rss > this.memoryStopBytes) {
        this.onWarn(internal.session.id, `Preview stopped: RSS ${rss} bytes exceeds limit`);
        void this.stop(internal.session.id).catch(() => {});
      } else if (rss > this.memoryWarnBytes) {
        this.onWarn(internal.session.id, `Preview RSS ${rss} bytes above warn threshold`);
      }
    }
  }

  private killGroup(pid: number, signal: NodeJS.Signals): void {
    try {
      process.kill(-pid, signal);
      return;
    } catch {
      // Not a process group leader; fall back to signalling the pid directly.
    }
    try {
      process.kill(pid, signal);
    } catch {
      // Process may have already exited.
    }
  }

  private async pumpStream(
    stream: ReadableStream<Uint8Array>,
    internal: InternalSession,
  ): Promise<void> {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = decoder.decode(value, { stream: true });
        this.appendLog(internal, text);
      }
    } catch {
      // Stream ended with the process.
    } finally {
      reader.releaseLock();
    }
  }

  private appendLog(internal: InternalSession, text: string): void {
    this.writeLog(internal, internal.logRedactor.push(text));
  }

  private flushLog(internal: InternalSession): void {
    this.writeLog(internal, internal.logRedactor.flush());
  }

  private writeLog(internal: InternalSession, text: string): void {
    if (text.length === 0) return;
    try {
      if (existsSync(internal.session.logPath)) {
        const size = statSync(internal.session.logPath).size;
        if (size + text.length > MAX_LOG_BYTES) {
          const tail = this.readLogTailBytes(internal.session.logPath, LOG_TAIL_BYTES);
          truncateSync(internal.session.logPath);
          appendFileSync(internal.session.logPath, tail);
        }
      }
      appendFileSync(internal.session.logPath, text);
    } catch {
      // Logging must never crash the manager.
    }
  }

  private readLogTailBytes(path: string, maxBytes: number): string {
    try {
      const buffer = readFileSync(path);
      if (buffer.length <= maxBytes) return buffer.toString("utf8");
      return buffer.subarray(buffer.length - maxBytes).toString("utf8");
    } catch {
      return "";
    }
  }

  private readLogTail(path: string, lineCount: number): string[] {
    try {
      if (!existsSync(path)) return [];
      const text = readFileSync(path, "utf8");
      const lines = text.split("\n");
      return lines.slice(-lineCount);
    } catch {
      return [];
    }
  }

  private parseEnvFile(path: string): Record<string, string> {
    const result: Record<string, string> = {};
    try {
      const text = readFileSync(path, "utf8");
      for (const rawLine of text.split("\n")) {
        const line = rawLine.trim();
        if (line.length === 0 || line.startsWith("#")) continue;
        const eq = line.indexOf("=");
        if (eq === -1) continue;
        const key = line.slice(0, eq).trim();
        let value = line.slice(eq + 1).trim();
        if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
          value = value.slice(1, -1);
        }
        if (key.length > 0) result[key] = value;
      }
    } catch {
      // Unreadable env file: ignore, never log values.
    }
    return result;
  }

  private persistSession(internal: InternalSession): void {
    const s = internal.session;
    const dbStatus = s.status === "stopping" ? "starting" : s.status;
    const stoppedAt =
      s.status === "stopped" || s.status === "crashed" ? nowIso(this.clock()) : null;
    void this.db.db
      .insertInto("previews")
      .values({
        id: s.id,
        projectId: internal.projectId,
        taskId: s.taskId,
        rootPath: s.worktree,
        command: JSON.stringify(s.command),
        port: s.port,
        status: dbStatus,
        pid: s.pid,
        startedAt: s.startedAt,
        stoppedAt,
      })
      .onConflict((oc) =>
        oc.column("id").doUpdateSet({
          status: dbStatus,
          pid: s.pid,
          stoppedAt,
        }),
      )
      .executeTakeFirst()
      .catch(() => {
        // Persistence must never crash the supervisor; the in-memory session
        // remains authoritative for the running preview.
      });
  }
}
