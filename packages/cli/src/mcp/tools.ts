import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  appendRunEvent,
  createDb,
  createRun,
  getArtifactByKind,
  getProjectById,
  getRunById,
  getTaskById,
  hasQueuedRunForTask,
  type LlmClientFactory,
  listProjects,
  listRunEvents,
  listRuns,
  listTasks,
  openProject,
  planProject,
  planTaskRerun,
  runMigrations,
  updateRunStatus,
  updateTask,
} from "@ekatools/core";
import { createProjectRunStarter } from "@ekatools/server";
import { EkaError, extractPrdDigest, type RunEvent, renderPrdAsMarkdown } from "@ekatools/shared";
import type { RunStarter } from "../context";

export interface McpToolsOptions {
  workspaceRoot: string;
  project?: string;
  readOnly: boolean;
  env: Record<string, string | undefined>;
  homeDir: string;
  llmFactory?: LlmClientFactory;
  fetchImpl?: typeof fetch;
  runStarter?: RunStarter;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

interface ActiveRun {
  runId: string;
  taskId: string;
  controller: AbortController;
  maxSeq: number;
  terminalEmitted: boolean;
  cancelRequested: boolean;
  finished: boolean;
  persistChain: Promise<void>;
  close(): void;
}

const TERMINAL_EVENTS = new Set(["run.finished", "run.failed", "run.cancelled"]);
const TERMINAL_RUN_STATUSES = new Set(["succeeded", "failed", "cancelled", "interrupted"]);

const PROJECT_ID_PROP = {
  type: "string",
  description: "Optional project id or project path; defaults to the MCP session project.",
};

const INSPECT_TOOLS: McpToolDefinition[] = [
  {
    name: "list_projects",
    description: "List known ekatools projects in this workspace.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "get_project",
    description: "Read project metadata and configuration summary.",
    inputSchema: {
      type: "object",
      properties: { projectId: PROJECT_ID_PROP },
      additionalProperties: false,
    },
  },
  {
    name: "read_artifact",
    description: "Read the current PRD, stack, or tasks artifact for a project.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: PROJECT_ID_PROP,
        kind: { type: "string", enum: ["prd", "stack", "tasks"] },
      },
      required: ["kind"],
      additionalProperties: false,
    },
  },
  {
    name: "get_plan_digest",
    description: "Return a compact digest of the PRD (title, summary, outline, requirement ids).",
    inputSchema: {
      type: "object",
      properties: { projectId: PROJECT_ID_PROP },
      additionalProperties: false,
    },
  },
  {
    name: "list_tasks",
    description: "List implementation tasks with status, priority, and dependencies.",
    inputSchema: {
      type: "object",
      properties: { projectId: PROJECT_ID_PROP },
      additionalProperties: false,
    },
  },
  {
    name: "get_task",
    description: "Read one task by id.",
    inputSchema: {
      type: "object",
      properties: { projectId: PROJECT_ID_PROP, taskId: { type: "string" } },
      required: ["taskId"],
      additionalProperties: false,
    },
  },
  {
    name: "get_run",
    description: "Read one run by id.",
    inputSchema: {
      type: "object",
      properties: { projectId: PROJECT_ID_PROP, runId: { type: "string" } },
      required: ["runId"],
      additionalProperties: false,
    },
  },
  {
    name: "get_run_events",
    description: "List persisted events for a run, optionally after a sequence number.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: PROJECT_ID_PROP,
        runId: { type: "string" },
        afterSeq: { type: "number" },
      },
      required: ["runId"],
      additionalProperties: false,
    },
  },
];

