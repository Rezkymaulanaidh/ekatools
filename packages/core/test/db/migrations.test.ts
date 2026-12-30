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
    expect(() => runMigrations(handle.raw, [...migrations, bad])).toThrow();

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
