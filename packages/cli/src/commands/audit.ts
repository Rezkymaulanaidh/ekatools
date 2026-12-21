import { getTaskById, listAuditEvents } from "@ekatools/core";
import { EkaError } from "@ekatools/shared";
import type { Command } from "commander";
import pc from "picocolors";
import { type CliContext, writeHuman, writeJson } from "../context";
import { openProjectContext } from "../project";

function resolveTaskId(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new EkaError("VALIDATION_ERROR", "task id is required", {});
  }
  return trimmed;
}

export function registerAuditCommand(program: Command, ctx: CliContext): void {
  program
    .command("audit <taskId>")
    .description("Show the chronological audit trail for a task")
    .action(async (taskId: string) => {
      const opened = openProjectContext(ctx);
      try {
        const id = resolveTaskId(taskId);
        const db = opened.project.dbHandle.db;
        const project = opened.project.project;
        const task = await getTaskById(db, id);
        if (!task || task.projectId !== project.id) {
          throw new EkaError("NOT_FOUND", `Task ${id} not found in this project`, {
            remediation: "List tasks with `eka task list` and use an existing task id.",
          });
        }
        const events = await listAuditEvents(db, project.id, id);
        if (ctx.json) {
          writeJson(ctx, { events });
          return;
        }
        if (events.length === 0) {
          writeHuman(ctx, `No audit events for ${id}`);
          return;
        }
        const lines = [`Audit trail for ${id} (${events.length} events)`];
        for (const event of events) {
          lines.push(`${pc.dim(event.createdAt)} ${event.type} ${JSON.stringify(event.payload)}`);
        }
        writeHuman(ctx, lines.join("\n"));
      } finally {
        opened.close();
      }
    });
}