const ACTION_TOOLS: McpToolDefinition[] = [
  {
    name: "generate_plan",
    description: "Generate or regenerate the PRD, stack, and task graph for a project.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: PROJECT_ID_PROP,
        mode: { type: "string", enum: ["auto", "custom"] },
        prompt: { type: "string" },
        model: { type: "string" },
        longForm: { type: "boolean" },
        regenerate: { type: "boolean" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "run_task",
    description: "Start a task run in the background.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: PROJECT_ID_PROP,
        taskId: { type: "string" },
        agent: { type: "string" },
        model: { type: "string" },
        budgetTokens: { type: "number" },
      },
      required: ["taskId"],
      additionalProperties: false,
    },
  },
  {
    name: "rerun_task",
    description: "Rerun a failed task using its previous run settings.",
    inputSchema: {
      type: "object",
      properties: { projectId: PROJECT_ID_PROP, taskId: { type: "string" } },
      required: ["taskId"],
      additionalProperties: false,
    },
  },
  {
    name: "cancel_run",
    description: "Cancel a queued or running run.",
    inputSchema: {
      type: "object",
      properties: { projectId: PROJECT_ID_PROP, runId: { type: "string" } },
      required: ["runId"],
      additionalProperties: false,
    },
  },
];

const ACTION_NAMES = new Set(ACTION_TOOLS.map((tool) => tool.name));

function hasProjectMarker(dir: string): boolean {
  return existsSync(join(dir, ".ekatools", "project.json"));
}

function stringArg(args: Record<string, unknown>, name: string, required: true): string;
function stringArg(
  args: Record<string, unknown>,
  name: string,
  required?: false,
): string | undefined;
function stringArg(
  args: Record<string, unknown>,
  name: string,
  required = false,
): string | undefined {
  const value = args[name];
  if (value === undefined || value === null) {
    if (required) throw new EkaError("VALIDATION_ERROR", `Missing required argument: ${name}`);
    return undefined;
  }
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new EkaError("VALIDATION_ERROR", `Argument ${name} must be a non-empty string`);
  }
  return value.trim();
}

function numberArg(args: Record<string, unknown>, name: string): number | undefined {
  const value = args[name];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new EkaError("VALIDATION_ERROR", `Argument ${name} must be a finite number`);
  }
  return value;
}

function booleanArg(args: Record<string, unknown>, name: string): boolean | undefined {
  const value = args[name];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") {
    throw new EkaError("VALIDATION_ERROR", `Argument ${name} must be a boolean`);
  }
  return value;
}

