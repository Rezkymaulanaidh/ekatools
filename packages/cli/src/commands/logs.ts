import { getRunById, listRunEvents } from "@ekatools/core";
import { EkaError, type RunEvent } from "@ekatools/shared";
import type { Command } from "commander";
import pc from "picocolors";
import { type CliContext, writeHuman, writeJson } from "../context";
import { openProjectContext } from "../project";
import { stepLine } from "./build";

export interface LogsOptions {
  follow?: boolean;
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

export function registerLogsCommand(program: Command, ctx: CliContext): void {
  program
    .command("logs <runId>")
    .description("Print or stream the persisted events for a run")
    .option("--follow", "keep streaming until the run finishes", false)
    .action(async (runId: string, _opts: LogsOptions) => {
      const opened = openProjectContext(ctx);
      try {
        const db = opened.project.dbHandle.db;
        const run = await getRunById(db, runId);
        if (!run) {
          throw new EkaError("NOT_FOUND", `Run ${runId} not found`, {
            remediation: "List runs with `eka runs` and use an existing run id.",
          });
        }
        const events = await listRunEvents(db, runId);
        if (ctx.json) {
          for (const record of events) {
            writeJson(ctx, record.event);
          }
        } else {
          writeHuman(ctx, formatLogsHuman(events.map((record) => record.event)));
        }
      } finally {
        opened.close();
      }
    });
}
