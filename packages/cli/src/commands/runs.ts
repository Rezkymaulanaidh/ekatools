import { compareTaskModelRuns, getTaskById, listRuns } from "@ekatools/core";
import { EkaError } from "@ekatools/shared";
import type { Command } from "commander";
import { type CliContext, writeHuman, writeJson } from "../context";
import { openProjectContext } from "../project";
import { formatRunsTable, type RunTableRow } from "../render/runs";

export interface RunsOptions {
  taskId?: string;
}

export function registerRunsCommand(program: Command, ctx: CliContext): void {
  const runsCommand = program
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

  runsCommand
    .command("compare <taskId>")
    .description("Compare run cost, speed, and reliability across models for a task")
    .action(async (taskId: string) => {
      const opened = openProjectContext(ctx);
      try {
        const comparison = await compareTaskModelRuns(opened.project.dbHandle.db, taskId);
        if (ctx.json) {
          writeJson(ctx, comparison);
        } else {
          const lines = [`Model runs for ${comparison.taskId}`];
          for (const model of comparison.models) {
            const fastest =
              model.fastestDurationMs !== null ? `${model.fastestDurationMs}ms` : "n/a";
            lines.push(
              `  ${model.model}: runs=${model.runs} success=${model.succeeded}/${model.runs} cost=$${model.totalCostUsd.toFixed(4)} fastest=${fastest}`,
            );
          }
          lines.push(
            `Winners: fastest=${comparison.winners.fastestModel ?? "n/a"}, cheapest=${comparison.winners.cheapestModel ?? "n/a"}, most reliable=${comparison.winners.mostReliableModel ?? "n/a"}`,
          );
          writeHuman(ctx, lines.join("\n"));
        }
      } finally {
        opened.close();
      }
    });
}
