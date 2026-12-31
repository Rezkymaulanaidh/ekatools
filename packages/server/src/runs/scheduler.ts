import {
  acquireTaskLock,
  appendRunEvent,
  assertSandboxReady,
  assertWipCapacity,
  cleanupManagedContainers,
  createDockerCli,
  createRun,
  type DockerCli,
  getProjectById,
  getRunById,
  getTaskById,
  hasQueuedRunForTask,
  isContinuousPaused,
  listProjects,
  listQueuedRuns,
  listRunEvents,
  listRuns,
  listRunsByTask,
  listTasks,
  type ProjectRow,
  promoteReadyTasks,
  readProjectConfig,
  reconcileInterruptedRuns,
  recordAuditEvent,
  setContinuousPaused,
  tryAutoApproveTaskChanges,
  updateRunStatus,
  updateTask,
  writeProjectConfig,
} from "@ekatools/core";
import {
  type ContinuousStatusDto,
  EkaError,
  type ProjectConfig,
  type TaskDto,
} from "@ekatools/shared";
import type { RouteContext } from "../routes/context";
import type { RunRegistry, RunStarter } from "./store";

export interface ContinuousSchedulerOptions {
  ctx: RouteContext;
  registry: RunRegistry;
  maxConcurrentRuns?: number;
  intervalMs?: number;
  dockerCli?: DockerCli;
  onTickError?: (error: unknown) => void;
}

interface ProjectState {
  project: ProjectRow;
  config: ProjectConfig | null;
}

const DEFAULT_MAX_CONCURRENT_RUNS = 2;
const DEFAULT_INTERVAL_MS = 1000;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseEnvMaxConcurrentRuns(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number.parseInt(trimmed, 10);
  if (!Number.isInteger(value) || value < 1 || value > 16) return null;
  return value;
}

function resolveMaxConcurrentRuns(
  explicit: number | undefined,
  env: Record<string, string | undefined>,
): number {
  if (explicit !== undefined && Number.isInteger(explicit) && explicit > 0) return explicit;
  return (
    parseEnvMaxConcurrentRuns(env.EKA_MAX_CONCURRENT_RUNS) ??
    parseEnvMaxConcurrentRuns(process.env.EKA_MAX_CONCURRENT_RUNS) ??
    DEFAULT_MAX_CONCURRENT_RUNS
  );
}

const defaultStarter: RunStarter = async () => ({ status: "succeeded", exitCode: 0 });

export class ContinuousScheduler {
  readonly ready: Promise<void>;
  private readonly ctx: RouteContext;
  private readonly registry: RunRegistry;
  private readonly maxConcurrentRuns: number;
  private readonly intervalMs: number;
  private readonly dockerCli: DockerCli | undefined;
  private readonly onTickError: ((error: unknown) => void) | undefined;
  private readonly autoApproveAttempted = new Set<string>();
  private readonly unsubscribeFinished: () => void;
  private resolveReady!: () => void;
  private startPromise: Promise<void> | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private tickChain: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(options: ContinuousSchedulerOptions) {
    this.ctx = options.ctx;
    this.registry = options.registry;
    this.maxConcurrentRuns = resolveMaxConcurrentRuns(options.maxConcurrentRuns, options.ctx.env);
    this.intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
    this.dockerCli = options.dockerCli;
    this.onTickError = options.onTickError;
    this.ready = new Promise<void>((resolve) => {
      this.resolveReady = resolve;
    });
    this.unsubscribeFinished = this.registry.onRunFinished(() => {
      this.trigger();
    });
  }

  start(): Promise<void> {
    if (!this.startPromise) {
      this.startPromise = this.runStart()
        .catch((error) => {
          this.reportTickError(error);
        })
        .finally(() => {
          this.resolveReady();
        });
    }
    return this.startPromise;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    this.unsubscribeFinished();
    if (!this.startPromise) this.resolveReady();
    await this.tickChain.catch(() => undefined);
  }

  trigger(): void {
    if (this.closed) return;
    void this.tick();
  }

  tick(): Promise<void> {
    const next = this.tickChain.then(() => this.runTick());
    this.tickChain = next.catch((error) => {
      this.reportTickError(error);
    });
    return this.tickChain;
  }