export function createMcpTools(opts: McpToolsOptions) {
  const workspaceRoot = resolve(opts.workspaceRoot);
  const activeRuns = new Map<string, ActiveRun>();

  async function withRegistry<T>(
    fn: (db: ReturnType<typeof createDb>["db"]) => Promise<T>,
  ): Promise<T | undefined> {
    const dbPath = join(workspaceRoot, ".ekatools", "state.db");
    if (!existsSync(dbPath)) return undefined;
    const handle = createDb(dbPath);
    try {
      runMigrations(handle.raw);
      return await fn(handle.db);
    } finally {
      handle.close();
    }
  }

  async function resolveProjectRoot(projectArg?: string): Promise<string> {
    if (projectArg) {
      const candidate = resolve(workspaceRoot, projectArg);
      if (hasProjectMarker(candidate)) return candidate;
      const fromRegistry = await withRegistry((db) => getProjectById(db, projectArg));
      if (fromRegistry && hasProjectMarker(fromRegistry.rootPath)) return fromRegistry.rootPath;
      throw new EkaError("NOT_FOUND", `Project ${projectArg} was not found in this workspace.`, {
        remediation: "Pass a registered project id or the path to an initialized project.",
      });
    }
    if (opts.project) {
      return resolveProjectRoot(opts.project);
    }
    if (hasProjectMarker(workspaceRoot)) return workspaceRoot;
    const projects = await withRegistry((db) => listProjects(db));
    if (projects && projects.length === 1 && hasProjectMarker(projects[0]?.rootPath ?? "")) {
      return projects[0]?.rootPath ?? "";
    }
    throw new EkaError(
      "NOT_FOUND",
      "No project selected. Start eka mcp with --project <id|path> or set --workspace to a project.",
    );
  }

  function openSelected(root: string) {
    return openProject(root, { env: opts.env, homeDir: opts.homeDir });
  }

  function withOpened<T>(
    root: string,
    fn: (
      opened: ReturnType<typeof openSelected> & {
        db: ReturnType<typeof openSelected>["dbHandle"]["db"];
      },
    ) => Promise<T>,
  ): Promise<T> {
    const opened = openSelected(root);
    return fn({ ...opened, db: opened.dbHandle.db }).finally(() => opened.dbHandle.close());
  }

  async function startRun(
    opened: ReturnType<typeof openSelected>,
    input: {
      taskId: string;
      agent: string;
      model?: string;
      budgetTokens?: number;
      parentRunId?: string;
      attempt?: number;
    },
  ): Promise<{
    runId: string;
    taskId: string;
    status: string;
    attempt: number;
    parentRunId: string | null;
    eventsUrl: string;
  }> {
    const db = opened.dbHandle.db;
    const { project, rootPath } = opened;
    const task = await getTaskById(db, input.taskId);
    if (!task) throw new EkaError("NOT_FOUND", `Task ${input.taskId} not found.`);
    if (task.projectId !== project.id) {
      throw new EkaError("NOT_FOUND", `Task ${input.taskId} was not found in this project.`);
    }

    const running = await listRuns(db, { taskId: task.id, status: "running" });
    const activeForTask = [...activeRuns.values()].some((run) => run.taskId === task.id);
    if (activeForTask || running.length > 0 || (await hasQueuedRunForTask(db, task.id))) {
      throw new EkaError("CONFLICT_TASK_RUNNING", `Task ${task.id} already has an active run.`, {
        remediation: "Cancel the active run or wait for it to finish.",
      });
    }

    const run = await createRun(db, {
      taskId: task.id,
      agent: input.agent,
      ...(input.model !== undefined ? { model: input.model } : {}),
      ...(input.budgetTokens !== undefined ? { budgetTokens: input.budgetTokens } : {}),
      queueSource: "manual",
      ...(input.parentRunId !== undefined ? { parentRunId: input.parentRunId } : {}),
      ...(input.attempt !== undefined ? { attempt: input.attempt } : {}),
    });
    await updateRunStatus(db, run.id, {
      status: "running",
      startedAt: new Date().toISOString(),
    });
    await updateTask(db, task.id, { status: "running" });

    const active: ActiveRun = {
      runId: run.id,
      taskId: task.id,
      controller: new AbortController(),
      maxSeq: 0,
      terminalEmitted: false,
      cancelRequested: false,
      finished: false,
      persistChain: Promise.resolve(),
      close: () => opened.dbHandle.close(),
    };
    activeRuns.set(run.id, active);

    const persist = (event: RunEvent): Promise<void> => {
      active.maxSeq = Math.max(active.maxSeq, event.seq);
      if (TERMINAL_EVENTS.has(event.type)) active.terminalEmitted = true;
      const next = active.persistChain
        .then(() => appendRunEvent(db, run.id, event).catch(() => undefined))
        .then(() => undefined);
      active.persistChain = next;
      return next;
    };

    const terminalEvent = (
      status: "succeeded" | "failed" | "cancelled",
      errorMessage?: string,
    ): RunEvent => {
      const seq = active.maxSeq + 1;
      const at = new Date().toISOString();
      if (status === "succeeded") {
        return {
          type: "run.finished",
          runId: run.id,
          seq,
          at,
          status: "done",
          summary: "Run completed",
          diffStat: { files: 0, additions: 0, deletions: 0 },
        };
      }
      if (status === "cancelled") {
        return { type: "run.cancelled", runId: run.id, seq, at, reason: "user" };
      }
      return {
        type: "run.failed",
        runId: run.id,
        seq,
        at,
        status: "failed",
        error: errorMessage ?? "Run failed",
      };
    };

    const settle = async (
      status: "succeeded" | "failed" | "cancelled",
      exitCode: number,
      errorMessage?: string,
    ): Promise<void> => {
      if (active.finished) return;
      active.finished = true;
      const finalStatus = active.cancelRequested && status === "succeeded" ? "cancelled" : status;
      try {
        if (!active.terminalEmitted) {
          await persist(terminalEvent(finalStatus, errorMessage));
        }
        await active.persistChain;
        await updateRunStatus(db, run.id, {
          status: finalStatus,
          exitCode: finalStatus === "succeeded" ? 0 : exitCode === 0 ? 1 : exitCode,
          ...(errorMessage !== undefined ? { error: errorMessage } : {}),
          finishedAt: new Date().toISOString(),
        }).catch(() => undefined);
        const currentTask = await getTaskById(db, task.id).catch(() => undefined);
        if (currentTask && currentTask.status === "running") {
          const nextStatus =
            finalStatus === "succeeded" ? "review" : finalStatus === "failed" ? "failed" : "ready";
          await updateTask(db, task.id, { status: nextStatus }).catch(() => undefined);
        }
      } finally {
        activeRuns.delete(run.id);
        active.close();
      }
    };

    const starter: RunStarter =
      opts.runStarter ??
      createProjectRunStarter({
        db,
        projectRoot: rootPath,
        env: opts.env,
        homeDir: opts.homeDir,
        ...(opts.llmFactory ? { llmFactory: opts.llmFactory } : {}),
        ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
      });

    void starter({
      taskId: task.id,
      runId: run.id,
      agent: input.agent,
      ...(input.model !== undefined ? { model: input.model } : {}),
      ...(input.budgetTokens !== undefined ? { budgetTokens: input.budgetTokens } : {}),
      signal: active.controller.signal,
      emit: (event: RunEvent) => {
        if (active.finished || active.cancelRequested) return;
        void persist(event);
      },
    })
      .then((result) =>
        settle(result.status as "succeeded" | "failed" | "cancelled", result.exitCode),
      )
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        return settle("failed", 1, message);
      });

    return {
      runId: run.id,
      taskId: task.id,
      status: "running",
      attempt: run.attempt,
      parentRunId: run.parentRunId,
      eventsUrl: `/api/runs/${run.id}/events`,
    };
  }

  async function cancelRun(root: string, runId: string) {
    const opened = openSelected(root);
    try {
      const db = opened.dbHandle.db;
      const { project } = opened;
      const run = await getRunById(db, runId);
      if (!run) throw new EkaError("NOT_FOUND", `Run ${runId} not found.`);
      const task = await getTaskById(db, run.taskId);
      if (!task || task.projectId !== project.id) {
        throw new EkaError("NOT_FOUND", `Run ${runId} was not found in this project.`);
      }
      if (TERMINAL_RUN_STATUSES.has(run.status)) {
        throw new EkaError("CONFLICT_TASK_NOT_REVIEWABLE", `Run ${runId} is not active.`, {
          remediation: "Only queued or running runs can be cancelled.",
        });
      }
      const now = new Date().toISOString();
      if (run.status === "queued") {
        const events = await listRunEvents(db, runId);
        const seq = (events[events.length - 1]?.seq ?? 0) + 1;
        await appendRunEvent(db, runId, {
          type: "run.cancelled",
          runId,
          seq,
          at: now,
          reason: "user",
        });
        await updateRunStatus(db, runId, {
          status: "cancelled",
          cancelReason: "user",
          startedAt: null,
          finishedAt: now,
        });
        await updateTask(db, task.id, { status: "ready" });
        return { runId, status: "cancelled" };
      }
      const active = activeRuns.get(runId);
      if (active) {
        active.cancelRequested = true;
        active.controller.abort();
        if (!active.terminalEmitted) {
          const event: RunEvent = {
            type: "run.cancelled",
            runId,
            seq: active.maxSeq + 1,
            at: now,
            reason: "user",
          };
          active.maxSeq = event.seq;
          active.terminalEmitted = true;
          active.persistChain = active.persistChain
            .then(() => appendRunEvent(db, runId, event).catch(() => undefined))
            .then(() => undefined);
        }
      }
      await updateRunStatus(db, runId, {
        status: "cancelled",
        cancelReason: "user",
        finishedAt: now,
      });
      if (task.status === "running") await updateTask(db, task.id, { status: "ready" });
      return { runId, status: "cancelled" };
    } finally {
      opened.dbHandle.close();
    }
  }

  async function handleTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    if (opts.readOnly && ACTION_NAMES.has(name)) {
      throw new EkaError("READ_ONLY_MODE", `Tool ${name} is disabled in read-only mode.`, {
        remediation: "Restart `eka mcp` without --read-only to allow actions.",
      });
    }
    const projectArg = stringArg(args, "projectId");
    const root = name === "list_projects" ? workspaceRoot : await resolveProjectRoot(projectArg);

    switch (name) {
      case "list_projects": {
        const projects = new Map<string, unknown>();
        const fromRegistry = await withRegistry((db) => listProjects(db));
        for (const project of fromRegistry ?? []) {
          projects.set(project.id, {
            id: project.id,
            name: project.name,
            rootPath: project.rootPath,
            outputLanguage: project.outputLanguage,
            archivedAt: project.archivedAt,
          });
        }
        if (hasProjectMarker(workspaceRoot)) {
          const opened = openSelected(workspaceRoot);
          try {
            const project = opened.project;
            if (!projects.has(project.id)) {
              projects.set(project.id, {
                id: project.id,
                name: project.name,
                rootPath: project.rootPath,
                outputLanguage: project.outputLanguage,
                archivedAt: project.archivedAt,
              });
            }
          } finally {
            opened.dbHandle.close();
          }
        }
        return { projects: [...projects.values()] };
      }
      case "get_project":
        return withOpened(root, async ({ project, config }) => ({
          project: {
            id: project.id,
            name: project.name,
            rootPath: project.rootPath,
            baseBranch: project.baseBranch,
            outputLanguage: project.outputLanguage,
            agentDefault: project.agentDefault,
            modelDefault: project.modelDefault,
            budgetTokens: project.budgetTokens,
            autoApprove: project.autoApprove,
            archivedAt: project.archivedAt,
            createdAt: project.createdAt,
            updatedAt: project.updatedAt,
          },
          config,
        }));
      case "read_artifact": {
        const kind = stringArg(args, "kind", true);
        if (kind !== "prd" && kind !== "stack" && kind !== "tasks") {
          throw new EkaError("VALIDATION_ERROR", "kind must be prd, stack, or tasks");
        }
        return withOpened(root, async ({ db, project }) => {
          const artifact = await getArtifactByKind(db, project.id, kind);
          if (!artifact) throw new EkaError("NOT_FOUND", `No ${kind} artifact exists yet.`);
          return {
            artifact: {
              ...artifact,
              ...(kind === "prd" ? { markdown: renderPrdAsMarkdown(artifact.content) } : {}),
            },
          };
        });
      }
      case "get_plan_digest":
        return withOpened(root, async ({ db, project }) => {
          const artifact = await getArtifactByKind(db, project.id, "prd");
          if (!artifact) throw new EkaError("NOT_FOUND", "No PRD artifact exists yet.");
          return { digest: extractPrdDigest(artifact.content) };
        });
      case "list_tasks":
        return withOpened(root, async ({ db, project }) => ({
          tasks: await listTasks(db, project.id),
        }));
      case "get_task": {
        const taskId = stringArg(args, "taskId", true);
        return withOpened(root, async ({ db, project }) => {
          const task = await getTaskById(db, taskId);
          if (!task) throw new EkaError("NOT_FOUND", `Task ${taskId} not found.`);
          if (task.projectId !== project.id) {
            throw new EkaError("NOT_FOUND", `Task ${taskId} was not found in this project.`);
          }
          return { task };
        });
      }
      case "get_run": {
        const runId = stringArg(args, "runId", true);
        return withOpened(root, async ({ db, project }) => {
          const run = await getRunById(db, runId);
          if (!run) throw new EkaError("NOT_FOUND", `Run ${runId} not found.`);
          const task = await getTaskById(db, run.taskId);
          if (!task || task.projectId !== project.id) {
            throw new EkaError("NOT_FOUND", `Run ${runId} was not found in this project.`);
          }
          return { run };
        });
      }
      case "get_run_events": {
        const runId = stringArg(args, "runId", true);
        const afterSeq = numberArg(args, "afterSeq");
        return withOpened(root, async ({ db, project }) => {
          const run = await getRunById(db, runId);
          if (!run) throw new EkaError("NOT_FOUND", `Run ${runId} not found.`);
          const task = await getTaskById(db, run.taskId);
          if (!task || task.projectId !== project.id) {
            throw new EkaError("NOT_FOUND", `Run ${runId} was not found in this project.`);
          }
          return { events: await listRunEvents(db, runId, afterSeq) };
        });
      }
      case "generate_plan": {
        const mode = stringArg(args, "mode");
        if (mode !== undefined && mode !== "auto" && mode !== "custom") {
          throw new EkaError("VALIDATION_ERROR", "mode must be auto or custom");
        }
        const prompt = stringArg(args, "prompt");
        if (mode === "custom" && !prompt) {
          throw new EkaError("VALIDATION_ERROR", "Custom planning requires a prompt.");
        }
        const model = stringArg(args, "model");
        const longForm = booleanArg(args, "longForm");
        const regenerate = booleanArg(args, "regenerate");
        return withOpened(root, async ({ db, rootPath }) => {
          const result = await planProject({
            projectRoot: rootPath,
            db,
            env: opts.env,
            homeDir: opts.homeDir,
            ...(mode !== undefined ? { mode } : {}),
            ...(prompt !== undefined ? { prompt } : {}),
            ...(model !== undefined ? { model } : {}),
            ...(longForm !== undefined ? { longForm } : {}),
            ...(regenerate !== undefined ? { regenerate } : {}),
            ...(opts.llmFactory ? { llmFactory: opts.llmFactory } : {}),
          });
          return {
            prd: result.artifacts.prd,
            stack: result.artifacts.stack,
            tasks: result.artifacts.tasks,
            taskCount: result.tasks.length,
            usage: result.usage,
          };
        });
      }
      case "run_task": {
        const taskId = stringArg(args, "taskId", true);
        const agent = stringArg(args, "agent") ?? "builtin";
        const model = stringArg(args, "model");
        const budgetTokens = numberArg(args, "budgetTokens");
        const opened = openSelected(root);
        try {
          return await startRun(opened, {
            taskId,
            agent,
            ...(model !== undefined ? { model } : {}),
            ...(budgetTokens !== undefined ? { budgetTokens } : {}),
          });
        } catch (error) {
          opened.dbHandle.close();
          throw error;
        }
      }
      case "rerun_task": {
        const taskId = stringArg(args, "taskId", true);
        const opened = openSelected(root);
        try {
          const db = opened.dbHandle.db;
          const planned = await planTaskRerun(db, taskId);
          if (planned.task.projectId !== opened.project.id) {
            throw new EkaError("NOT_FOUND", `Task ${taskId} was not found in this project.`);
          }
          return await startRun(opened, {
            taskId,
            agent: planned.previousRun.agent,
            ...(planned.previousRun.model !== null ? { model: planned.previousRun.model } : {}),
            parentRunId: planned.previousRun.id,
            attempt: planned.nextAttempt,
          });
        } catch (error) {
          opened.dbHandle.close();
          throw error;
        }
      }
      case "cancel_run": {
        const runId = stringArg(args, "runId", true);
        return cancelRun(root, runId);
      }
      default:
        throw new EkaError("NOT_FOUND", `Unknown tool: ${name}`);
    }
  }

  function listTools(): McpToolDefinition[] {
    return opts.readOnly ? INSPECT_TOOLS : [...INSPECT_TOOLS, ...ACTION_TOOLS];
  }

  return { listTools, callTool: handleTool };
}
