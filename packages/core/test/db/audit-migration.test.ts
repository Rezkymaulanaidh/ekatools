import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../../src/db/client";
import { migrations, runMigrations } from "../../src/db/migrations";
import { listAuditEvents, recordAuditEvent } from "../../src/db/repositories/audit";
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

function seedProject(handle: DbHandle): void {
  handle.raw.exec(`
    INSERT INTO projects (id, name, root_path, base_branch, output_language, agent_default, created_at, updated_at)
    VALUES ('prj_1', 'Demo', '/tmp/demo', 'main', 'en', 'builtin', '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z');
    INSERT INTO tasks (id, project_id, title, description, acceptance, created_at, updated_at)
    VALUES ('T-01', 'prj_1', 'Task one', 'Do it', '["works"]', '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z');
    INSERT INTO runs (id, task_id, agent, status, created_at)
    VALUES ('run_1', 'T-01', 'builtin', 'succeeded', '2026-12-20T00:00:00.000Z');
  `);
}

describe("migration 2 workspace_audit", () => {
  it("applies after migration 1 and creates audit_events with indexes", () => {
    const handle = freshHandle();
    const first = runMigrations(
      handle.raw,
      migrations.filter((m) => m.version === 1),
    );
    expect(first.currentVersion).toBe(1);

    const second = runMigrations(handle.raw);
    expect(second.applied).toEqual(
      migrations.map((migration) => migration.version).filter((v) => v > 1),
    );
    expect(second.currentVersion).toBe(migrations[migrations.length - 1]?.version);
    expect(migrations[1]).toMatchObject({ version: 2, name: "workspace_audit" });

    const columns = handle.raw.query("PRAGMA table_info(audit_events)").all() as Array<{
      name: string;
      notnull: number;
      pk: number;
    }>;
    expect(columns.map((column) => column.name)).toEqual([
      "id",
      "project_id",
      "task_id",
      "type",
      "payload",
      "created_at",
    ]);
    expect(columns.find((column) => column.name === "task_id")?.notnull).toBe(0);
    expect(columns.find((column) => column.name === "id")?.pk).toBe(1);

    const indexes = handle.raw
      .query("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'audit_events'")
      .all() as Array<{ name: string }>;
    expect(indexes.map((index) => index.name)).toEqual(
      expect.arrayContaining(["idx_audit_events_project", "idx_audit_events_task"]),
    );

    expect(runMigrations(handle.raw).applied).toEqual([]);
  });

  it("rebuilds approvals with nullable run_id while preserving rows and checks", () => {
    const handle = freshHandle();
    runMigrations(
      handle.raw,
      migrations.filter((m) => m.version === 1),
    );
    seedProject(handle);
    handle.raw.exec(`
      INSERT INTO approvals (id, task_id, run_id, scope, decision, notes, merge_sha, created_at)
      VALUES ('apr_1', 'T-01', 'run_1', '{"strategy":"squash"}', 'approved', 'ok', '${"a".repeat(40)}', '2026-12-20T00:00:00.000Z');
    `);

    runMigrations(handle.raw);

    const runIdColumn = (
      handle.raw.query("PRAGMA table_info(approvals)").all() as Array<{
        name: string;
        notnull: number;
      }>
    ).find((column) => column.name === "run_id");
    expect(runIdColumn?.notnull).toBe(0);

    const preserved = handle.raw
      .query("SELECT id, task_id, run_id, scope, decision, notes, merge_sha FROM approvals")
      .get() as {
      id: string;
      task_id: string;
      run_id: string | null;
      decision: string;
      merge_sha: string;
    };
    expect(preserved).toMatchObject({
      id: "apr_1",
      task_id: "T-01",
      run_id: "run_1",
      decision: "approved",
    });

    handle.raw.exec(`
      INSERT INTO approvals (id, task_id, run_id, scope, decision, created_at)
      VALUES ('apr_2', 'T-01', NULL, '{}', 'approved', '2026-12-20T00:00:01.000Z');
      INSERT INTO approvals (id, task_id, run_id, scope, decision, created_at)
      VALUES ('apr_3', 'T-01', NULL, '{}', 'partial', '2026-12-20T00:00:02.000Z');
    `);
    expect(
      (
        handle.raw.query("SELECT run_id FROM approvals WHERE id = 'apr_2'").get() as {
          run_id: string | null;
        }
      ).run_id,
    ).toBeNull();

    expect(() =>
      handle.raw.exec(
        "INSERT INTO approvals (id, task_id, run_id, scope, decision, created_at) VALUES ('apr_bad', 'T-01', NULL, '{}', 'maybe', '2026-12-20T00:00:03.000Z')",
      ),
    ).toThrow(/CHECK constraint failed/);

    const fks = handle.raw.query("PRAGMA foreign_key_list(approvals)").all() as Array<{
      table: string;
      from: string;
      to: string;
    }>;
    expect(fks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ table: "runs", from: "run_id", to: "id" }),
        expect.objectContaining({ table: "tasks", from: "task_id", to: "id" }),
      ]),
    );
  });
});

