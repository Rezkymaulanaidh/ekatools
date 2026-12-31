#!/usr/bin/env bun
import { homedir } from "node:os";
import { APP_VERSION, EkaError } from "@ekatools/shared";
import { Command, CommanderError } from "commander";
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

  // Fast path: --version needs none of the command modules, whose imports dominate cold start.
  if (filteredArgv.includes("--version") || filteredArgv.includes("-v")) {
    stdout(`${APP_VERSION}\n`);
    return 0;
  }

  const resolved: ResolvedCliIO = {
    stdout,
    stderr,
    env: io?.env ?? (process.env as Record<string, string | undefined>),
    cwd: io?.cwd ?? process.cwd(),
    homeDir: io?.homeDir ?? homedir(),
    openBrowser: io?.openBrowser ?? defaultOpenBrowser,
    ...(io?.stdin ? { stdin: io.stdin } : {}),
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

  const [
    { registerAdaptersCommand },
    { registerAuditCommand },
    { registerBoardCommand },
    { registerCheckpointCommand },
    { registerBuildCommand },
    { registerConfigCommand },
    { registerContinuousCommand },
    { registerDbCommand },
    { registerDeployCommand },
    { registerDiagnosticsCommand },
    { registerDoctorCommand },
    { registerEnvCommand },
    { registerExportCommand },
    { registerGithubCommand },
    { registerGraphCommand },
    { registerInitCommand },
    { registerLogsCommand },
    { registerMcpCommand },
    { registerOpenCommand },
    { registerPackagesCommand },
    { registerPlanCommand },
    { registerPluginsCommand },
    { registerPreviewCommand },
    { registerProjectsCommand },
    { registerReviewCommand },
    { registerRunsCommand },
    { registerStatsCommand },
    { registerTaskCommand },
    { registerUpgradeCommand },
    { registerQueueCommand },
    { registerVerifyCommand },
    { registerWorkspaceCommand },
  ] = await Promise.all([
    import("./commands/adapters"),
    import("./commands/audit"),
    import("./commands/board"),
    import("./commands/checkpoint"),
    import("./commands/build"),
    import("./commands/config"),
    import("./commands/continuous"),
    import("./commands/db"),
    import("./commands/deploy"),
    import("./commands/diagnostics"),
    import("./commands/doctor"),
    import("./commands/env"),
    import("./commands/export"),
    import("./commands/github"),
    import("./commands/graph"),
    import("./commands/init"),
    import("./commands/logs"),
    import("./commands/mcp"),
    import("./commands/open"),
    import("./commands/packages"),
    import("./commands/plan"),
    import("./commands/plugins"),
    import("./commands/preview"),
    import("./commands/projects"),
    import("./commands/review"),
    import("./commands/runs"),
    import("./commands/stats"),
    import("./commands/task"),
    import("./commands/upgrade"),
    import("./commands/queue"),
    import("./commands/verify"),
    import("./commands/workspace"),
  ]);

  registerInitCommand(program, ctx);
  registerDoctorCommand(program, ctx);
  registerDiagnosticsCommand(program, ctx);
  registerPackagesCommand(program, ctx);
  registerPlanCommand(program, ctx);
  registerExportCommand(program, ctx);
  registerConfigCommand(program, ctx);
  registerContinuousCommand(program, ctx);
  registerDbCommand(program, ctx);
  registerOpenCommand(program, ctx);
  registerWorkspaceCommand(program, ctx);
  registerTaskCommand(program, ctx);
  registerBoardCommand(program, ctx);
  registerCheckpointCommand(program, ctx);
  registerGithubCommand(program, ctx);
  registerGraphCommand(program, ctx);
  registerBuildCommand(program, ctx);
  registerRunsCommand(program, ctx);
  registerStatsCommand(program, ctx);
  registerLogsCommand(program, ctx);
  registerMcpCommand(program, ctx);
  registerReviewCommand(program, ctx);
  registerAuditCommand(program, ctx);
  registerAdaptersCommand(program, ctx);
  registerPluginsCommand(program, ctx);
  registerPreviewCommand(program, ctx);
  registerProjectsCommand(program, ctx);
  registerDeployCommand(program, ctx);
  registerUpgradeCommand(program, ctx);
  registerQueueCommand(program, ctx);
  registerVerifyCommand(program, ctx);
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
