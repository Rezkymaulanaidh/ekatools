import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createDiagnosticsBundle } from "@ekatools/core";
import { EKATOOLS_DIR } from "@ekatools/shared";
import type { Command } from "commander";
import pc from "picocolors";
import { type CliContext, writeHuman, writeJson } from "../context";
import { runDoctor } from "./doctor";

interface DiagnosticsOptions {
  out?: string;
  includeLogs?: boolean;
}

function timestampForFilename(isoTimestamp: string): string {
  return isoTimestamp.replace(/[^0-9A-Za-z]+/g, "-");
}

export function registerDiagnosticsCommand(program: Command, ctx: CliContext): void {
  program
    .command("diagnostics")
    .description("Write a redacted local diagnostics bundle for bug reports")
    .option("--out <file>", "write the diagnostics bundle to a file")
    .option("--include-logs", "include redacted tails of project log files")
    .action(async (opts: DiagnosticsOptions) => {
      const rootPath = resolve(ctx.io.cwd);
      const doctor = await runDoctor({
        projectRoot: rootPath,
        env: ctx.io.env,
        homeDir: ctx.io.homeDir,
        ...(ctx.io.fetchImpl !== undefined ? { fetchImpl: ctx.io.fetchImpl } : {}),
      });
      const bundle = createDiagnosticsBundle({
        projectRoot: rootPath,
        doctor,
        env: ctx.io.env,
        homeDir: ctx.io.homeDir,
        includeLogs: opts.includeLogs === true,
      });
      const outPath =
        opts.out !== undefined
          ? resolve(ctx.io.cwd, opts.out)
          : join(
              rootPath,
              EKATOOLS_DIR,
              `diagnostics-${timestampForFilename(bundle.generatedAt)}.json`,
            );
      const serialized = `${JSON.stringify(bundle, null, 2)}\n`;
      mkdirSync(dirname(outPath), { recursive: true, mode: 0o700 });
      writeFileSync(outPath, serialized, { mode: 0o600 });
      chmodSync(outPath, 0o600);
      const payload = {
        path: outPath,
        bytes: Buffer.byteLength(serialized, "utf8"),
        generatedAt: bundle.generatedAt,
        toolVersion: bundle.toolVersion,
      };
      if (ctx.json) {
        writeJson(ctx, payload);
      } else {
        writeHuman(
          ctx,
          `${pc.green("✓")} Diagnostics bundle written (${payload.bytes} bytes): ${payload.path}`,
        );
        writeHuman(
          ctx,
          "  Review the file before sharing. Secrets are redacted on a best-effort basis and raw env files are never included.",
        );
      }
    });
}
