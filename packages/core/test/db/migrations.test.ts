import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../../src/db/client";
import { migrations, runMigrations } from "../../src/db/migrations";
import { makeTempDir, removeDir } from "../helpers";

const tempDirs: string[] = [];
const handles: DbHandle[] = [];

function freshDbPath(): string {
  const dir = makeTempDir();
  tempDirs.push(dir);
  return join(dir, "state.db");
}

function open(dbPath: string): DbHandle {
  const handle = createDb(dbPath);
  handles.push(handle);
  return handle;
}

afterEach(() => {
  for (const handle of handles.splice(0)) {
    handle.close();
  }
  for (const dir of tempDirs.splice(0)) {
    removeDir(dir);
  }
});

const TABLE_NAMES = [
  "projects",
  "artifacts",
  "artifact_versions",
  "tasks",
  "task_dependencies",
  "runs",
  "run_events",
  "tool_calls",
  "file_changes",
  "approvals",
  "audit_events",
  "previews",
  "deployments",
  "env_vars",
  "agent_profiles",
  "settings",
  "usage_daily",
  "chat_sessions",
  "chat_messages",
  "chat_tool_calls",
];

describe("runMigrations", () => {
  it("applies the initial migration once and creates every table", () => {
    const handle = open(freshDbPath());

    const first = runMigrations(handle.raw);
    expect(first.applied).toEqual([1, 2, 3, 4, 5]);
    expect(first.currentVersion).toBe(5);

    const versionRow = handle.raw
      .query("SELECT value FROM settings WHERE key = 'schema_version'")
      .get() as { value: string } | null;
    expect(versionRow?.value).toBe("5");

    const rows = handle.raw
      .query("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>;
    const names = rows.map((row) => row.name);
    for (const table of TABLE_NAMES) {
      expect(names).toContain(table);
    }

    const second = runMigrations(handle.raw);
    expect(second.applied).toEqual([]);
    expect(second.currentVersion).toBe(5);
  });

  it("enables WAL journaling and foreign keys on the connection", () => {
    const handle = open(freshDbPath());

    const journal = handle.raw.query("PRAGMA journal_mode").get() as { journal_mode: string };
    expect(journal.journal_mode).toBe("wal");
    const foreignKeys = handle.raw.query("PRAGMA foreign_keys").get() as { foreign_keys: number };
    expect(foreignKeys.foreign_keys).toBe(1);
  });

  it("rolls back a failed migration and leaves schema_version unchanged", () => {
    const handle = open(freshDbPath());
    runMigrations(handle.raw);

    const bad = {
      version: (migrations[migrations.length - 1]?.version ?? 0) + 1,
      name: "bad",
      sql: "CREATE TABLE ok (id TEXT); THIS IS INVALID;",
    };
    expect(() => runMigrations(handle.raw, [...migrations, bad])).toThrow();

    const versionRow = handle.raw
      .query("SELECT value FROM settings WHERE key = 'schema_version'")
      .get() as { value: string } | null;
    expect(versionRow?.value).toBe("5");
    const okTable = handle.raw
      .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ok'")
      .get();
    expect(okTable).toBeNull();
  });
});
