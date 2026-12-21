import { cleanMergedWorktrees, recoverTaskWorktree, startTaskWorktree } from "@ekatools/core";
import { EkaError } from "@ekatools/shared";
import type { Command } from "commander";
import { type CliContext, writeHuman, writeJson } from "../context";
import { openProjectContext } from "../project";
import { formatStartTaskHuman } from "../render/workspace";

interface TaskStartOptions {
  base?: string;
}

function resolveTaskId(value: string | undefined): string {
  if (value === undefined || value.trim().length === 0) {
    throw new EkaError("VALIDATION_ERROR", "task id is required", {});
  }
  return value.trim();
}

export function registerTaskCommand(program: Command, ctx: CliContext): void {
  const task = program.command("task").description("Start, clean and recover task worktrees");

  task
    .command("start <taskId>")
    .description("Create an isolated worktree and branch for a task")
    .option("--base <ref>", "explicit base ref to branch from")
    .action(async (taskId: string, opts: TaskStartOptions) => {
      const opened = openProjectContext(ctx);
      try {
        const { getTaskById } = await import("@ekatools/core");
        const stored = await getTaskById(opened.project.dbHandle.db, resolveTaskId(taskId));
        if (!stored || stored.projectId !== opened.project.project.id) {
          throw new EkaError("NOT_FOUND", `Task ${taskId} not found in this project`, {
            remediation: "List tasks with `eka task list` and use an existing task id.",
          });
        }
        const result = await startTaskWorktree({
          db: opened.project.dbHandle.db,
          project: opened.project.project,
          task: stored,
          ...(opts.base !== undefined ? { base: opts.base } : {}),
        });
        if (ctx.json) {
          writeJson(ctx, {
            task: result.task,
            worktree: result.worktree,
            warnings: result.warnings,
          });
        } else {
          writeHuman(ctx, formatStartTaskHuman(result.task.id, result.worktree, result.warnings));
        }
      } finally {
        opened.close();
      }
    });

  task
    .command("clean")
    .description("Remove worktrees and branches of completed tasks (never forced)")
    .action(async () => {
      const opened = openProjectContext(ctx);
      try {
        const result = await cleanMergedWorktrees({
          db: opened.project.dbHandle.db,
          project: opened.project.project,
        });
        if (ctx.json) {
          writeJson(ctx, result);
        } else {
          const lines = ["✓ Cleaned merged worktrees"];
          for (const id of result.cleaned) {
            lines.push(`  cleaned ${id}`);
          }
          for (const skip of result.skipped) {
            lines.push(`  skipped ${skip.taskId}: ${skip.reason}`);
          }
          writeHuman(ctx, lines.join("\n"));
        }
      } finally {
        opened.close();
      }
    });

  task
    .command("recover <taskId>")
    .description("Re-attach a missing worktree using the task branch")
    .action(async (taskId: string) => {
      const opened = openProjectContext(ctx);
      try {
        const { getTaskById } = await import("@ekatools/core");
        const stored = await getTaskById(opened.project.dbHandle.db, resolveTaskId(taskId));
        if (!stored || stored.projectId !== opened.project.project.id) {
          throw new EkaError("NOT_FOUND", `Task ${taskId} not found in this project`, {
            remediation: "List tasks with `eka task list` and use an existing task id.",
          });
        }
        const result = await recoverTaskWorktree({
          db: opened.project.dbHandle.db,
          project: opened.project.project,
          task: stored,
        });
        if (ctx.json) {
          writeJson(ctx, {
            taskId: result.task.id,
            recovered: result.recovered,
            worktreePath: result.worktreePath,
          });
        } else {
          writeHuman(
            ctx,
            result.recovered
              ? `✓ Recovered worktree for ${result.task.id} at ${result.worktreePath}`
              : `Worktree for ${result.task.id} already present at ${result.worktreePath}`,
          );
        }
      } finally {
        opened.close();
      }
    });
}
