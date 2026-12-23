import type { Command } from "commander";
import pc from "picocolors";
import { type CliContext, writeHuman, writeJson } from "../context";
import { requireApiClient } from "./build";

export interface AdapterRow {
  id: string;
  binary: string;
  version: string | null;
  installHint: string;
}

export function formatAdaptersTable(rows: AdapterRow[]): string {
  const headers = ["ID", "Binary", "Version", "Install"];
  const widths = headers.map((header, index) => {
    const values = rows.map((row) => {
      const value = [row.id, row.binary, row.version ?? "not installed", row.installHint][index];
      return value ?? "";
    });
    return Math.max(header.length, ...values.map((value) => value.length));
  });
  const pad = (value: string, width: number): string => value.padEnd(width, " ");
  const headerLine = headers.map((header, index) => pad(header, widths[index] ?? 0)).join("  ");
  const lines = [headerLine, widths.map((width) => "-".repeat(width)).join("  ")];
  for (const row of rows) {
    const version = row.version ?? pc.dim("not installed");
    lines.push(
      [
        pad(row.id, widths[0] ?? 0),
        pad(row.binary, widths[1] ?? 0),
        pad(version, widths[2] ?? 0),
        pad(row.installHint, widths[3] ?? 0),
      ].join("  "),
    );
  }
  return lines.join("\n");
}

export function registerAdaptersCommand(program: Command, ctx: CliContext): void {
  program
    .command("adapters")
    .alias("agents")
    .description("List detected external agent adapters and versions")
    .action(async () => {
      const client = requireApiClient(ctx);
      const { adapters } = await client.listAdapters();
      if (ctx.json) {
        writeJson(ctx, { adapters });
        return;
      }
      if (adapters.length === 0) {
        writeHuman(ctx, "No adapters detected.");
        return;
      }
      writeHuman(
        ctx,
        formatAdaptersTable(
          adapters.map((adapter) => ({
            id: adapter.id,
            binary: adapter.binary,
            version: adapter.version,
            installHint: adapter.installHint,
          })),
        ),
      );
    });
}
