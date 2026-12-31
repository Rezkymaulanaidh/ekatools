import { createCheckpoint, getTaskById, listCheckpoints, restoreCheckpoint } from "@ekatools/core";
import { EkaError } from "@ekatools/shared";
import type { Command } from "commander";
import { type CliContext, writeHuman, writeJson } from "../context";
import { openProjectContext } from "../project";

interface CheckpointCreateOptions {
  label?: string;
  task?: string;
  run?: string;
  ref?: string;
}

interface CheckpointListOptions {
  task?: string;
}

interface CheckpointRestoreOptions {
  confirm?: boolean;
  force?: boolean;
}

export function registerCheckpointCommand(program: Command, ctx: CliContext): void {
  const checkpoint = program
    .command("checkpoint")
    .description("Create, list, and restore git checkpoints");

  checkpoint
    .command("create")
    .description("Record a git checkpoint for the project or a task worktree")
    .option("--label <label>", "human-readable checkpoint label")
    .option("--task <taskId>", "capture the task worktree instead of the project root")
    .option("--run <runId>", "associate the checkpoint with a run")
    .option("--ref <ref>", "git ref to resolve", "HEAD")
    .action(async (opts: CheckpointCreateOptions) => {
      const opened = openProjectContext(ctx);
      try {
        const created = await createCheckpoint({
          db: opened.project.dbHandle.db,
          project: opened.project.project,
          ...(opts.task !== undefined ? { taskId: opts.task } : {}),
          ...(opts.run !== undefined ? { runId: opts.run } : {}),
          label: opts.label ?? "manual checkpoint",
          ...(opts.ref !== undefined ? { ref: opts.ref } : {}),
        });
        if (ctx.json) {
          writeJson(ctx, created);
        } else {
          writeHuman(
            ctx,
            `✓ Created checkpoint ${created.id} (${created.label}) at ${created.ref}`,
          );
        }
      } finally {
        opened.close();
      }
    });

  checkpoint
    .command("list")
    .description("List saved checkpoints")
    .option("--task <taskId>", "filter checkpoints by task")
    .action(async (opts: CheckpointListOptions) => {
      const opened = openProjectContext(ctx);
      try {
        if (opts.task !== undefined) {
          const task = await getTaskById(opened.project.dbHandle.db, opts.task);
          if (!task || task.projectId !== opened.project.project.id) {
            throw new EkaError("NOT_FOUND", `Task ${opts.task} not found in this project`, {
              remediation: "List tasks with `eka task list` and use an existing task id.",
            });
          }
        }
        const checkpoints = await listCheckpoints(
          opened.project.dbHandle.db,
          opened.project.project,
          opts.task,
        );
        if (ctx.json) {
          writeJson(ctx, { checkpoints });
        } else if (checkpoints.length === 0) {
          writeHuman(ctx, "No checkpoints saved.");
        } else {
          writeHuman(
            ctx,
            checkpoints
              .map(
                (item) =>
                  `${item.id}  ${item.label}  ${item.ref.slice(0, 12)}  ${item.taskId ?? "-"}  ${item.createdAt}`,
              )
              .join("\n"),
          );
        }
      } finally {
        opened.close();
      }
    });

  checkpoint
    .command("restore <checkpointId>")
    .description("Reset a worktree to a saved checkpoint (destructive)")
    .option("--confirm", "confirm the destructive reset", false)
    .option("--force", "discard uncommitted changes in the worktree", false)
    .action(async (checkpointId: string, opts: CheckpointRestoreOptions) => {
      const opened = openProjectContext(ctx);
      try {
        const result = await restoreCheckpoint({
          db: opened.project.dbHandle.db,
          project: opened.project.project,
          checkpointId,
          confirm: opts.confirm === true,
          ...(opts.force === true ? { force: true } : {}),
        });
        if (ctx.json) {
          writeJson(ctx, result);
        } else {
          writeHuman(ctx, `✓ Restored ${result.location} to ${result.headSha.slice(0, 12)}`);
        }
      } finally {
        opened.close();
      }
    });
}
