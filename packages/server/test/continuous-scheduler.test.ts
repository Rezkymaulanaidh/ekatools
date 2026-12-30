import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createBuiltinRegistry,
  createDb,
  createRun,
  createTask,
  type DbHandle,
  type DockerCli,
  getRunById,
  getTaskById,
  insertProject,
  listAuditEvents,
  listQueuedRuns,
  listRuns,
  listRunsByTask,
  type ProjectRow,
  runMigrations,
  startTaskWorktree,
  updateRunStatus,
  updateTask,
  writeProjectConfig,
} from "@ekatools/core";
import {
  type ContinuousConfig,
  defaultProjectConfig,
  MANAGED_GITIGNORE_BLOCK,
  type ProjectConfig,
  type SandboxConfig,
  type TaskStatus,
} from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import type { RouteContext, RunStarterInput } from "../src/routes/context";
import { ContinuousScheduler } from "../src/runs/scheduler";
import { RunRegistry, type RunStarter } from "../src/runs/store";
import { cleanupDirs, tempDir } from "./helpers";

const handles: DbHandle[] = [];
const schedulers: ContinuousScheduler[] = [];

afterEach(async () => {
  for (const scheduler of schedulers.splice(0)) {
    await scheduler.close().catch(() => undefined);
  }
  for (const handle of handles.splice(0)) {
    handle.close();
  }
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

interface Fixture {
  handle: DbHandle;
  repoDir: string;
  project: ProjectRow;
  config: ProjectConfig;
  ctx: RouteContext;
}

interface FixtureOptions {
  continuous?: Partial<ContinuousConfig>;
  sandbox?: SandboxConfig;
  env?: Record<string, string | undefined>;
}

async function createFixture(opts: FixtureOptions = {}): Promise<Fixture> {
  const repoDir = tempDir("eka-scheduler-repo-");
  const dbDir = tempDir("eka-scheduler-db-");
  mkdirSync(repoDir, { recursive: true });
  makeIgnoredRepo(repoDir);
  const handle = createDb(join(dbDir, "state.db"));
  handles.push(handle);
  runMigrations(handle.raw);
  const project = await insertProject(handle.db, {
    id: "prj_sched",
    name: "Scheduler Test",
    rootPath: repoDir,
    baseBranch: "main",
    outputLanguage: "en",
    agentDefault: "builtin",
    modelDefault: null,
    budgetTokens: 100000,
    autoApprove: false,
  });
  const config = defaultProjectConfig({
    id: project.id,
    name: project.name,
    agent: { default: "opencode", fallback: [] },
    model: { planner: null, executor: "  openai/gpt-5  " },
    budget: { tokensPerRun: 777, usdPerDay: 10 },
    continuous: { enabled: false, autoApprove: false, ...opts.continuous },
    ...(opts.sandbox !== undefined ? { sandbox: opts.sandbox } : {}),
  });
  writeProjectConfig(repoDir, config);
  const ctx: RouteContext = {
    db: handle.db,
    projectRoot: repoDir,
    env: opts.env ?? {},
    homeDir: tempDir("eka-scheduler-home-"),
    now: () => Date.now(),
    token: "token",
    csrfToken: "csrf",
    version: "test",
    pluginRegistry: createBuiltinRegistry(),
    notifyDesktop: async () => undefined,
  };
  return { handle, repoDir, project, config, ctx };
}

async function addTask(
  fix: Fixture,
  id: string,
  opts: { status?: TaskStatus; dependsOn?: string[]; startedWorktree?: boolean } = {},
): Promise<void> {
  const task = await createTask(fix.handle.db, fix.project.id, {
    id,
    title: `Task ${id}`,
    description: `Description for ${id}`,
    acceptance: ["done"],
    priority: 1,
    estimateRuns: 1,
    requirementIds: [],
    filesHint: [],
    dependsOn: opts.dependsOn ?? [],
  });
  if (opts.startedWorktree) {
    const current = await getTaskById(fix.handle.db, task.id);
    if (!current) throw new Error(`Task ${id} not found`);
    await startTaskWorktree({ db: fix.handle.db, project: fix.project, task: current });
  }
  if (opts.status !== undefined) {
    await updateTask(fix.handle.db, task.id, { status: opts.status });
  }
}

interface StarterResult {
  status: "succeeded" | "failed" | "cancelled";
  exitCode: number;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

interface StarterController {
  responder: RunStarter;
  started: RunStarterInput[];
  gates: Map<string, Deferred<StarterResult>>;
  resolve(runId: string, result?: StarterResult): void;
}

function makeStarter(
  handler?: (input: RunStarterInput) => Promise<StarterResult>,
): StarterController {
  const started: RunStarterInput[] = [];
  const gates = new Map<string, Deferred<StarterResult>>();
  const responder: RunStarter = async (input) => {
    started.push(input);
    if (handler) return handler(input);
    const gate = deferred<StarterResult>();
    gates.set(input.runId, gate);
    return gate.promise;
  };
  return {
    responder,
    started,
    gates,
    resolve(runId, result = { status: "succeeded", exitCode: 0 }) {
      const gate = gates.get(runId);
      if (!gate) throw new Error(`No pending starter gate for ${runId}`);
      gate.resolve(result);
    },
  };
}

interface SchedulerOptions {
  maxConcurrentRuns?: number;
  intervalMs?: number;
  dockerCli?: DockerCli;
  onTickError?: (error: unknown) => void;
}

function makeScheduler(
  fix: Fixture,
  opts: SchedulerOptions = {},
): { registry: RunRegistry; scheduler: ContinuousScheduler } {
  const registry = new RunRegistry(fix.ctx);
  const scheduler = new ContinuousScheduler({
    ctx: fix.ctx,
    registry,
    intervalMs: opts.intervalMs ?? 60_000,
    ...(opts.maxConcurrentRuns !== undefined ? { maxConcurrentRuns: opts.maxConcurrentRuns } : {}),
    ...(opts.dockerCli !== undefined ? { dockerCli: opts.dockerCli } : {}),
    ...(opts.onTickError !== undefined ? { onTickError: opts.onTickError } : {}),
  });
  schedulers.push(scheduler);
  return { registry, scheduler };
}

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("waitFor timed out");
}

describe("ContinuousScheduler", () => {
  it("enqueues ready tasks with defaults and caps concurrency at 2", async () => {
    const fix = await createFixture({ continuous: { enabled: true, autoApprove: false } });
    await addTask(fix, "T-01", { status: "ready" });
    await addTask(fix, "T-02", { status: "ready" });
    await addTask(fix, "T-03", { status: "ready" });
    const starter = makeStarter();
    fix.ctx.runStarter = starter.responder;
    const { registry, scheduler } = makeScheduler(fix);
    await scheduler.start();

    expect(starter.started.length).toBe(2);
    expect(registry.activeCount()).toBe(2);
    const runs = await listRuns(fix.handle.db);
    expect(runs.length).toBe(3);
    expect(runs.every((run) => run.queueSource === "continuous")).toBe(true);
    expect(runs.every((run) => run.agent === "opencode")).toBe(true);
    expect(runs.every((run) => run.model === "openai/gpt-5")).toBe(true);
    const execution = await listQueuedRuns(fix.handle.db);
    expect(execution.length).toBe(1);
    expect(execution[0]?.budgetTokens).toBe(777);

    const firstStarted = starter.started[0];
    if (!firstStarted) throw new Error("Missing started run");
    expect(firstStarted.agent).toBe("opencode");
    expect(firstStarted.model).toBe("openai/gpt-5");
    expect(firstStarted.budgetTokens).toBe(777);

    const status = await scheduler.status(fix.project.id);
    expect(status.state).toBe("running");
    expect(status.enabled).toBe(true);
    expect(status.paused).toBe(false);
    expect(status.autoApprove).toBe(false);
    expect(status.maxConcurrentRuns).toBe(2);
    expect(status.activeRunIds.length).toBe(2);
    expect(status.queuedRunIds.length).toBe(1);
    expect(status.readyTaskIds.length).toBe(1);

    const activeRunId = status.activeRunIds[0];
    if (!activeRunId) throw new Error("Missing active run");
    starter.resolve(activeRunId);
    await waitFor(() => starter.started.length === 3);
    expect(registry.activeCount()).toBe(2);
    expect((await listQueuedRuns(fix.handle.db)).length).toBe(0);
  });

  it("holds continuous queued runs while paused but dispatches manual queued runs", async () => {
    const fix = await createFixture({ continuous: { enabled: true, autoApprove: false } });
    await addTask(fix, "T-01", { status: "ready" });
    await addTask(fix, "T-02", { status: "ready" });
    await addTask(fix, "T-03", { status: "ready" });
    const starter = makeStarter();
    fix.ctx.runStarter = starter.responder;
    const { scheduler } = makeScheduler(fix, { maxConcurrentRuns: 2 });
    await scheduler.start();

    expect(starter.started.length).toBe(2);
    const queuedContinuous = (await listQueuedRuns(fix.handle.db))[0];
    if (!queuedContinuous) throw new Error("Missing queued continuous run");

    const paused = await scheduler.pauseProject(fix.project.id);
    expect(paused.state).toBe("paused");
    expect(paused.enabled).toBe(true);
    expect(paused.paused).toBe(true);
    expect((await getRunById(fix.handle.db, queuedContinuous.runId))?.status).toBe("queued");

    await addTask(fix, "T-04", { status: "ready" });
    const manualRun = await createRun(fix.handle.db, {
      taskId: "T-04",
      agent: "builtin",
      queueSource: "manual",
    });

    const activeRunId = paused.activeRunIds[0];
    if (!activeRunId) throw new Error("Missing active run");
    starter.resolve(activeRunId);
    await waitFor(() => starter.started.some((input) => input.taskId === "T-04"));
    expect(starter.started.some((input) => input.taskId === queuedContinuous.taskId)).toBe(false);
    expect((await getRunById(fix.handle.db, queuedContinuous.runId))?.status).toBe("queued");
    expect((await getRunById(fix.handle.db, manualRun.id))?.status).toBe("running");

    const resumed = await scheduler.resumeProject(fix.project.id);
    expect(resumed.state).toBe("running");
    expect(resumed.paused).toBe(false);
    expect(resumed.enabled).toBe(true);

    const running = await listRuns(fix.handle.db, { status: "running" });
    const toFinish = running.find((run) => run.taskId !== "T-04") ?? running[0];
    if (!toFinish) throw new Error("Missing running run");
    starter.resolve(toFinish.id);
    await waitFor(() => starter.started.some((input) => input.taskId === queuedContinuous.taskId));
  });

  it("stop cancels only queued continuous runs and leaves active runs running", async () => {
    const fix = await createFixture({ continuous: { enabled: true, autoApprove: false } });
    await addTask(fix, "T-01", { status: "ready" });
    await addTask(fix, "T-02", { status: "ready" });
    await addTask(fix, "T-03", { status: "ready" });
    const starter = makeStarter();
    fix.ctx.runStarter = starter.responder;
    const { scheduler } = makeScheduler(fix, { maxConcurrentRuns: 2 });
    await scheduler.start();

    const queuedContinuous = (await listQueuedRuns(fix.handle.db))[0];
    if (!queuedContinuous) throw new Error("Missing queued continuous run");
    await addTask(fix, "T-04", { status: "ready" });
    const manualRun = await createRun(fix.handle.db, {
      taskId: "T-04",
      agent: "builtin",
      queueSource: "manual",
    });

    const activeBefore = await listRuns(fix.handle.db, { status: "running" });
    expect(activeBefore.length).toBe(2);

    const stopped = await scheduler.stopProject(fix.project.id);
    expect(stopped.state).toBe("stopped");
    expect(stopped.enabled).toBe(false);
    expect(stopped.activeRunIds.length).toBe(2);
    expect(stopped.queuedRunIds).toContain(manualRun.id);

    const cancelled = await getRunById(fix.handle.db, queuedContinuous.runId);
    expect(cancelled?.status).toBe("cancelled");
    expect(cancelled?.cancelReason).toBe("continuous_stop");
    expect(cancelled?.finishedAt).not.toBeNull();
    expect((await getRunById(fix.handle.db, manualRun.id))?.status).toBe("queued");

    const activeRuns = await listRuns(fix.handle.db, { status: "running" });
    expect(activeRuns.length).toBe(2);
    for (const activeRun of activeRuns) {
      const started = starter.started.find((input) => input.runId === activeRun.id);
      expect(started).toBeDefined();
      expect(started?.signal.aborted).toBe(false);
    }

    const firstActive = activeRuns[0];
    if (!firstActive) throw new Error("Missing active run");
    starter.resolve(firstActive.id);
    await waitFor(() => starter.started.some((input) => input.taskId === "T-04"));

    const audits = await listAuditEvents(fix.handle.db, fix.project.id);
    expect(audits.some((event) => event.type === "continuous.stopped")).toBe(true);
    expect(audits.some((event) => event.type === "continuous.queue_cancelled")).toBe(true);

    const restarted = await scheduler.startProject(fix.project.id);
    expect(restarted.state).toBe("running");
    await waitFor(
      async () => (await listRunsByTask(fix.handle.db, queuedContinuous.taskId)).length === 2,
    );
    const taskRuns = await listRunsByTask(fix.handle.db, queuedContinuous.taskId);
    const newRun = taskRuns.find((run) => run.id !== queuedContinuous.runId);
    expect(newRun?.status).toBe("queued");
    expect(newRun?.queueSource).toBe("continuous");
    expect(newRun?.cancelReason).toBeNull();
  });

  it("does not auto-enqueue tasks with failed, started, or user-cancelled runs", async () => {
    const fix = await createFixture({ continuous: { enabled: true, autoApprove: false } });
    for (const id of ["T-01", "T-02", "T-03", "T-04", "T-05"]) {
      await addTask(fix, id, { status: "ready" });
    }

    const failedRun = await createRun(fix.handle.db, {
      taskId: "T-01",
      agent: "opencode",
      queueSource: "continuous",
    });
    await updateRunStatus(fix.handle.db, failedRun.id, {
      status: "failed",
      startedAt: "2026-01-01T00:00:00.000Z",
      finishedAt: "2026-01-01T00:01:00.000Z",
      error: "failed",
    });

    const succeededRun = await createRun(fix.handle.db, {
      taskId: "T-02",
      agent: "opencode",
      queueSource: "continuous",
    });
    await updateRunStatus(fix.handle.db, succeededRun.id, {
      status: "succeeded",
      startedAt: "2026-01-01T00:00:00.000Z",
      finishedAt: "2026-01-01T00:01:00.000Z",
    });

    const userCancelled = await createRun(fix.handle.db, {
      taskId: "T-03",
      agent: "opencode",
      queueSource: "continuous",
    });
    await updateRunStatus(fix.handle.db, userCancelled.id, {
      status: "cancelled",
      cancelReason: "user",
      startedAt: null,
      finishedAt: "2026-01-01T00:01:00.000Z",
    });

    const stopCancelled = await createRun(fix.handle.db, {
      taskId: "T-04",
      agent: "opencode",
      queueSource: "continuous",
    });
    await updateRunStatus(fix.handle.db, stopCancelled.id, {
      status: "cancelled",
      cancelReason: "continuous_stop",
      startedAt: null,
      finishedAt: "2026-01-01T00:01:00.000Z",
    });

    const starter = makeStarter();
    fix.ctx.runStarter = starter.responder;
    const { scheduler } = makeScheduler(fix, { maxConcurrentRuns: 10 });
    await scheduler.start();

    expect(starter.started.map((input) => input.taskId).sort()).toEqual(["T-04", "T-05"]);
    expect((await listRunsByTask(fix.handle.db, "T-01")).length).toBe(1);
    expect((await listRunsByTask(fix.handle.db, "T-02")).length).toBe(1);
    expect((await listRunsByTask(fix.handle.db, "T-03")).length).toBe(1);
    expect((await listRunsByTask(fix.handle.db, "T-04")).length).toBe(2);
    expect((await listRunsByTask(fix.handle.db, "T-05")).length).toBe(1);
  });

  it("auto-approves allowed diffs, marks task done, and promotes dependents", async () => {
    const fix = await createFixture({ continuous: { enabled: true, autoApprove: true } });
    await addTask(fix, "T-01", { status: "ready", startedWorktree: true });
    await addTask(fix, "T-02", { status: "backlog", dependsOn: ["T-01"] });
    const starter = makeStarter(async (input: RunStarterInput): Promise<StarterResult> => {
      const task = await getTaskById(fix.handle.db, input.taskId);
      if (input.taskId === "T-01" && task?.worktreePath) {
        mkdirSync(join(task.worktreePath, "docs"), { recursive: true });
        writeFileSync(join(task.worktreePath, "docs", "guide.md"), "# Guide\n");
      }
      return { status: "succeeded", exitCode: 0 };
    });
    fix.ctx.runStarter = starter.responder;
    const { scheduler } = makeScheduler(fix, { maxConcurrentRuns: 2 });
    await scheduler.start();

    await waitFor(async () => (await getTaskById(fix.handle.db, "T-01"))?.status === "done");
    const dependent = await getTaskById(fix.handle.db, "T-02");
    expect(dependent?.status).not.toBe("backlog");
    await waitFor(async () =>
      (await listRunsByTask(fix.handle.db, "T-02")).some((run) => run.queueSource === "continuous"),
    );
    const audits = await listAuditEvents(fix.handle.db, fix.project.id);
    expect(audits.some((event) => event.type === "continuous.auto_approved")).toBe(true);
  });

  it("skips disallowed auto-approval files and attempts once per completed run", async () => {
    const fix = await createFixture({ continuous: { enabled: true, autoApprove: true } });
    await addTask(fix, "T-01", { status: "ready", startedWorktree: true });
    const starter = makeStarter(async (input: RunStarterInput): Promise<StarterResult> => {
      const task = await getTaskById(fix.handle.db, input.taskId);
      if (task?.worktreePath) {
        writeFileSync(join(task.worktreePath, "package.json"), '{"name":"x"}\n');
      }
      return { status: "succeeded", exitCode: 0 };
    });
    fix.ctx.runStarter = starter.responder;
    const { scheduler } = makeScheduler(fix, { maxConcurrentRuns: 2 });
    await scheduler.start();

    await waitFor(async () => (await getTaskById(fix.handle.db, "T-01"))?.status === "review");
    await waitFor(async () =>
      (await listAuditEvents(fix.handle.db, fix.project.id)).some(
        (event) => event.type === "continuous.auto_approve_skipped",
      ),
    );
    expect((await getTaskById(fix.handle.db, "T-01"))?.status).toBe("review");

    await scheduler.tick();
    await scheduler.tick();
    const audits = await listAuditEvents(fix.handle.db, fix.project.id);
    expect(audits.filter((event) => event.type === "continuous.auto_approve_skipped").length).toBe(
      1,
    );
    expect(audits.some((event) => event.type === "continuous.auto_approved")).toBe(false);
  });

  it("reconciles running runs and tasks on boot without retrying them", async () => {
    const fix = await createFixture({ continuous: { enabled: true, autoApprove: false } });
    await addTask(fix, "T-01", { status: "ready" });
    const staleRun = await createRun(fix.handle.db, {
      taskId: "T-01",
      agent: "opencode",
      queueSource: "continuous",
    });
    await updateRunStatus(fix.handle.db, staleRun.id, {
      status: "running",
      startedAt: "2026-01-01T00:00:00.000Z",
    });
    await updateTask(fix.handle.db, "T-01", { status: "running" });

    const starter = makeStarter();
    fix.ctx.runStarter = starter.responder;
    const { scheduler } = makeScheduler(fix);
    await scheduler.start();

    const reconciled = await getRunById(fix.handle.db, staleRun.id);
    expect(reconciled?.status).toBe("interrupted");
    expect(reconciled?.error).toContain("Server restarted");
    expect(reconciled?.finishedAt).not.toBeNull();
    expect((await getTaskById(fix.handle.db, "T-01"))?.status).toBe("failed");
    expect((await listRunsByTask(fix.handle.db, "T-01")).length).toBe(1);
    expect(starter.started.length).toBe(0);
    const audits = await listAuditEvents(fix.handle.db, fix.project.id);
    expect(audits.some((event) => event.type === "continuous.boot_reconciled")).toBe(true);
  });

  it("sweeps orphan Docker containers only when a Docker project exists", async () => {
    const fakeDocker = (): DockerCli & { listed: string[]; removed: string[] } => {
      const listed: string[] = [];
      const removed: string[] = [];
      return {
        listed,
        removed,
        async info() {
          return true;
        },
        async imageExists() {
          return false;
        },
        async listManagedContainers(label) {
          listed.push(label);
          return ["orphan-1"];
        },
        async removeContainer(name) {
          removed.push(name);
        },
      };
    };

    const nonDocker = await createFixture({ continuous: { enabled: false, autoApprove: false } });
    const docker1 = fakeDocker();
    const { scheduler: scheduler1 } = makeScheduler(nonDocker, { dockerCli: docker1 });
    await scheduler1.start();
    expect(docker1.listed.length).toBe(0);
    await scheduler1.close();

    const dockerProject = await createFixture({
      continuous: { enabled: false, autoApprove: false },
      sandbox: { mode: "docker", image: "node:20", network: "none", envAllowlist: [] },
    });
    const docker2 = fakeDocker();
    const { scheduler: scheduler2 } = makeScheduler(dockerProject, { dockerCli: docker2 });
    await scheduler2.start();
    expect(docker2.listed).toEqual([dockerProject.repoDir]);
    expect(docker2.removed).toEqual(["orphan-1"]);
    await scheduler2.close();

    const failingProject = await createFixture({
      continuous: { enabled: false, autoApprove: false },
      sandbox: { mode: "docker", image: "node:20", network: "none", envAllowlist: [] },
    });
    const failingDocker: DockerCli = {
      async info() {
        return true;
      },
      async imageExists() {
        return true;
      },
      async listManagedContainers() {
        throw new Error("docker unavailable");
      },
      async removeContainer() {},
    };
    const { scheduler: scheduler3 } = makeScheduler(failingProject, {
      dockerCli: failingDocker,
    });
    await expect(scheduler3.start()).resolves.toBeUndefined();
  });

  it("serializes concurrent tick calls so a ready task is enqueued once", async () => {
    const fix = await createFixture({ continuous: { enabled: true, autoApprove: false } });
    const starter = makeStarter();
    fix.ctx.runStarter = starter.responder;
    const { scheduler } = makeScheduler(fix, { maxConcurrentRuns: 2 });
    await scheduler.start();
    expect(starter.started.length).toBe(0);

    await addTask(fix, "T-01", { status: "ready" });
    await Promise.all([scheduler.tick(), scheduler.tick()]);

    const runs = await listRunsByTask(fix.handle.db, "T-01");
    expect(runs.length).toBe(1);
    expect(starter.started.length).toBe(1);
  });

  it("never exceeds the concurrency cap when two active runs finish together", async () => {
    const fix = await createFixture({ continuous: { enabled: true, autoApprove: false } });
    for (const id of ["T-01", "T-02", "T-03", "T-04"]) {
      await addTask(fix, id, { status: "ready" });
    }
    const starter = makeStarter();
    fix.ctx.runStarter = starter.responder;
    const { registry, scheduler } = makeScheduler(fix, { maxConcurrentRuns: 2 });
    await scheduler.start();
    expect(starter.started.length).toBe(2);
    expect(registry.activeCount()).toBe(2);

    const active = await listRuns(fix.handle.db, { status: "running" });
    expect(active.length).toBe(2);
    let maxActive = registry.activeCount();
    const timer = setInterval(() => {
      maxActive = Math.max(maxActive, registry.activeCount());
    }, 1);
    try {
      const first = active[0];
      const second = active[1];
      if (!first || !second) throw new Error("Missing active runs");
      starter.resolve(first.id);
      starter.resolve(second.id);
      await waitFor(() => starter.started.length === 4);
    } finally {
      clearInterval(timer);
    }
    expect(maxActive).toBeLessThanOrEqual(2);
    expect(registry.activeCount()).toBe(2);
    expect((await listQueuedRuns(fix.handle.db)).length).toBe(0);
    expect((await listRuns(fix.handle.db)).length).toBe(4);
  });
});
