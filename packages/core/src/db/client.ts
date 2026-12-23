import { Database as SqliteDatabase } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { CamelCasePlugin, Kysely } from "kysely";
import { BunSqliteDialect } from "kysely-bun-sqlite";
import type { Database } from "./schema";

export interface DbHandle {
  db: Kysely<Database>;
  raw: SqliteDatabase;
  close(): void;
}

export function createDb(dbPath: string): DbHandle {
  mkdirSync(dirname(dbPath), { recursive: true });
  const raw = new SqliteDatabase(dbPath, { create: true });
  raw.exec("PRAGMA journal_mode = WAL;");
  raw.exec("PRAGMA synchronous = NORMAL;");
  raw.exec("PRAGMA foreign_keys = ON;");
  raw.exec("PRAGMA busy_timeout = 5000;");

  const db = new Kysely<Database>({
    dialect: new BunSqliteDialect({ database: raw }),
    plugins: [new CamelCasePlugin()],
  });

  return {
    db,
    raw,
    close(): void {
      void db.destroy().catch(() => {});
      try {
        raw.close();
      } catch {
        // The dialect may have closed the underlying connection already.
      }
    },
  };
}
