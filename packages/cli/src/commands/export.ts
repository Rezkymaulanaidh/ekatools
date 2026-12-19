import { exportPlan } from "@ekatools/core";
import { EkaError } from "@ekatools/shared";
import type { Command } from "commander";
import type { CliContext } from "../context";
import { writeHuman, writeJson } from "../context";
import { formatExportHuman } from "../render/output";

interface ExportCommandOptions {
  format?: string;
  out?: string;
  dryRun?: boolean;
}

export function registerExportCommand(program: Command, ctx: CliContext): void {
  program
    .command("export")
    .description("Export the plan as markdown docs or a JSON bundle")
    .option("--format <format>", "markdown or json", "markdown")
    .option("--out <dir>", "output directory (relative to the project root)")
    .option("--dry-run", "report files without writing them")
    .action(async (opts: ExportCommandOptions) => {
      const format = opts.format ?? "markdown";
      if (format !== "markdown" && format !== "json") {
        throw new EkaError("VALIDATION_ERROR", `Invalid export format "${format}"`, {
          details: { issues: [`format: expected markdown or json (received "${format}")`] },
          remediation: "Use --format markdown or --format json.",
        });
      }
      const result = await exportPlan({
        projectRoot: ctx.io.cwd,
        format,
        env: ctx.io.env,
        homeDir: ctx.io.homeDir,
        ...(opts.out !== undefined ? { outDir: opts.out } : {}),
        ...(opts.dryRun !== undefined ? { dryRun: opts.dryRun } : {}),
      });
      if (ctx.json) {
        writeJson(ctx, result);
      } else {
        writeHuman(ctx, formatExportHuman(result));
      }
    });
}
