import {
  appendRunEvent,
  createRun,
  getTaskById,
  listRunEvents,
  listTasks,
  progressSummary,
  updateRunStatus,
} from "@ekatools/core";
import { EkaError, type RunEvent, startRunRequestSchema } from "@ekatools/shared";
import type { Command } from "commander";
import pc from "picocolors";
import { type CliContext, writeHuman, writeJson } from "../context";
import { ApiClient } from "../lib/api";
import { resolveDaemonTarget } from "../lib/daemon";
import { SseParser } from "../lib/sse";
import { openProjectContext } from "../project";
import { formatRunEventHuman, runExitCode } from "../render/runs";

export interface BuildOptions {
  agent?: string;
  model?: string;
  budget?: string;
  follow?: boolean;
  all?: boolean;
  yes?: boolean;
}

function parseBudget(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw)) {
    throw new EkaError("VALIDATION_ERROR", `Invalid budget "${raw}"`, {
      remediation: "Use a positive integer number of tokens, e.g. --budget 200000.",
    });
  }
  const value = Number.parseInt(raw, 10);
  if (value <= 0) {
    throw new EkaError("VALIDATION_ERROR", "budget must be a positive integer", {});
  }
  return value;
}

export function requireApiClient(ctx: CliContext): ApiClient {
  const target = resolveDaemonTarget(ctx.io.env);
  if (target === null) {
    throw new EkaError("DAEMON_NOT_RUNNING", "No local studio daemon is running", {
      remediation:
        "Start it with `eka open`, then set EKA_DAEMON_URL and EKA_SESSION_TOKEN for scripted use.",
    });
  }
  return new ApiClient({
    baseUrl: target.baseUrl,
    token: target.token,
    csrfToken: target.csrfToken,
    ...(ctx.io.fetchImpl ? { fetchImpl: ctx.io.fetchImpl } : {}),
  });
}

export async function followRunEvents(
  ctx: CliContext,
  client: ApiClient,
  runId: string,
): Promise<number> {
  const response = await client.streamEvents(runId);
  if (!response.ok || response.body === null) {
    throw new EkaError(
      "STREAM_FAILED",
      `Run event stream failed with status ${response.status}`,
      {},
    );
  }
  const parser = new SseParser();
  const decoder = new TextDecoder();
  const reader = response.body.getReader();
  let exitCode = 0;
  let finished = false;
  const handleFrame = (frame: { data: string }): void => {
    let event: RunEvent;
    try {
      event = JSON.parse(frame.data) as RunEvent;
    } catch {
      return;
    }
    if (ctx.json) {
      writeJson(ctx, event);
    } else {
      const line = formatRunEventHuman(event);
      if (line !== null) writeHuman(ctx, pc.dim(line));
    }
    if (event.type === "run.finished") {
      exitCode = 0;
      finished = true;
    } else if (event.type === "run.failed" || event.type === "run.cancelled") {
      exitCode = 1;
      finished = true;
    }
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    for (const frame of parser.push(decoder.decode(value, { stream: true }))) {
      handleFrame(frame);
    }
    if (finished) {
      await reader.cancel().catch(() => {});
      break;
    }
  }
  const tail = parser.end();
  if (tail !== null) handleFrame(tail);
  return exitCode;
}

