import { planProject } from "@ekatools/core";
import type { Command } from "commander";
import pc from "picocolors";
import type { CliContext } from "../context";
import { writeHuman, writeJson } from "../context";
import { formatPlanHuman } from "../render/output";

interface PlanCommandOptions {
  model?: string;
  regenerate?: boolean;
  idea?: string;
}

export function registerPlanCommand(program: Command, ctx: CliContext): void {
  program
    .command("plan")
    .description("Generate PRD, stack, and tasks for the project")
    .option("--model <provider/model>", "override the planner model")
    .option("--regenerate", "regenerate existing artifacts", false)
    .option("--idea <text>", "override the stored project idea")
    .action(async (opts: PlanCommandOptions) => {
      const result = await planProject({
        projectRoot: ctx.io.cwd,
        env: ctx.io.env,
        homeDir: ctx.io.homeDir,
        ...(opts.model !== undefined ? { model: opts.model } : {}),
        ...(opts.idea !== undefined ? { idea: opts.idea } : {}),
        regenerate: opts.regenerate ?? false,
        ...(ctx.io.llmFactory ? { llmFactory: ctx.io.llmFactory } : {}),
        onProgress: (stage) => {
          if (!ctx.json) {
            writeHuman(ctx, pc.dim(`… generating ${stage}`));
          }
        },
      });
      if (ctx.json) {
        writeJson(ctx, result);
      } else {
        writeHuman(ctx, formatPlanHuman(result));
      }
    });
}
