#!/usr/bin/env bun
import { homedir } from "node:os";
import { APP_VERSION, EkaError } from "@ekatools/shared";
import { Command, CommanderError } from "commander";
import { registerAdaptersCommand } from "./commands/adapters";
import { registerAuditCommand } from "./commands/audit";
import { registerBoardCommand } from "./commands/board";
import { registerBuildCommand } from "./commands/build";
import { registerConfigCommand } from "./commands/config";
import { registerDeployCommand } from "./commands/deploy";
import { registerDoctorCommand } from "./commands/doctor";
import { registerEnvCommand } from "./commands/env";
import { registerExportCommand } from "./commands/export";
import { registerInitCommand } from "./commands/init";
import { registerLogsCommand } from "./commands/logs";
import { registerOpenCommand } from "./commands/open";
import { registerPlanCommand } from "./commands/plan";
import { registerPreviewCommand } from "./commands/preview";
import { registerReviewCommand } from "./commands/review";
import { registerRunsCommand } from "./commands/runs";
import { registerTaskCommand } from "./commands/task";
import { registerWorkspaceCommand } from "./commands/workspace";
import { type CliContext, CliExitError, type CliIO, type ResolvedCliIO } from "./context";
import { defaultOpenBrowser } from "./daemon";

export type { CliContext, CliIO, ResolvedCliIO } from "./context";
export * from "./daemon";

function writeCliError(error: unknown, jsonMode: boolean, stderr: (chunk: string) => void): number {
  if (error instanceof EkaError) {
    if (error.code === "RUN_EXIT") {
      return error.exitCode;
    }
    if (jsonMode) {
      stderr(`${JSON.stringify({ error: error.toJSON() })}\n`);
    } else {
      stderr(`error: ${error.message}\n`);
      if (error.remediation) stderr(`  ${error.remediation}\n`);
    }
    return error.exitCode;
  }
  if (error instanceof CommanderError) {
    if (jsonMode && error.exitCode !== 0) {
      stderr(
        `${JSON.stringify({ error: { code: "VALIDATION_ERROR", message: error.message } })}\n`,
      );
    }
    return error.exitCode === 0 ? 0 : 1;
  }
  const message = error instanceof Error ? error.message : String(error);
  if (jsonMode) {
    stderr(`${JSON.stringify({ error: { code: "INTERNAL_ERROR", message } })}\n`);
  } else {
    stderr(`error: ${message}\n`);
  }
  return 2;
}

export async function runCli(argv: string[], io?: Partial<CliIO>): Promise<number> {
  const jsonMode = argv.includes("--json");
  const filteredArgv = argv.filter((arg) => arg !== "--json");

  const stdout = io?.stdout ?? ((chunk: string) => process.stdout.write(chunk));
  const stderr = io?.stderr ?? ((chunk: string) => process.stderr.write(chunk));
  const resolved: ResolvedCliIO = {
    stdout,
    stderr,
    env: io?.env ?? (process.env as Record<string, string | undefined>),
    cwd: io?.cwd ?? process.cwd(),
    homeDir: io?.homeDir ?? homedir(),
    openBrowser: io?.openBrowser ?? defaultOpenBrowser,
    ...(io?.llmFactory ? { llmFactory: io.llmFactory } : {}),
    ...(io?.fetchImpl ? { fetchImpl: io.fetchImpl } : {}),
    ...(io?.runStarter ? { runStarter: io.runStarter } : {}),
  };
  const ctx: CliContext = { io: resolved, json: jsonMode };

  const program = new Command();
  program
    .name("eka")
    .description("ekatools — local-first product planning CLI")
    .version(APP_VERSION, "-v, --version", "print the ekatools version")
    .option("--json", "output compact JSON for automation")
    .exitOverride()
    .configureOutput({
      writeOut: (chunk) => stdout(chunk),
      writeErr: (chunk) => {
        if (!jsonMode) stderr(chunk);
      },
    });

  registerInitCommand(program, ctx);
  registerDoctorCommand(program, ctx);
  registerPlanCommand(program, ctx);
  registerExportCommand(program, ctx);
  registerConfigCommand(program, ctx);
  registerOpenCommand(program, ctx);
  registerWorkspaceCommand(program, ctx);
  registerTaskCommand(program, ctx);
  registerBoardCommand(program, ctx);
  registerBuildCommand(program, ctx);
  registerRunsCommand(program, ctx);
  registerLogsCommand(program, ctx);
  registerReviewCommand(program, ctx);
  registerAuditCommand(program, ctx);
  registerAdaptersCommand(program, ctx);
  registerPreviewCommand(program, ctx);
  registerDeployCommand(program, ctx);
  registerEnvCommand(program, ctx);

  try {
    await program.parseAsync(filteredArgv, { from: "user" });
    return 0;
  } catch (error) {
    if (error instanceof CliExitError) return error.code;
    if (error instanceof CommanderError && error.exitCode === 0) return 0;
    if (error instanceof CommanderError) {
      if (jsonMode) {
        return writeCliError(error, true, stderr);
      }
      return 1;
    }
    return writeCliError(error, jsonMode, stderr);
  }
}

if (import.meta.main) {
  const code = await runCli(process.argv.slice(2));
  process.exit(code);
}