export function registerBuildCommand(program: Command, ctx: CliContext): void {
  program
    .command("build [taskId]")
    .description("Start an agent run for a task and stream its events")
    .option("--agent <id>", "agent adapter id (default from project config)")
    .option("--model <model>", "model id, e.g. openai/gpt-4.1")
    .option("--budget <n>", "token budget for the run")
    .option("--follow", "stream run events until the run finishes (default in a TTY)")
    .option("--all", "run all ready tasks sequentially", false)
    .option("--yes", "skip the confirmation prompt for --all", false)
    .action(async (taskId: string | undefined, opts: BuildOptions) => {
      const opened = openProjectContext(ctx);
      try {
        const db = opened.project.dbHandle.db;
        const projectId = opened.project.project.id;
        const budget = parseBudget(opts.budget);
        const request = startRunRequestSchema.parse({
          ...(opts.agent !== undefined ? { agent: opts.agent } : {}),
          ...(opts.model !== undefined ? { model: opts.model } : {}),
          ...(budget !== undefined ? { budgetTokens: budget } : {}),
        });

        if (opts.all === true && taskId !== undefined) {
          throw new EkaError("VALIDATION_ERROR", "--all cannot be combined with a task id", {
            details: { field: "taskId" },
            remediation: "Run `eka build --all` or `eka build <taskId>`, not both.",
          });
        }

        let taskIds: string[];
        if (opts.all === true) {
          const tasks = await listTasks(db, projectId);
          const ready = progressSummary(tasks);
          taskIds = tasks
            .filter((task) => task.status === "ready")
            .sort((a, b) =>
              a.priority === b.priority
                ? a.id < b.id
                  ? -1
                  : a.id > b.id
                    ? 1
                    : 0
                : a.priority - b.priority,
            )
            .map((task) => task.id);
          if (taskIds.length === 0) {
            throw new EkaError("NOT_FOUND", "No ready tasks to build", {
              details: { ready: ready.ready },
              remediation:
                "Promote tasks with `eka board` or start one explicitly with `eka build <taskId>`.",
            });
          }
          if (opts.yes !== true) {
            if (!process.stdin.isTTY) {
              throw new EkaError(
                "CONFIRMATION_REQUIRED",
                `About to run ${taskIds.length} ready task(s) sequentially; pass --yes to confirm non-interactively`,
                { remediation: "Re-run with --yes after checking `eka board`." },
              );
            }
            const { createInterface } = await import("node:readline/promises");
            const rl = createInterface({ input: process.stdin });
            let accepted = false;
            try {
              const answer = await rl.question(
                `Run ${taskIds.length} ready task(s) sequentially? [y/N] `,
              );
              accepted = answer.trim().toLowerCase() === "y";
            } finally {
              rl.close();
            }
            if (!accepted) {
              throw new EkaError("RUN_CANCELLED", "Build cancelled", { exitCode: 3 });
            }
          }
        } else if (taskId === undefined) {
          const tasks = await listTasks(db, projectId);
          const next = progressSummary(tasks).nextTask;
          if (!next) {
            throw new EkaError("NOT_FOUND", "No ready task to build", {
              remediation: "List tasks with `eka board` or pass a task id explicitly.",
            });
          }
          taskIds = [next.id];
        } else {
          const task = await getTaskById(db, taskId);
          if (!task || task.projectId !== projectId) {
            throw new EkaError("NOT_FOUND", `Task ${taskId} not found in this project`, {
              remediation: "List tasks with `eka task list` and use an existing task id.",
            });
          }
          taskIds = [taskId];
        }

        const client = ctx.io.runStarter ? undefined : requireApiClient(ctx);
        let exitCode = 0;
        for (const currentTaskId of taskIds) {
          if (opts.all === true && !ctx.json) {
            writeHuman(ctx, pc.bold(`▶ Building ${currentTaskId}`));
          }
          let runId: string;
          let localExit: number | undefined;
          if (client !== undefined) {
            runId = (await client.startRun(currentTaskId, request)).runId;
          } else {
            const local = await runLocal(ctx, currentTaskId, request, db);
            runId = local.runId;
            localExit = local.exitCode;
          }
          if (!(opts.all === true && ctx.json)) {
            if (ctx.json && client !== undefined) {
              writeJson(ctx, {
                runId,
                taskId: currentTaskId,
                status: "running",
                eventsUrl: `/api/runs/${runId}/events`,
              });
            } else if (!ctx.json) {
              writeHuman(
                ctx,
                `${pc.green("✓")} Run ${runId} started (running) — events: /api/runs/${runId}/events`,
              );
            }
          }
          let currentExit: number;
          if (client === undefined) {
            currentExit = await followLocalEvents(ctx, db, runId);
            if (localExit !== undefined && localExit !== 0) currentExit = localExit;
          } else {
            currentExit = await followRunEvents(ctx, client, runId);
          }
          if (currentExit !== 0) {
            exitCode = currentExit;
            break;
          }
        }
        throw new EkaError("RUN_EXIT", "run finished", { exitCode });
      } finally {
        opened.close();
      }
    });
}

export { runExitCode };

async function runLocal(
  ctx: CliContext,
  taskId: string,
  request: { agent?: string; model?: string; budgetTokens?: number },
  db: Parameters<typeof createRun>[0],
): Promise<{ runId: string; exitCode: number }> {
  const starter = ctx.io.runStarter;
  if (starter === undefined) {
    throw new EkaError("DAEMON_NOT_RUNNING", "No local studio daemon is running", {
      remediation:
        "Start it with `eka open`, then set EKA_DAEMON_URL and EKA_SESSION_TOKEN for scripted use.",
    });
  }
  const run = await createRun(db, {
    taskId,
    agent: request.agent ?? "builtin",
    ...(request.model !== undefined ? { model: request.model } : {}),
  });
  await updateRunStatus(db, run.id, { status: "running" });
  const controller = new AbortController();
  let persistChain = Promise.resolve();
  const result = await starter({
    taskId,
    runId: run.id,
    ...(request.agent !== undefined ? { agent: request.agent } : {}),
    ...(request.model !== undefined ? { model: request.model } : {}),
    ...(request.budgetTokens !== undefined ? { budgetTokens: request.budgetTokens } : {}),
    signal: controller.signal,
    emit: (event: RunEvent) => {
      persistChain = persistChain
        .then(() => appendRunEvent(db, run.id, event))
        .catch(() => undefined);
    },
  });
  await persistChain;
  await updateRunStatus(db, run.id, {
    status:
      result.status === "succeeded"
        ? "succeeded"
        : result.status === "failed"
          ? "failed"
          : "cancelled",
    exitCode: result.exitCode,
    finishedAt: new Date().toISOString(),
  });
  return {
    runId: run.id,
    exitCode: result.status === "failed" ? (result.exitCode === 0 ? 1 : result.exitCode) : 0,
  };
}

async function followLocalEvents(
  ctx: CliContext,
  db: Parameters<typeof createRun>[0],
  runId: string,
): Promise<number> {
  const events = await listRunEvents(db, runId);
  let exitCode = 0;
  for (const record of events) {
    const event = record.event;
    if (ctx.json) {
      writeJson(ctx, event);
    } else {
      const line = stepLine(event) ?? formatRunEventHuman(event);
      if (line !== null) writeHuman(ctx, pc.dim(line));
    }
    if (event.type === "run.failed" || event.type === "run.cancelled") exitCode = 1;
  }
  return exitCode;
}

export function stepLine(event: RunEvent): string | null {
  if (event.type === "tool.call") return `step ${event.seq} call ${event.tool}`;
  if (event.type === "tool.result") return `step ${event.seq} ${event.tool} ${event.summary}`;
  if (event.type === "tool.denied")
    return `step ${event.seq} denied ${event.tool}: ${event.reason}`;
  return null;
}
