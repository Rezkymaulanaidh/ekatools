import { Database as SqliteDatabase } from "bun:sqlite";
import { copyFileSync, existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  createDb,
  type MigrationPlan,
  planMigrations,
  readProjectConfig,
  runMigrations,
  runRetention,
} from "@ekatools/core";
import { EkaError } from "@ekatools/shared";
import type { Command } from "commander";
import pc from "picocolors";
import { type CliContext, writeHuman, writeJson } from "../context";
import { openProjectContext } from "../project";

interface DbExportOptions {
  out?: string;
}

interface DbMigrateOptions {
  dryRun?: boolean;
}

function stateDbPath(rootPath: string): string {
  return join(resolve(rootPath), ".ekatools", "state.db");
}

function inspectDatabase(statePath: string): MigrationPlan {
  // Inspect a disposable copy so read-only checks never leave SQLite WAL/SHM
  // sidecars next to the real project database.
  const scratch = mkdtempSync(join(tmpdir(), "ekatools-db-inspect-"));
  try {
    const copyPath = join(scratch, "state.db");
    copyFileSync(statePath, copyPath);
    for (const suffix of ["-wal", "-shm"]) {
      if (existsSync(`${statePath}${suffix}`)) {
        copyFileSync(`${statePath}${suffix}`, `${copyPath}${suffix}`);
      }
    }
    const raw = new SqliteDatabase(copyPath, { readonly: true });
    try {
      return planMigrations(raw);
    } finally {
      raw.close();
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export function registerDbCommand(program: Command, ctx: CliContext): void {
  const db = program.command("db").description("Database maintenance and inspection");

  db.command("migrate")
    .description("Apply pending project database migrations")
    .option("--dry-run", "show pending migrations without modifying the database")
    .action(async (opts: DbMigrateOptions) => {
      const rootPath = resolve(ctx.io.cwd);
      readProjectConfig(rootPath);
      const path = stateDbPath(rootPath);
      if (!existsSync(path)) {
        throw new EkaError("NOT_FOUND", `State database not found at ${path}`, {
          remediation: "Run `eka init` or restore the project database before migrating.",
        });
      }

      const plan = inspectDatabase(path);
      if (opts.dryRun) {
        const payload = {
          dryRun: true,
          currentVersion: plan.currentVersion,
          targetVersion: plan.targetVersion,
          upToDate: plan.upToDate,
          pending: plan.pending,
        };
        if (ctx.json) {
          writeJson(ctx, payload);
        } else if (plan.upToDate) {
          writeHuman(
            ctx,
            `${pc.green("✓")} Database is up to date at schema v${plan.targetVersion}`,
          );
        } else {
          writeHuman(
            ctx,
            `Database schema v${plan.currentVersion} → v${plan.targetVersion} (${plan.pending.length} pending migration(s))`,
          );
          for (const migration of plan.pending) {
            writeHuman(ctx, `  - v${migration.version} ${migration.name}`);
          }
        }
        return;
      }

      if (plan.upToDate) {
        const payload = {
          currentVersion: plan.currentVersion,
          targetVersion: plan.targetVersion,
          applied: [] as number[],
          backupPath: null as string | null,
          upToDate: true,
        };
        if (ctx.json) {
          writeJson(ctx, payload);
        } else {
          writeHuman(
            ctx,
            `${pc.green("✓")} Database is up to date at schema v${plan.targetVersion}`,
          );
        }
        return;
      }

      const handle = createDb(path);
      try {
        const result = runMigrations(handle.raw);
        const payload = {
          currentVersion: result.currentVersion,
          targetVersion: plan.targetVersion,
          applied: result.applied,
          backupPath: result.backupPath,
          upToDate: result.currentVersion >= plan.targetVersion,
        };
        if (ctx.json) {
          writeJson(ctx, payload);
        } else {
          writeHuman(
            ctx,
            `${pc.green("✓")} Migrated database schema v${plan.currentVersion} → v${result.currentVersion} (${result.applied.length} migration(s))`,
          );
          if (result.backupPath) {
            writeHuman(ctx, `  backup: ${result.backupPath}`);
          }
        }
      } finally {
        handle.close();
      }
    });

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
