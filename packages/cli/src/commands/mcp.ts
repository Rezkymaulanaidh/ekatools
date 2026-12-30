import { resolve } from "node:path";
import type { Command } from "commander";
import type { CliContext } from "../context";
import { writeHuman, writeJson } from "../context";
import {
  installMcpConfigs,
  MCP_HARNESSES,
  type McpHarness,
  type McpInstallScope,
} from "../mcp/install";
import { runMcpStdio } from "../mcp/server";

export interface McpOptions {
  workspace?: string;
  project?: string;
  readOnly?: boolean;
}

export interface McpInstallCliOptions {
  harness?: string;
  scope?: string;
  dryRun?: boolean;
  name?: string;
  workspace?: string;
  project?: string;
  readOnly?: boolean;
  eka?: string;
}

export function registerMcpCommand(program: Command, ctx: CliContext): void {
  const mcp = program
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

  mcp
    .command("install")
    .description("Install ekatools MCP config for OpenCode, Claude Code, Codex, or Cursor")
    .option(
      "--harness <harness>",
      `target harness (${MCP_HARNESSES.join(", ")}, or all; default opencode)`,
      "opencode",
    )
    .option("--scope <scope>", "config scope (global or project; default global)", "global")
    .option("--dry-run", "show target paths and snippets without writing")
    .option("--name <name>", "MCP server name (default ekatools)", "ekatools")
    .option("--workspace <path>", "workspace root used to resolve projects")
    .option("--project <id|path>", "project id or path to expose to tools")
    .option("--read-only", "expose only inspection tools and reject actions")
    .option("--eka <path>", "explicit eka executable path")
    .action((_options: McpInstallCliOptions, command: Command) => {
      // Parent `eka mcp` defines --workspace/--project/--read-only too; Commander
      // assigns those flags to the parent even when they follow `install`, so
      // merge local and ancestor options instead of reading only child opts.
      const options = command.optsWithGlobals() as McpInstallCliOptions;
      const harness = (options.harness ?? "opencode") as McpHarness | "all";
      const scope = (options.scope ?? "global") as McpInstallScope;
      const workspaceRoot = resolve(ctx.io.cwd, options.workspace ?? ".");
      const result = installMcpConfigs({
        harness,
        scope,
        name: options.name ?? "ekatools",
        workspaceRoot,
        ...(options.project !== undefined ? { project: options.project } : {}),
        readOnly: options.readOnly === true,
        dryRun: options.dryRun === true,
        ...(options.eka !== undefined ? { ekaPath: options.eka } : {}),
        homeDir: ctx.io.homeDir,
        env: ctx.io.env,
        cwd: ctx.io.cwd,
      });
      if (ctx.json) {
        writeJson(ctx, { installs: result.installs });
        return;
      }
      for (const [index, install] of result.installs.entries()) {
        writeHuman(ctx, `${install.harness} (${install.scope}) ${install.path}: ${install.status}`);
        if (install.backupPath) writeHuman(ctx, `  backup: ${install.backupPath}`);
        writeHuman(ctx, `  command: ${install.command.join(" ")}`);
        if (options.dryRun === true) {
          const snippet = result.snippets[index];
          if (snippet) writeHuman(ctx, `  snippet:\n${snippet}`);
        }
      }
    });
}
