import { getTaskById, listRuns } from "@ekatools/core";
import { EkaError } from "@ekatools/shared";
import type { Command } from "commander";
import { type CliContext, writeHuman, writeJson } from "../context";
import { openProjectContext } from "../project";

interface RunsOptions {
  taskId?: string;
}

export function formatRunsHuman(
  runs: Array<{ id: string; taskId: string; status: string; agent: string; createdAt: string }>,
): string {
  if (runs.length === 0) return "No runs recorded yet.";
  return runs
    .map((run) => `${run.id}  ${run.taskId}  ${run.status}  ${run.agent}  ${run.createdAt}`)
    .join("\n");
}

export function registerRunsCommand(program: Command, ctx: CliContext): void {
  program
    .command("runs [taskId]")
    .description("List runs, optionally filtered by task")
    .action(async (taskId: string | undefined) => {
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
        } else {
          writeHuman(ctx, formatRunsHuman(runs));
        }
      } finally {
        opened.close();
      }
    });
}