  async status(projectId: string): Promise<ContinuousStatusDto> {
    await this.ready;
    const project = await this.requireProject(projectId);
    const config = readProjectConfig(project.rootPath);
    const paused = await isContinuousPaused(this.ctx.db, project.id);
    const enabled = config.continuous.enabled;
    const state: ContinuousStatusDto["state"] = !enabled
      ? "stopped"
      : paused
        ? "paused"
        : "running";
    const tasks = await listTasks(this.ctx.db, project.id);
    const taskIds = new Set(tasks.map((task) => task.id));
    const runningRuns = await listRuns(this.ctx.db, { status: "running" });
    const queuedRuns = await listRuns(this.ctx.db, { status: "queued" });
    return {
      projectId: project.id,
      state,
      enabled,
      paused,
      autoApprove: config.continuous.autoApprove,
      maxConcurrentRuns: this.maxConcurrentRuns,
      activeRunIds: runningRuns.filter((run) => taskIds.has(run.taskId)).map((run) => run.id),
      queuedRunIds: queuedRuns.filter((run) => taskIds.has(run.taskId)).map((run) => run.id),
      readyTaskIds: tasks.filter((task) => task.status === "ready").map((task) => task.id),
    };
  }

  async startProject(projectId: string): Promise<ContinuousStatusDto> {
    const project = await this.requireProject(projectId);
    const config = readProjectConfig(project.rootPath);
    if (config.sandbox.mode === "docker") {
      try {
        await assertSandboxReady(config.sandbox, this.dockerCli);
      } catch (error) {
        await this.recordAudit(project.id, "continuous.sandbox_preflight_failed", {
          projectId: project.id,
          code: error instanceof EkaError ? error.code : "UNKNOWN_ERROR",
          message: errorMessage(error),
        });
        throw error;
      }
    }
    const now = new Date().toISOString();
    writeProjectConfig(project.rootPath, {
      ...config,
      continuous: { ...config.continuous, enabled: true },
    });
    await setContinuousPaused(this.ctx.db, project.id, false, now);
    await this.recordAudit(project.id, "continuous.started", {
      projectId: project.id,
      state: "running",
    });
    this.trigger();
    return this.status(projectId);
  }

  async pauseProject(projectId: string): Promise<ContinuousStatusDto> {
    const project = await this.requireProject(projectId);
    const now = new Date().toISOString();
    await setContinuousPaused(this.ctx.db, project.id, true, now);
    await this.recordAudit(project.id, "continuous.paused", {
      projectId: project.id,
      state: "paused",
    });
    this.trigger();
    return this.status(projectId);
  }

  async resumeProject(projectId: string): Promise<ContinuousStatusDto> {
    const project = await this.requireProject(projectId);
    const config = readProjectConfig(project.rootPath);
    const now = new Date().toISOString();
    writeProjectConfig(project.rootPath, {
      ...config,
      continuous: { ...config.continuous, enabled: true },
    });
    await setContinuousPaused(this.ctx.db, project.id, false, now);
    await this.recordAudit(project.id, "continuous.resumed", {
      projectId: project.id,
      state: "running",
    });
    this.trigger();
    return this.status(projectId);
  }

  async stopProject(projectId: string): Promise<ContinuousStatusDto> {
    const project = await this.requireProject(projectId);
    const config = readProjectConfig(project.rootPath);
    const now = new Date().toISOString();
    writeProjectConfig(project.rootPath, {
      ...config,
      continuous: { ...config.continuous, enabled: false },
    });
    await setContinuousPaused(this.ctx.db, project.id, false, now);
    const tasks = await listTasks(this.ctx.db, project.id);
    const taskIds = new Set(tasks.map((task) => task.id));
    const queued = await listQueuedRuns(this.ctx.db);
    const cancelledRunIds: string[] = [];
    for (const run of queued) {
      if (run.queueSource !== "continuous" || !taskIds.has(run.taskId)) continue;
      const priorEvents = await listRunEvents(this.ctx.db, run.runId);
      const seq = (priorEvents[priorEvents.length - 1]?.seq ?? 0) + 1;
      await appendRunEvent(
        this.ctx.db,
        run.runId,
        {
          type: "run.cancelled",
          runId: run.runId,
          seq,
          at: now,
          reason: "continuous_stop",
        },
        now,
      );
      await updateRunStatus(this.ctx.db, run.runId, {
        status: "cancelled",
        cancelReason: "continuous_stop",
        finishedAt: now,
        startedAt: null,
      });
      cancelledRunIds.push(run.runId);
      await this.recordAudit(
        project.id,
        "continuous.queue_cancelled",
        {
          projectId: project.id,
          taskId: run.taskId,
          runId: run.runId,
          reason: "continuous_stop",
        },
        run.taskId,
      );
    }
    await this.recordAudit(project.id, "continuous.stopped", {
      projectId: project.id,
      state: "stopped",
      cancelledRunIds,
    });
    this.trigger();
    return this.status(projectId);
  }

