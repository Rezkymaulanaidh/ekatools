import { resolve } from "node:path";
import type { Command } from "commander";
import type { CliContext } from "../context";
import { runMcpStdio } from "../mcp/server";

export interface McpOptions {
  workspace?: string;
  project?: string;
  readOnly?: boolean;
}

export function registerMcpCommand(program: Command, ctx: CliContext): void {
  program
    .command("mcp")
    .description("Run the ekatools MCP server over stdio for external harnesses")
    .option("--workspace <path>", "workspace root used to resolve projects")
    .option("--project <id|path>", "project id or path to expose to tools")
    .option("--read-only", "expose only inspection tools and reject actions")
    .action(async (options: McpOptions) => {
      const workspaceRoot = resolve(ctx.io.cwd, options.workspace ?? ".");
      await runMcpStdio({
        workspaceRoot,
        ...(options.project !== undefined ? { project: options.project } : {}),
        readOnly: options.readOnly === true,
        env: ctx.io.env,
        homeDir: ctx.io.homeDir,
        stdin: ctx.io.stdin ?? process.stdin,
        stdout: ctx.io.stdout,
        stderr: ctx.io.stderr,
        ...(ctx.io.llmFactory ? { llmFactory: ctx.io.llmFactory } : {}),
        ...(ctx.io.fetchImpl ? { fetchImpl: ctx.io.fetchImpl } : {}),
        ...(ctx.io.runStarter ? { runStarter: ctx.io.runStarter } : {}),
      });
    });
}
