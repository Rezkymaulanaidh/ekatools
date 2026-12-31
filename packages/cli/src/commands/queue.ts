import { enqueueApprovedTask, getMergeQueue, processMergeQueue } from "@ekatools/core";
import type { Command } from "commander";
import { type CliContext, writeHuman, writeJson } from "../context";
import { openProjectContext } from "../project";

interface QueueOptions {
  run?: boolean;
  strategy?: string;
}

export function registerQueueCommand(program: Command, ctx: CliContext): void {
  program
    .command("queue [taskId]")
    .description("List, enqueue, or process approved task merges in the merge queue")
    .option("--run", "Process queued merges in order")
    .option("--strategy <strategy>", "Merge strategy for enqueued tasks", "squash")
    .action(async (taskId: string | undefined, opts: QueueOptions) => {
      const opened = openProjectContext(ctx);
      try {
        const db = opened.project.dbHandle.db;
        const project = opened.project.project;
        if (opts.run === true) {
          if (taskId) {
            await enqueueApprovedTask({
              db,
              project,
              taskId,
              ...(opts.strategy !== undefined ? { strategy: opts.strategy } : {}),
            });
          }
          const result = await processMergeQueue({ db, project });
          if (ctx.json) {
            writeJson(ctx, result);
          } else if (result.processed.length === 0) {
            writeHuman(ctx, "Merge queue is empty.");
          } else {
            for (const item of result.processed) {
              writeHuman(
                ctx,
                `${item.status === "merged" ? "✓" : "✗"} ${item.taskId} [${item.status}]${item.error ? ` — ${item.error}` : ""}`,
              );
            }
          }
          return;
        }
        if (taskId) {
          const item = await enqueueApprovedTask({
            db,
            project,
            taskId,
            ...(opts.strategy !== undefined ? { strategy: opts.strategy } : {}),
          });
          if (ctx.json) {
            writeJson(ctx, item);
          } else {
            writeHuman(
              ctx,
              `Queued ${item.taskId} at position ${item.position} (${item.strategy})`,
            );
          }
          return;
        }
        const items = await getMergeQueue(db, project.id);
        if (ctx.json) {
          writeJson(ctx, items);
        } else if (items.length === 0) {
          writeHuman(ctx, "Merge queue is empty.");
        } else {
          for (const item of items) {
            writeHuman(
              ctx,
              `${item.position}. ${item.taskId} [${item.status}] ${item.strategy}${item.error ? ` — ${item.error}` : ""}`,
            );
          }
        }
      } finally {
        opened.close();
      }
    });
}