  private async runStart(): Promise<void> {
    await this.boot();
    if (this.closed) return;
    this.timer = setInterval(() => this.trigger(), this.intervalMs);
    if (typeof this.timer === "object" && this.timer !== null && "unref" in this.timer) {
      (this.timer as { unref?: () => void }).unref?.();
    }
    await this.tick();
  }

  private async boot(): Promise<void> {
    const db = this.ctx.db;
    const now = new Date().toISOString();
    const reconciled = await reconcileInterruptedRuns(db, now);
    for (const runId of reconciled.runIds) {
      try {
        const run = await getRunById(db, runId);
        const task = run ? await getTaskById(db, run.taskId) : undefined;
        if (!task) continue;
        await this.recordAudit(
          task.projectId,
          "continuous.boot_reconciled",
          {
            projectId: task.projectId,
            taskId: task.id,
            runId,
            status: "interrupted",
            reason: "server_restart",
          },
          task.id,
        );
      } catch {
        // Best-effort audit; reconciliation itself already committed.
      }
    }

    let dockerCli = this.dockerCli;
    const projects = await listProjects(db);
    for (const project of projects) {
      let config: ProjectConfig;
      try {
        config = readProjectConfig(project.rootPath);
      } catch {
        continue;
      }
      if (config.sandbox.mode !== "docker") continue;
      if (!dockerCli) dockerCli = createDockerCli();
      try {
        await cleanupManagedContainers(dockerCli, project.rootPath);
      } catch (error) {
        await this.recordAudit(project.id, "continuous.sandbox_cleanup_failed", {
          projectId: project.id,
          message: errorMessage(error),
        });
      }
    }
  }

  private async runTick(): Promise<void> {
    if (this.closed) return;
    const db = this.ctx.db;
    const projects = await listProjects(db);
    const states = new Map<string, ProjectState>();
    for (const project of projects) {
      let config: ProjectConfig | null = null;
      try {
        config = readProjectConfig(project.rootPath);
      } catch {
        config = null;
      }
      states.set(project.id, { project, config });
    }

    for (const state of states.values()) {
      if (!state.config?.continuous.enabled) continue;
      await promoteReadyTasks(db, state.project.id);
    }

    for (const state of states.values()) {
      if (!state.config?.continuous.enabled || !state.config.continuous.autoApprove) continue;
      await this.autoApproveProject(state.project);
    }

    const now = new Date().toISOString();
    for (const state of states.values()) {
      if (!state.config?.continuous.enabled) continue;
      if (await isContinuousPaused(db, state.project.id)) continue;
      await this.enqueueContinuous(state.project, state.config, now);
    }

    await this.dispatchQueued(states);
  }

  private async autoApproveProject(project: ProjectRow): Promise<void> {
    const db = this.ctx.db;
    const tasks = await listTasks(db, project.id);
    for (const task of tasks) {
      if (task.status !== "review") continue;
      const runs = await listRunsByTask(db, task.id);
      const latest = runs[runs.length - 1];
      if (!latest || latest.status !== "succeeded") continue;
      if (this.autoApproveAttempted.has(latest.id)) continue;
      this.autoApproveAttempted.add(latest.id);
      await tryAutoApproveTaskChanges({ db, project, taskId: task.id }).catch(() => undefined);
    }
  }

  private async enqueueContinuous(
    project: ProjectRow,
    config: ProjectConfig,
    now: string,
  ): Promise<void> {
    const db = this.ctx.db;
    const tasks = await listTasks(db, project.id);
    const model = config.model.executor?.trim() ?? "";
    for (const task of tasks) {
      if (task.status !== "ready") continue;
      const prior = await listRunsByTask(db, task.id);
      const eligible =
        prior.length === 0 ||
        prior.every(
          (run) =>
            run.status === "cancelled" &&
            run.queueSource === "continuous" &&
            run.cancelReason === "continuous_stop",
        );
      if (!eligible) continue;
      if (await hasQueuedRunForTask(db, task.id)) continue;
      const run = await createRun(db, {
        taskId: task.id,
        agent: config.agent.default,
        ...(model.length > 0 ? { model } : {}),
        budgetTokens: config.budget.tokensPerRun,
        queueSource: "continuous",
        now,
      });
      await this.recordAudit(
        project.id,
        "continuous.auto_enqueued",
        {
          projectId: project.id,
          taskId: task.id,
          runId: run.id,
          queueSource: "continuous",
        },
        task.id,
      );
    }
  }

