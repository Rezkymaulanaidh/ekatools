import { getTaskById, listRuns } from "@ekatools/core";
import { EkaError } from "@ekatools/shared";
import type { Command } from "commander";
import { type CliContext, writeHuman, writeJson } from "../context";
import { openProjectContext } from "../project";
import { formatRunsTable, type RunTableRow } from "../render/runs";

export interface RunsOptions {
  taskId?: string;
}

export function registerRunsCommand(program: Command, ctx: CliContext): void {
  program
    .command("runs [taskId]")
    .description("List runs, optionally filtered by task")
    .action(async (taskId: string | undefined, _opts: RunsOptions) => {
      const opened = openProjectContext(ctx);
      try {
        const db = opened.project.dbHandle.db;
        if (taskId !== undefined) {
          const task = await getTaskById(db, taskId);
          if (!task) {
            throw new EkaError("NOT_FOUND", `Task ${taskId} not found in this project`, {
              remediation: "List tasks with `eka task list` and use an existing task id.",
            });
          }
        }
        const runs = await listRuns(db, ...(taskId !== undefined ? [{ taskId }] : []));
        if (ctx.json) {
          writeJson(ctx, { runs });
        } else if (runs.length === 0) {
          writeHuman(ctx, "No runs yet. Start one with `eka build <taskId>`.");
        } else {
          const rows: RunTableRow[] = runs.map((run) => ({
            id: run.id,
            taskId: run.taskId,
            agent: run.agent,
            status: run.status,
            steps: run.steps,
            promptTokens: run.promptTokens,
            outputTokens: run.outputTokens,
            finishedAt: run.finishedAt,
          }));
          writeHuman(ctx, formatRunsTable(rows));
        }
      } finally {
        opened.close();
      }
    });
}
