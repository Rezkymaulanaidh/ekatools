import { copyFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../../src/db/client";
import { migrations, planMigrations, runMigrations } from "../../src/db/migrations";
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

const LATEST_VERSION = migrations[migrations.length - 1]?.version ?? 0;
const ALL_VERSIONS = migrations.map((migration) => migration.version);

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
  "planning_sessions",
  "continuous_state",
  "analytics_events",
  "verification_runs",
  "verification_evidence",
  "task_checks",
  "review_comments",
  "task_locks",
  "merge_queue",
  "checkpoints",
  "plan_variants",
  "adrs",
];

describe("runMigrations", () => {
  it("applies the initial migration once and creates every table", () => {
    const handle = open(freshDbPath());

    const first = runMigrations(handle.raw);
    expect(first.applied).toEqual(ALL_VERSIONS);
    expect(first.currentVersion).toBe(LATEST_VERSION);

    const versionRow = handle.raw
      .query("SELECT value FROM settings WHERE key = 'schema_version'")
      .get() as { value: string } | null;
    expect(versionRow?.value).toBe(String(LATEST_VERSION));

    const rows = handle.raw
      .query("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>;
    const names = rows.map((row) => row.name);
    for (const table of TABLE_NAMES) {
      expect(names).toContain(table);
    }

    const second = runMigrations(handle.raw);
    expect(second.applied).toEqual([]);
    expect(second.currentVersion).toBe(LATEST_VERSION);
  });

  it("migrates schema 5 runs to latest keeping queue metadata and continuous state", () => {
    const handle = open(freshDbPath());
    const first = runMigrations(
      handle.raw,
      migrations.filter((migration) => migration.version <= 5),
    );
    expect(first.currentVersion).toBe(5);
    handle.raw.exec(`
      INSERT INTO projects (id, name, root_path, base_branch, output_language, agent_default, created_at, updated_at)
      VALUES ('prj_1', 'Demo', '/tmp/demo', 'main', 'en', 'builtin', '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z');
      INSERT INTO tasks (id, project_id, title, description, acceptance, created_at, updated_at)
      VALUES ('T-01', 'prj_1', 'Task one', 'Do it', '["works"]', '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z');
      INSERT INTO runs (id, task_id, agent, status, created_at)
      VALUES ('run_old', 'T-01', 'builtin', 'queued', '2026-12-20T00:00:00.000Z');
    `);

    const second = runMigrations(handle.raw);
    expect(second.applied).toEqual(ALL_VERSIONS.filter((version) => version > 5));
    expect(second.currentVersion).toBe(LATEST_VERSION);
    expect(migrations.find((migration) => migration.version === 6)?.name).toBe(
      "runs_queue_and_continuous_state",
    );

    const row = handle.raw
      .query("SELECT queue_source, cancel_reason, budget_tokens FROM runs WHERE id = 'run_old'")
      .get() as {
      queue_source: string;
      cancel_reason: string | null;
      budget_tokens: number | null;
    };
    expect(row).toEqual({ queue_source: "manual", cancel_reason: null, budget_tokens: null });
    const stateColumns = handle.raw.query("PRAGMA table_info(continuous_state)").all() as Array<{
      name: string;
      notnull: number;
    }>;
    expect(stateColumns.map((column) => column.name)).toEqual([
      "project_id",
      "paused",
      "updated_at",
    ]);
  });

  it("migrates chat_tool_calls to expanded tool names while preserving rows", () => {
    const handle = open(freshDbPath());
    const first = runMigrations(
      handle.raw,
      migrations.filter((migration) => migration.version <= 9),
    );
    expect(first.currentVersion).toBe(9);
    handle.raw.exec(`
      INSERT INTO projects (id, name, root_path, base_branch, output_language, agent_default, created_at, updated_at)
      VALUES ('prj_chat', 'Chat', '/tmp/chat', 'main', 'en', 'builtin', '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z');
      INSERT INTO chat_sessions (id, project_id, title, created_at, updated_at)
      VALUES ('chs_1', 'prj_chat', 'Chat', '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z');
      INSERT INTO chat_messages (id, session_id, role, content, status, created_at, updated_at)
      VALUES ('chm_1', 'chs_1', 'assistant', 'hi', 'complete', '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z');
      INSERT INTO chat_tool_calls (id, session_id, message_id, tool_name, input_json, scope, decision, status, result_text, created_at)
      VALUES ('cht_1', 'chs_1', 'chm_1', 'read_file', '{"path":"README.md"}', 'inside_project', 'approved', 'succeeded', 'content', '2026-12-20T00:00:00.000Z');
    `);

    const second = runMigrations(handle.raw);
    expect(second.applied).toEqual(ALL_VERSIONS.filter((version) => version > 9));
    expect(second.currentVersion).toBe(LATEST_VERSION);

    const existing = handle.raw
      .query(
        "SELECT tool_name, result_text, decision, status FROM chat_tool_calls WHERE id = 'cht_1'",
      )
      .get() as { tool_name: string; result_text: string; decision: string; status: string };
    expect(existing).toEqual({
      tool_name: "read_file",
      result_text: "content",
      decision: "approved",
      status: "succeeded",
    });

    handle.raw.exec(`
      INSERT INTO chat_tool_calls (id, session_id, message_id, tool_name, input_json, scope, decision, status, created_at)
      VALUES ('cht_2', 'chs_1', 'chm_1', 'git_log', '{"limit":1}', 'inside_project', 'pending', 'pending', '2026-12-20T00:00:00.000Z');
    `);
    const row = handle.raw
      .query("SELECT tool_name FROM chat_tool_calls WHERE id = 'cht_2'")
      .get() as { tool_name: string } | null;
    expect(row?.tool_name).toBe("git_log");
    const indexes = handle.raw
      .query(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'chat_tool_calls' AND name NOT LIKE 'sqlite_autoindex%' ORDER BY name",
      )
      .all() as Array<{ name: string }>;
    expect(indexes.map((index) => index.name)).toEqual([
      "idx_chat_tool_calls_message",
      "idx_chat_tool_calls_session",
    ]);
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
    expect(() => runMigrations(handle.raw, { list: [...migrations, bad] })).toThrow();

    const versionRow = handle.raw
      .query("SELECT value FROM settings WHERE key = 'schema_version'")
      .get() as { value: string } | null;
    expect(versionRow?.value).toBe(String(LATEST_VERSION));
    const okTable = handle.raw
      .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ok'")
      .get();
    expect(okTable).toBeNull();
  });
});

describe("migration safety", () => {
  it("plans migrations without creating or mutating any schema", () => {
    const handle = open(freshDbPath());
    const plan = planMigrations(handle.raw);
    expect(plan.currentVersion).toBe(0);
    expect(plan.targetVersion).toBe(LATEST_VERSION);
    expect(plan.upToDate).toBe(false);
    expect(plan.pending).toEqual(
      migrations.map((migration) => ({ version: migration.version, name: migration.name })),
    );
    expect(handle.raw.query("SELECT name FROM sqlite_master WHERE type = 'table'").all()).toEqual(
      [],
    );
  });

  it("backs up an existing database before pending migrations and the backup restores", () => {
    const dir = makeTempDir();
    tempDirs.push(dir);
    const dbPath = join(dir, "state.db");
    const handle = open(dbPath);
    runMigrations(handle.raw, {
      list: migrations.filter((migration) => migration.version <= 5),
      skipBackup: true,
    });
    handle.raw.exec(`
      INSERT INTO projects (id, name, root_path, created_at, updated_at)
      VALUES ('prj_backup', 'Before upgrade', '/tmp/backup', '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z');
    `);

    const result = runMigrations(handle.raw);
    expect(result.applied).toEqual(ALL_VERSIONS.filter((version) => version > 5));
    expect(result.backupPath).toBeTruthy();
    const backupPath = result.backupPath as string;
    expect(existsSync(backupPath)).toBe(true);
    expect(backupPath.startsWith(join(dir, "backups", "migrations"))).toBe(true);
    expect(statSync(backupPath).mode & 0o777).toBe(0o600);

    const restoredPath = join(dir, "restored.db");
    copyFileSync(backupPath, restoredPath);
    const restored = open(restoredPath);
    const restoredVersion = restored.raw
      .query("SELECT value FROM settings WHERE key = 'schema_version'")
      .get() as { value: string };
    expect(restoredVersion.value).toBe("5");
    expect(restored.raw.query("SELECT name FROM projects WHERE id = 'prj_backup'").get()).toEqual({
      name: "Before upgrade",
    });
  });

  it("does not create backups for fresh, no-op, or in-memory databases", () => {
    const freshHandle = open(freshDbPath());
    expect(runMigrations(freshHandle.raw).backupPath).toBeNull();
    expect(runMigrations(freshHandle.raw).backupPath).toBeNull();

    const memoryHandle = open(":memory:");
    expect(runMigrations(memoryHandle.raw).backupPath).toBeNull();
  });

  it("supports an explicit backup directory and skipBackup", () => {
    const dir = makeTempDir();
    tempDirs.push(dir);
    const handle = open(join(dir, "state.db"));
    runMigrations(handle.raw, {
      list: migrations.filter((migration) => migration.version <= 2),
      skipBackup: true,
    });
    const customDir = join(dir, "custom-backups");
    const result = runMigrations(handle.raw, { backupDir: customDir });
    expect(result.backupPath?.startsWith(customDir)).toBe(true);

    runMigrations(handle.raw);
    const skipped = runMigrations(handle.raw, {
      list: [
        ...migrations,
        { version: LATEST_VERSION + 1, name: "extra", sql: "CREATE TABLE extra (id TEXT);" },
      ],
      skipBackup: true,
    });
    expect(skipped.backupPath).toBeNull();
  });

  it("rejects a newer database with DATABASE_INCOMPATIBLE before any writes", () => {
    const handle = open(freshDbPath());
    const futureVersion = LATEST_VERSION + 5;
    handle.raw.exec(
      "CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)",
    );
    handle.raw
      .query("INSERT INTO settings (key, value, updated_at) VALUES ('schema_version', ?, ?)")
      .run(String(futureVersion), "2026-12-20T00:00:00.000Z");

    let thrown: unknown;
    try {
      runMigrations(handle.raw);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({
      code: "DATABASE_INCOMPATIBLE",
      httpStatus: 409,
      details: { databaseVersion: futureVersion, supportedVersion: LATEST_VERSION },
    });
    const versionRow = handle.raw
      .query("SELECT value FROM settings WHERE key = 'schema_version'")
      .get() as { value: string };
    expect(versionRow.value).toBe(String(futureVersion));
    const tables = handle.raw
      .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'projects'")
      .all();
    expect(tables).toEqual([]);
  });

  it("keeps the pre-migration backup when a migration fails", () => {
    const dir = makeTempDir();
    tempDirs.push(dir);
    const handle = open(join(dir, "state.db"));
    runMigrations(handle.raw, { list: migrations, skipBackup: true });
    handle.raw.exec(`
      INSERT INTO projects (id, name, root_path, created_at, updated_at)
      VALUES ('prj_keep', 'Keep me', '/tmp/keep', '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z');
    `);

    const bad = {
      version: LATEST_VERSION + 1,
      name: "bad",
      sql: "CREATE TABLE partial (id TEXT); THIS IS INVALID;",
    };
    expect(() => runMigrations(handle.raw, [...migrations, bad])).toThrow();
    const backups = handle.raw
      .query("SELECT value FROM settings WHERE key = 'schema_version'")
      .get() as { value: string };
    expect(backups.value).toBe(String(LATEST_VERSION));
    expect(handle.raw.query("SELECT name FROM projects WHERE id = 'prj_keep'").get()).toEqual({
      name: "Keep me",
    });
    const backupDir = join(dir, "backups", "migrations");
    expect(existsSync(backupDir)).toBe(true);
    const backupFiles = readdirSync(backupDir).filter((name) => name.endsWith(".db"));
    expect(backupFiles).toHaveLength(1);
    expect(backupFiles[0]).toContain(`state-v${LATEST_VERSION}-to-v${LATEST_VERSION + 1}-`);
  });

  it("upgrades a schema 12 database to verification workflow tables without losing tasks", () => {
    const handle = open(freshDbPath());
    runMigrations(handle.raw, {
      list: migrations.filter((migration) => migration.version <= 12),
      skipBackup: true,
    });
    handle.raw.exec(`
      INSERT INTO projects (id, name, root_path, base_branch, output_language, agent_default, created_at, updated_at)
      VALUES ('prj_v12', 'Legacy', '/tmp/v12', 'main', 'en', 'builtin', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');
      INSERT INTO tasks (id, project_id, title, description, acceptance, created_at, updated_at)
      VALUES ('T-OLD', 'prj_v12', 'Old task', 'Keep me', '["ok"]', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');
    `);
    const result = runMigrations(handle.raw, { list: migrations, skipBackup: true });
    expect(result.applied).toEqual([13]);
    expect(result.currentVersion).toBe(LATEST_VERSION);
    const row = handle.raw
      .query("SELECT title, risk, complexity FROM tasks WHERE id = 'T-OLD'")
      .get() as { title: string; risk: string | null; complexity: string | null };
    expect(row).toEqual({ title: "Old task", risk: null, complexity: null });
    const tables = handle.raw
      .query("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>;
    for (const table of ["verification_runs", "review_comments", "merge_queue", "checkpoints"]) {
      expect(tables.map((entry) => entry.name)).toContain(table);
    }
  });

  it.each(migrations.slice(0, -1).map((migration) => ({ version: migration.version })))(
    "upgrades a database seeded at historical schema v$version to latest",
    ({ version }) => {
      const handle = open(freshDbPath());
      runMigrations(handle.raw, {
        list: migrations.filter((migration) => migration.version <= version),
        skipBackup: true,
      });
      handle.raw.exec(`
      INSERT INTO projects (id, name, root_path, base_branch, output_language, agent_default, created_at, updated_at)
      VALUES ('prj_hist', 'Historical', '/tmp/hist', 'main', 'en', 'builtin', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');
    `);

      const result = runMigrations(handle.raw, { list: migrations, skipBackup: true });
      expect(result.currentVersion).toBe(LATEST_VERSION);
      expect(result.applied).toEqual(ALL_VERSIONS.filter((entry) => entry > version));
      expect(handle.raw.query("SELECT name FROM projects WHERE id = 'prj_hist'").get()).toEqual({
        name: "Historical",
      });
      const versionRow = handle.raw
        .query("SELECT value FROM settings WHERE key = 'schema_version'")
        .get() as { value: string };
      expect(versionRow.value).toBe(String(LATEST_VERSION));
    },
  );
});