describe("audit repository", () => {
  it("records and lists audit events with round-tripped payloads", async () => {
    const handle = freshHandle();
    runMigrations(handle.raw);
    seedProject(handle);

    const first = await recordAuditEvent(handle.db, {
      projectId: "prj_1",
      taskId: "T-01",
      type: "task.worktree_created",
      payload: { branch: "eka/T-01-task-one", nested: { ok: true }, list: [1, 2] },
      now: "2026-12-20T00:00:01.000Z",
    });
    expect(first.id).toMatch(/^aud_/);
    expect(first).toEqual({
      id: first.id,
      projectId: "prj_1",
      taskId: "T-01",
      type: "task.worktree_created",
      payload: { branch: "eka/T-01-task-one", nested: { ok: true }, list: [1, 2] },
      createdAt: "2026-12-20T00:00:01.000Z",
    });

    const second = await recordAuditEvent(handle.db, {
      projectId: "prj_1",
      type: "workspace.prepared",
      payload: undefined,
      now: "2026-12-20T00:00:02.000Z",
    });
    expect(second.taskId).toBeNull();
    expect(second.payload).toBeNull();

    const all = await listAuditEvents(handle.db, "prj_1");
    expect(all.map((event) => event.id)).toEqual([first.id, second.id]);

    const forTask = await listAuditEvents(handle.db, "prj_1", "T-01");
    expect(forTask.map((event) => event.id)).toEqual([first.id]);

    expect(await listAuditEvents(handle.db, "prj_other")).toEqual([]);
  });

  it("cascades on project delete and nulls task_id on task delete", async () => {
    const handle = freshHandle();
    runMigrations(handle.raw);
    seedProject(handle);

    const linked = await recordAuditEvent(handle.db, {
      projectId: "prj_1",
      taskId: "T-01",
      type: "approval.recorded",
      payload: { mergeSha: "abc" },
      now: "2026-12-20T00:00:01.000Z",
    });
    const unlinked = await recordAuditEvent(handle.db, {
      projectId: "prj_1",
      type: "workspace.prepared",
      payload: {},
      now: "2026-12-20T00:00:02.000Z",
    });

    handle.raw.exec("DELETE FROM tasks WHERE id = 'T-01'");
    const afterTaskDelete = await listAuditEvents(handle.db, "prj_1");
    expect(afterTaskDelete.find((event) => event.id === linked.id)?.taskId).toBeNull();
    expect(afterTaskDelete.find((event) => event.id === unlinked.id)?.taskId).toBeNull();

    handle.raw.exec("DELETE FROM projects WHERE id = 'prj_1'");
    expect(await listAuditEvents(handle.db, "prj_1")).toEqual([]);
  });
});
