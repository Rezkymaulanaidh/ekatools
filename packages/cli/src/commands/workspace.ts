import { prepareWorkspace } from "@ekatools/core";
import type { Command } from "commander";
import { type CliContext, writeHuman, writeJson } from "../context";
import { openProjectContext } from "../project";
import { formatWorkspaceHuman } from "../render/workspace";

interface WorkspacePrepareOptions {
  base?: string;
}

export function registerWorkspaceCommand(program: Command, ctx: CliContext): void {
  const workspace = program
    .command("workspace")
    .description("Inspect and prepare the git workspace for task worktrees");

  workspace
    .command("prepare")
    .description("Resolve the base branch, ensure .ekatools directories and print workspace info")
    .option("--base <ref>", "explicit base ref to diff and branch from")
    .action(async (opts: WorkspacePrepareOptions) => {
      const opened = openProjectContext(ctx);
      try {
        const info = await prepareWorkspace({
          db: opened.project.dbHandle.db,
          project: opened.project.project,
          ...(opts.base !== undefined ? { base: opts.base } : {}),
        });
        if (ctx.json) {
          writeJson(ctx, info);
        } else {
          writeHuman(ctx, formatWorkspaceHuman(info));
        }
      } finally {
        opened.close();
      }
    });
}
