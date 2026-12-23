import { existsSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runRetention } from "@ekatools/core";
import type { Command } from "commander";
import pc from "picocolors";
import { type CliContext, writeHuman, writeJson } from "../context";
import { openProjectContext } from "../project";

interface DbExportOptions {
  out?: string;
}

export function registerDbCommand(program: Command, ctx: CliContext): void {
  const db = program.command("db").description("Database maintenance and inspection");

  db.command("vacuum")
    .description("Compact the project SQLite database")
    .action(async () => {
      const opened = openProjectContext(ctx);
      try {
        const handle = opened.project.dbHandle;
        const before = statSync(handle.raw.filename ?? "").size;
        handle.raw.exec("PRAGMA wal_checkpoint(TRUNCATE);");
        handle.raw.exec("VACUUM;");
        const after = statSync(handle.raw.filename ?? "").size;
        if (ctx.json) {
          writeJson(ctx, { bytesBefore: before, bytesAfter: after, bytesSaved: before - after });
        } else {
          writeHuman(
            ctx,
            `${pc.green("✓")} Vacuumed database (${before} → ${after} bytes, saved ${before - after} bytes)`,
          );
        }
      } finally {
        opened.close();
      }
    });

  db.command("prune")
    .description("Compact old run events and prune old deployment/preview logs")
    .action(async () => {
      const opened = openProjectContext(ctx);
      try {
        const rootPath = opened.project.rootPath;
        const result = await runRetention(opened.project.dbHandle.db, {
          logDirs: [
            join(rootPath, ".ekatools", "deployments"),
            join(rootPath, ".ekatools", "previews"),
          ],
        });
        if (ctx.json) {
          writeJson(ctx, result);
        } else {
          writeHuman(
            ctx,
            `${pc.green("✓")} Compacted ${result.compactedRuns} run(s) (${result.deletedEvents} events) · pruned ${result.deletedLogFiles} log file(s) (${result.deletedLogBytes} bytes)`,
          );
        }
      } finally {
        opened.close();
      }
    });

  db.command("export")
    .description("Export all project database tables as JSON")
    .option("--out <file>", "write the JSON export to a file instead of stdout")
    .action(async (opts: DbExportOptions) => {
      const opened = openProjectContext(ctx);
      try {
        const raw = opened.project.dbHandle.raw;
        const tableRows = raw
          .query<{ name: string }, []>(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC",
          )
          .all();
        const tables: Record<string, unknown[]> = {};
        for (const row of tableRows) {
          const escaped = row.name.replace(/"/g, '""');
          tables[row.name] = raw.query(`SELECT * FROM "${escaped}"`).all();
        }
        const payload = {
          exportedAt: new Date().toISOString(),
          projectId: opened.project.project.id,
          tables,
        };
        const serialized = `${JSON.stringify(payload, null, 2)}\n`;
        if (opts.out !== undefined) {
          writeFileSync(opts.out, serialized, "utf8");
          if (ctx.json) {
            writeJson(ctx, { out: opts.out, tables: tableRows.length });
          } else {
            writeHuman(
              ctx,
              `${pc.green("✓")} Exported ${tableRows.length} table(s) to ${opts.out}`,
            );
          }
          return;
        }
        ctx.io.stdout(serialized);
      } finally {
        opened.close();
      }
    });
}

export function dbFileExists(rootPath: string): boolean {
  return existsSync(`${rootPath}/.ekatools/state.db`);
}
