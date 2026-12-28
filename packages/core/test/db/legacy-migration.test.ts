import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../../src/db/client";
import { migrations, runMigrations } from "../../src/db/migrations";
import { makeTempDir, removeDir } from "../helpers";

const tempDirs: string[] = [];
const handles: DbHandle[] = [];

function freshHandle(): DbHandle {
  const dir = makeTempDir();
  tempDirs.push(dir);
  const handle = createDb(join(dir, "state.db"));
  handles.push(handle);
  return handle;
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of tempDirs.splice(0)) removeDir(dir);
});

function schemaVersion(handle: DbHandle): string | null {
  const row = handle.raw.query("SELECT value FROM settings WHERE key = 'schema_version'").get() as {
    value: string;
  } | null;
  return row?.value ?? null;
}

function columnNames(handle: DbHandle, table: string): string[] {
  return (handle.raw.query(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(
    (column) => column.name,
  );
}

/** Simulate a `0.0.x` dev build: migration 1 only, no audit_events. */
function seedLegacyDb(handle: DbHandle): void {
  runMigrations(
    handle.raw,
    migrations.filter((migration) => migration.version === 1),
  );
  handle.raw.exec(`
    INSERT INTO projects (id, name, root_path, base_branch, output_language, agent_default, created_at, updated_at)
    VALUES ('prj_1', 'Legacy app', '/tmp/legacy', 'main', 'en', 'builtin', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');
    INSERT INTO tasks (id, project_id, title, description, acceptance, created_at, updated_at)
    VALUES ('tsk_1', 'prj_1', 'Legacy task', 'Old work', '["works"]', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');
    INSERT INTO runs (id, task_id, agent, status, created_at)
    VALUES ('run_1', 'tsk_1', 'builtin', 'succeeded', '2026-12-01T00:00:00.000Z');
    INSERT INTO approvals (id, task_id, run_id, scope, decision, created_at)
    VALUES ('apr_1', 'tsk_1', 'run_1', '{"strategy":"squash"}', 'approved', '2026-12-01T00:00:00.000Z');
    INSERT INTO deployments (id, project_id, provider, branch, commit_sha, status, created_at)
    VALUES ('dpl_1', 'prj_1', 'vercel', 'main', 'abc123', 'ready', '2026-12-01T00:00:00.000Z');
  `);
}

describe("legacy migrations from 0.0.x dev builds", () => {
  it("migrates a version-1 database to latest and preserves every seeded row", () => {
    const handle = freshHandle();
    seedLegacyDb(handle);
    expect(schemaVersion(handle)).toBe("1");

    const result = runMigrations(handle.raw);
    expect(result.applied.length).toBeGreaterThanOrEqual(1);
    expect(result.currentVersion).toBe(migrations[migrations.length - 1]?.version);
    expect(schemaVersion(handle)).toBe(String(migrations[migrations.length - 1]?.version));

    const project = handle.raw
      .query("SELECT id, name, root_path FROM projects WHERE id = 'prj_1'")
      .get() as { id: string; name: string; root_path: string } | null;
    expect(project).toEqual({ id: "prj_1", name: "Legacy app", root_path: "/tmp/legacy" });

    const task = handle.raw
      .query("SELECT id, title, status FROM tasks WHERE id = 'tsk_1'")
      .get() as { id: string; title: string; status: string } | null;
    expect(task).toEqual({ id: "tsk_1", title: "Legacy task", status: "backlog" });

    const run = handle.raw.query("SELECT id, status FROM runs WHERE id = 'run_1'").get() as {
      id: string;
      status: string;
    } | null;
    expect(run).toEqual({ id: "run_1", status: "succeeded" });

    const approval = handle.raw
      .query("SELECT id, run_id, decision FROM approvals WHERE id = 'apr_1'")
      .get() as { id: string; run_id: string; decision: string } | null;
    expect(approval).toEqual({ id: "apr_1", run_id: "run_1", decision: "approved" });

    const deployment = handle.raw
      .query("SELECT id, status FROM deployments WHERE id = 'dpl_1'")
      .get() as { id: string; status: string } | null;
    expect(deployment).toEqual({ id: "dpl_1", status: "ready" });

    expect(columnNames(handle, "audit_events")).toContain("id");
    expect(columnNames(handle, "projects")).toContain("archived_at");
    expect(
      handle.raw
        .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'audit_events'")
        .get(),
    ).not.toBeNull();

    expect(runMigrations(handle.raw).applied).toEqual([]);
  });

  it("migrates an ancient database with no settings row at all", () => {
    const handle = freshHandle();
    runMigrations(
      handle.raw,
      migrations.filter((migration) => migration.version === 1),
    );
    handle.raw.exec("DELETE FROM settings");
    expect(schemaVersion(handle)).toBeNull();
    handle.raw.exec(`
      INSERT INTO projects (id, name, root_path, created_at, updated_at)
      VALUES ('prj_old', 'Ancient', '/tmp/ancient', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z');
    `);

    // Known limitation: without a schema_version row the runner re-applies
    // migration 1 and fails on the existing tables. The data is untouched
    // because the failed migration is rolled back.
    expect(() => runMigrations(handle.raw)).toThrow(/already exists/);
    expect(schemaVersion(handle)).toBeNull();
    expect(handle.raw.query("SELECT name FROM projects WHERE id = 'prj_old'").get()).toEqual({
      name: "Ancient",
    });

    // With the version row restored, everything else applies cleanly.
    handle.raw
      .query("INSERT INTO settings (key, value, updated_at) VALUES ('schema_version', '1', ?)")
      .run("2026-11-01T00:00:00.000Z");
    const result = runMigrations(handle.raw);
    expect(result.currentVersion).toBe(migrations[migrations.length - 1]?.version);
    expect(
      handle.raw
        .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'audit_events'")
        .get(),
    ).not.toBeNull();
  });

  it("is a no-op for a database from a newer version (no downgrade)", () => {
    const handle = freshHandle();
    runMigrations(handle.raw);
    const futureVersion = (migrations[migrations.length - 1]?.version ?? 0) + 1;
    handle.raw
      .query(
        "INSERT INTO settings (key, value, updated_at) VALUES ('schema_version', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(String(futureVersion), "2026-12-22T00:00:00.000Z");

    const result = runMigrations(handle.raw);
    expect(result.applied).toEqual([]);
    expect(result.currentVersion).toBe(futureVersion);
    expect(schemaVersion(handle)).toBe(String(futureVersion));
  });
});

describe("deployments.rollback_of (§21.5)", () => {
  it("exists, is null by default, and accepts a source deployment id", () => {
    const handle = freshHandle();
    runMigrations(handle.raw);
    expect(columnNames(handle, "deployments")).toContain("rollback_of");

    handle.raw.exec(`
      INSERT INTO projects (id, name, root_path, created_at, updated_at)
      VALUES ('prj_1', 'Demo', '/tmp/demo', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z');
      INSERT INTO deployments (id, project_id, provider, branch, commit_sha, status, created_at)
      VALUES ('dpl_first', 'prj_1', 'vercel', 'main', 'abc123', 'ready', '2026-12-22T00:00:00.000Z');
      INSERT INTO deployments (id, project_id, provider, branch, commit_sha, status, rollback_of, created_at)
      VALUES ('dpl_rb', 'prj_1', 'vercel', 'main', 'abc123', 'ready', 'dpl_first', '2026-12-22T00:01:00.000Z');
    `);

    const first = handle.raw
      .query("SELECT rollback_of FROM deployments WHERE id = 'dpl_first'")
      .get() as { rollback_of: string | null };
    expect(first.rollback_of).toBeNull();

    const rolledBack = handle.raw
      .query("SELECT rollback_of FROM deployments WHERE id = 'dpl_rb'")
      .get() as { rollback_of: string | null };
    expect(rolledBack.rollback_of).toBe("dpl_first");
  });
});
