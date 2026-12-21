import { buildTaskBoard } from "@ekatools/core";
import type { TaskStatus } from "@ekatools/shared";
import type { Command } from "commander";
import pc from "picocolors";
import { type CliContext, writeHuman, writeJson } from "../context";
import { openProjectContext } from "../project";

const STATUS_ORDER: TaskStatus[] = [
  "blocked",
  "ready",
  "running",
  "review",
  "changes",
  "done",
  "failed",
  "cancelled",
  "backlog",
];

export function registerBoardCommand(program: Command, ctx: CliContext): void {
  program
    .command("board")
    .description("Show the task board with statuses, dependencies and progress")
    .action(async () => {
      const opened = openProjectContext(ctx);
      try {
        const board = await buildTaskBoard(opened.project.dbHandle.db, opened.project.project.id);
        if (ctx.json) {
          writeJson(ctx, board);
          return;
        }
        const lines = [
          `Board ${board.projectId}`,
          `Progress: ${board.progress.done}/${board.progress.total} (${board.progress.percent}%)`,
        ];
        const countParts = STATUS_ORDER.filter((status) => board.counts[status] > 0).map(
          (status) => `${status} ${board.counts[status]}`,
        );
        if (countParts.length > 0) {
          lines.push(countParts.join(", "));
        }
        lines.push("");
        for (const status of STATUS_ORDER) {
          const group = board.tasks.filter((task) => task.boardStatus === status);
          if (group.length === 0) continue;
          lines.push(pc.bold(`${status} (${group.length})`));
          for (const task of group) {
            const markers: string[] = [];
            if (task.blockedBy.length > 0) {
              markers.push(
                `blocked by ${task.blockedBy.map((blocker) => `${blocker.id} (${blocker.title})`).join(", ")}`,
              );
            }
            if (task.branch) {
              markers.push(task.branch);
            }
            const suffix = markers.length > 0 ? ` — ${markers.join("; ")}` : "";
            lines.push(`  ${task.id} ${task.title}${suffix}`);
          }
          lines.push("");
        }
        writeHuman(ctx, lines.join("\n").trimEnd());
      } finally {
        opened.close();
      }
    });
}
