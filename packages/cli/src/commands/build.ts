import { getRunById } from "@ekatools/core";
import { EkaError, startRunRequestSchema } from "@ekatools/shared";
import type { Command } from "commander";
import type { RunEvent } from "@ekatools/shared";
import { ApiClient, type StartRunResponse } from "../lib/api";
import { resolveDaemonTarget } from "../lib/daemon";
import { SseParser } from "../lib/sse";
import { openProjectContext } from "../project";
import { formatRunEventHuman, runExitCode } from "../render/runs";
import { type CliContext, writeHuman, writeJson } from "../context";

export interface BuildOptions {
  agent?: string;
  model?: string;
  budget?: string;
  follow?: boolean;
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

export function registerBuildCommand(program: Command, ctx: CliContext): void {
  program
    .command("build <taskId>")
    .description("Start an agent run for a task and stream its events")
    .option("--agent <id>", "agent adapter id (default from project config)")
    .option("--model <model>", "model id, e.g. openai/gpt-4.1")
    .option("--budget <n>", "token budget for the run")
    .option("--follow", "stream run events until the run finishes (default in a TTY)")
    .action(async (taskId: string, opts: BuildOptions) => {
      const opened = openProjectContext(ctx);
      try {
        const db = opened.project.dbHandle.db;
        const task = await getRunById(db, "");
        void task;
        const request = startRunRequestSchema.parse({
          ...(opts.agent !== undefined ? { agent: opts.agent } : {}),
          ...(opts.model !== undefined ? { model: opts.model } : {}),
          ...(parseBudget(opts.budget) !== undefined
            ? { budgetTokens: parseBudget(opts.budget) }
            : {}),
        });
        const client = requireApiClient(ctx);
        const started: StartRunResponse = await client.startRun(taskId, request);
        if (ctx.json) {
          writeJson(ctx, started);
        } else {
          writeHuman(
            ctx,
            `✓ Run ${started.runId} started (${started.status}) — events: ${started.eventsUrl}`,
          );
        }
        const shouldFollow = opts.follow === true || (opts.follow === undefined && process.stdout.isTTY === true);
        if (!shouldFollow) return;
        const exitCode = await followRunEvents(ctx, client, started.runId);
        throw new EkaError("RUN_EXIT", "run finished", { exitCode });
      } finally {
        opened.close();
      }
    });
}

export function requireApiClient(ctx: CliContext): ApiClient {
  const target = resolveDaemonTarget(ctx.io.env);
  if (target === null) {
    throw new EkaError("DAEMON_NOT_RUNNING", "No local studio daemon is running", {
      remediation: "Start it with `eka open`, then retry with EKA_DAEMON_URL and EKA_SESSION_TOKEN set.",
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
    throw new EkaError("STREAM_FAILED", `Run event stream failed with status ${response.status}`, {});
  }
  const parser = new SseParser();
  const decoder = new TextDecoder();
  const reader = response.body.getReader();
  let exitCode = 0;
  let finished = false;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    const chunk = decoder.decode(value, { stream: true });
    const frames = parser.push(chunk);
    for (const frame of frames) {
      let event: RunEvent;
      try {
        event = JSON.parse(frame.data) as RunEvent;
      } catch {
        continue;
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
    }
    if (finished) {
      await reader.cancel().catch(() => {});
      break;
    }
  }
  const tail = parser.end();
  if (tail !== null) {
    const event = JSON.parse(tail.data) as RunEvent;
    if (ctx.json) writeJson(ctx, event);
    if (event.type === "run.failed" || event.type === "run.cancelled") exitCode = 1;
  }
  return exitCode;
}
