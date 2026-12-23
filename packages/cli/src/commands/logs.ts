import { getRunById, getTaskById, listRunEvents, listRuns } from "@ekatools/core";
import { EkaError, type RunEvent } from "@ekatools/shared";
import type { Command } from "commander";
import pc from "picocolors";
import { type CliContext, writeHuman, writeJson } from "../context";
import { openProjectContext } from "../project";
import { stepLine } from "./build";

export interface LogsOptions {
  follow?: boolean;
}

const TERMINAL_EVENT_TYPES = new Set(["run.finished", "run.failed", "run.cancelled"]);
const TERMINAL_RUN_STATUSES = new Set(["succeeded", "failed", "cancelled", "interrupted"]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function formatLogsHuman(events: RunEvent[]): string {
  const lines: string[] = [];
  for (const event of events) {
    const step = stepLine(event);
    if (step !== null) {
      lines.push(pc.dim(step));
    } else if (event.type === "run.started") {
      lines.push(`agent ${event.agent}`);
    } else if (event.type === "agent.message") {
      lines.push(pc.dim(event.text));
    } else if (event.type === "usage.updated") {
      lines.push(pc.dim(`usage ${event.prompt} in / ${event.output} out`));
    } else if (event.type === "budget.warning") {
      lines.push(pc.yellow(`budget warning ${event.used}/${event.limit}`));
    } else if (event.type === "run.finished") {
      lines.push(`✓ Run finished ${event.status} — ${event.summary}`);
    } else if (event.type === "run.failed") {
      lines.push(pc.red(`✗ Run failed — ${event.error}`));
    } else if (event.type === "run.cancelled") {
      lines.push(pc.yellow("Run cancelled"));
    } else if (event.type === "command.output") {
      lines.push(pc.dim(`[${event.stream}] ${event.chunk}`));
    }
  }
  return lines.length > 0 ? lines.join("\n") : "No events recorded yet.";
}

async function resolveRunId(
  db: Parameters<typeof getRunById>[0],
  id: string,
): Promise<{ runId: string; taskId: string }> {
  const run = await getRunById(db, id);
  if (run) return { runId: run.id, taskId: run.taskId };
  const task = await getTaskById(db, id);
  if (task) {
    const runs = await listRuns(db, { taskId: task.id });
    const latest = runs
      .slice()
      .sort((a, b) =>
        a.createdAt === b.createdAt
          ? a.id < b.id
            ? -1
            : a.id > b.id
              ? 1
              : 0
          : a.createdAt < b.createdAt
            ? 1
            : -1,
      )[0];
    if (latest) return { runId: latest.id, taskId: latest.taskId };
    throw new EkaError("NOT_FOUND", `Task ${id} has no runs yet`, {
      remediation: `Start one with \`eka build ${id}\`, or pass a run id.`,
    });
  }
  throw new EkaError("NOT_FOUND", `Run or task ${id} not found`, {
    remediation: "List runs with `eka runs` and use an existing run id or task id.",
  });
}

export function registerLogsCommand(program: Command, ctx: CliContext): void {
  program
    .command("logs <taskOrRunId>")
    .description("Print or stream the persisted events for a run or task")
    .option("--follow", "keep streaming until the run finishes", false)
    .action(async (targetId: string, opts: LogsOptions) => {
      const opened = openProjectContext(ctx);
      try {
        const db = opened.project.dbHandle.db;
        const { runId } = await resolveRunId(db, targetId);
        let lastSeq = 0;
        let finished = false;
        for (;;) {
          const events = await listRunEvents(db, runId, lastSeq);
          const fresh: RunEvent[] = [];
          for (const record of events) {
            if (record.seq <= lastSeq) continue;
            lastSeq = record.seq;
            fresh.push(record.event);
            if (TERMINAL_EVENT_TYPES.has(record.event.type)) finished = true;
          }
          if (fresh.length > 0) {
            if (ctx.json) {
              for (const event of fresh) writeJson(ctx, event);
            } else {
              writeHuman(ctx, formatLogsHuman(fresh));
            }
          } else if (!opts.follow && lastSeq === 0) {
            writeHuman(ctx, formatLogsHuman([]));
          }
          const run = await getRunById(db, runId);
          if (!opts.follow || finished || !run || TERMINAL_RUN_STATUSES.has(run.status)) {
            break;
          }
          await sleep(200);
        }
      } finally {
        opened.close();
      }
    });
}