  private async dispatchQueued(states: Map<string, ProjectState>): Promise<void> {
    const db = this.ctx.db;
    const queued = await listQueuedRuns(db);
    if (queued.length === 0) return;
    const taskCache = new Map<string, { task: TaskDto; project: ProjectRow } | null>();
    const pausedCache = new Map<string, boolean>();
    const activePerProject = new Map<string, number>();
    for (const activeRun of await listRuns(db, { status: "running" })) {
      const activeTask = await getTaskById(db, activeRun.taskId);
      if (!activeTask) continue;
      activePerProject.set(
        activeTask.projectId,
        (activePerProject.get(activeTask.projectId) ?? 0) + 1,
      );
    }

    for (const run of queued) {
      if (this.registry.activeCount() >= this.maxConcurrentRuns) break;
      let resolved = taskCache.get(run.taskId);
      if (resolved === undefined) {
        const task = await getTaskById(db, run.taskId);
        const project = task ? await getProjectById(db, task.projectId) : undefined;
        resolved = task && project ? { task, project } : null;
        taskCache.set(run.taskId, resolved);
      }
      if (!resolved) continue;
      const { task, project } = resolved;

      if (run.queueSource === "continuous") {
        const state = states.get(project.id);
        if (!state?.config?.continuous.enabled) continue;
        let paused = pausedCache.get(project.id);
        if (paused === undefined) {
          paused = await isContinuousPaused(db, project.id);
          pausedCache.set(project.id, paused);
        }
        if (paused) continue;
      }
      if (this.registry.isActiveTask(task.id)) continue;
      const config = states.get(project.id)?.config ?? readProjectConfig(project.rootPath);
      if ((activePerProject.get(project.id) ?? 0) >= config.execution.maxConcurrentTasks) {
        continue;
      }
      try {
        await assertWipCapacity({ db, project, taskId: task.id, config });
        await acquireTaskLock(db, {
          taskId: task.id,
          owner: run.runId,
          runId: run.runId,
          ttlMinutes: config.execution.lockTtlMinutes,
        });
      } catch {
        continue;
      }

      const startedAt = new Date().toISOString();
      const updated = await updateRunStatus(db, run.runId, {
        status: "running",
        startedAt,
      });
      if (!updated) {
        const { releaseTaskLock } = await import("@ekatools/core");
        await releaseTaskLock(db, task.id, run.runId).catch(() => false);
        continue;
      }
      await updateTask(db, task.id, { status: "running" }).catch(() => undefined);

      try {
        this.registry.start({
          runId: run.runId,
          taskId: run.taskId,
          agent: run.agent,
          ...(run.model !== null ? { model: run.model } : {}),
          ...(run.budgetTokens !== null ? { budgetTokens: run.budgetTokens } : {}),
          starter: this.ctx.runStarter ?? defaultStarter,
        });
      } catch (error) {
        const message = errorMessage(error);
        await updateRunStatus(db, run.runId, {
          status: "failed",
          error: message,
          exitCode: 1,
          finishedAt: new Date().toISOString(),
          startedAt,
        }).catch(() => undefined);
        await updateTask(db, task.id, { status: "failed" }).catch(() => undefined);
        const { releaseTaskLock } = await import("@ekatools/core");
        await releaseTaskLock(db, task.id, run.runId).catch(() => false);
        await this.recordAudit(
          project.id,
          "continuous.run_start_failed",
          {
            projectId: project.id,
            taskId: task.id,
            runId: run.runId,
            message,
          },
          task.id,
        );
        this.trigger();
      }
      activePerProject.set(project.id, (activePerProject.get(project.id) ?? 0) + 1);
    }
  }

  private async requireProject(projectId: string): Promise<ProjectRow> {
    const project = await getProjectById(this.ctx.db, projectId);
    if (!project) {
      throw new EkaError("NOT_FOUND", `Project ${projectId} not found`, {
        remediation: "List projects with GET /api/projects.",
      });
    }
    return project;
  }

  private async recordAudit(
    projectId: string,
    type: string,
    payload: unknown,
    taskId?: string,
  ): Promise<void> {
    try {
      await recordAuditEvent(this.ctx.db, {
        projectId,
        ...(taskId !== undefined ? { taskId } : {}),
        type,
        payload,
      });
    } catch {
      // Auditing failures must not stall scheduling.
    }
  }

  private reportTickError(error: unknown): void {
    try {
      this.onTickError?.(error);
    } catch {
      // Error handlers must not break the scheduler loop.
    }
  }
}
