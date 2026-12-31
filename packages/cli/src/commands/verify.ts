import { existsSync } from "node:fs";
import {
  collectTaskChangedFiles,
  getTaskById,
  resolveVerificationCommands,
  runAndEvaluateVerification,
} from "@ekatools/core";
import { EkaError } from "@ekatools/shared";
import type { Command } from "commander";
import pc from "picocolors";
import { type CliContext, writeHuman, writeJson } from "../context";
import { openProjectContext } from "../project";

interface VerifyOptions {
  list?: boolean;
}

export function registerVerifyCommand(program: Command, ctx: CliContext): void {
  program
    .command("verify <taskId>")
    .description("Run the project's lint, typecheck, test, and build checks for a task")
    .option("--list", "List the resolved verification commands without running them")
    .action(async (taskId: string, opts: VerifyOptions) => {
      const opened = openProjectContext(ctx);
      try {
        const db = opened.project.dbHandle.db;
        const project = opened.project.project;
        const task = await getTaskById(db, taskId);
        if (!task || task.projectId !== project.id) {
          throw new EkaError("NOT_FOUND", `Task ${taskId} not found in this project`, {
            remediation: "List tasks with `eka task list` and use an existing task id.",
          });
        }
        const cwd =
          task.worktreePath && existsSync(task.worktreePath)
            ? task.worktreePath
            : opened.project.rootPath;

        const changedFiles = collectTaskChangedFiles(cwd, task);
        if (opts.list === true) {
          const commands = resolveVerificationCommands(cwd, opened.project.config, changedFiles);
          if (ctx.json) {
            writeJson(ctx, { taskId: task.id, cwd, commands });
          } else if (commands.length === 0) {
            writeHuman(ctx, "No verification commands configured or detected.");
          } else {
            for (const command of commands) {
              writeHuman(
                ctx,
                `${command.kind}: ${command.command} (timeout ${command.timeoutSeconds}s)`,
              );
            }
          }
          return;
        }

        const result = await runAndEvaluateVerification({
          db,
          projectId: project.id,
          task,
          config: opened.project.config,
          cwd,
          changedFiles,
        });

        if (ctx.json) {
          writeJson(ctx, result);
        } else {
          writeHuman(
            ctx,
            `${result.run.status === "passed" ? pc.green("✓") : pc.red("✗")} Verification for ${task.id}: ${result.run.status}${result.run.summary ? ` (${result.run.summary})` : ""}`,
          );
          for (const item of result.evidence) {
            const mark = item.status === "passed" ? pc.green("✓") : pc.red("✗");
            const summary = item.summary ? ` — ${item.summary}` : "";
            writeHuman(
              ctx,
              `  ${mark} ${item.kind} [${item.status}] ${item.command ?? ""}${summary}`,
            );
          }
          const passedChecks = result.checks.filter((check) => check.status === "passed").length;
          if (result.checks.length > 0) {
            writeHuman(ctx, `Checks: ${passedChecks}/${result.checks.length} passed`);
          }
          const dod = result.definitionOfDone;
          if (dod.unmet.length === 0) {
            writeHuman(ctx, `${pc.green("✓")} Definition of done met`);
          } else {
            writeHuman(ctx, `${pc.red("✗")} Definition of done unmet:`);
            for (const reason of dod.unmet) writeHuman(ctx, `  - ${reason}`);
          }
        }

        if (result.run.status === "failed") {
          throw new EkaError("RUN_EXIT", "verification failed", { exitCode: 1 });
        }
      } finally {
        opened.close();
      }
    });
}
