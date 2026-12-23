import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDb } from "../../src/db/client";
import { compactRunEvents, pruneLogFiles, runRetention } from "../../src/db/retention";

const handles: Array<{ close(): void }> = [];
const dirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function seedRun(opts: { id: string; finishedAt: string; pinned?: boolean }) {
  const dir = tempDir("eka-retention-");
  const handle = createDb(join(dir, "state.db"));
  handles.push(handle);
  const raw = handle.raw;
  raw.exec(
    "CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)",
  );
  await import("../../src/db/migrations").then(({ runMigrations }) => runMigrations(raw));
  raw
    .query(
      "INSERT INTO projects (id, name, root_path, created_at, updated_at) VALUES ('prj_1','P',?,?,?)",
    )
    .run(dir, "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");
  raw
    .query(
      "INSERT INTO tasks (id, project_id, title, description, acceptance, created_at, updated_at) VALUES ('T-1','prj_1','Title','Desc','[]',?,?)",
    )
    .run("2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");
  raw
    .query(
      "INSERT INTO runs (id, task_id, agent, status, finished_at, created_at, pinned) VALUES (?, 'T-1', 'builtin', 'succeeded', ?, ?, ?)",
    )
    .run(opts.id, opts.finishedAt, "2026-01-01T00:00:00.000Z", opts.pinned === true ? 1 : 0);
  const old = "2026-01-01T00:00:00.000Z";
  raw
    .query(
      "INSERT INTO run_events (run_id, seq, type, payload, created_at) VALUES (?, 1, 'run.started', ?, ?)",
    )
    .run(opts.id, JSON.stringify({ type: "run.started" }), old);
  raw
    .query(
      "INSERT INTO run_events (run_id, seq, type, payload, created_at) VALUES (?, 2, 'run.finished', ?, ?)",
    )
    .run(opts.id, JSON.stringify({ type: "run.finished", summary: "All good" }), old);
  return { dir, handle };
}

describe("retention (§13.4)", () => {
  it("compacts old run events into runs.summary and skips pinned runs", async () => {
    const now = new Date("2026-03-01T00:00:00.000Z");
    const oldAuthor = await seedRun({ id: "run_old", finishedAt: "2026-01-15T00:00:00.000Z" });
    const result = await compactRunEvents(oldAuthor.handle.db, { now });
    expect(result).toEqual({ compactedRuns: 1, deletedEvents: 2 });

    const summaryRow = oldAuthor.handle.raw
      .query("SELECT summary FROM runs WHERE id = 'run_old'")
      .get() as { summary: string | null };
    expect(summaryRow.summary).toBe("All good");
    const events = oldAuthor.handle.raw
      .query("SELECT COUNT(*) AS count FROM run_events WHERE run_id = 'run_old'")
      .get() as { count: number };
    expect(events.count).toBe(0);
  });

  it("does not compact pinned runs", async () => {
    const now = new Date("2026-03-01T00:00:00.000Z");
    const pinned = await seedRun({
      id: "run_pinned",
      finishedAt: "2026-01-15T00:00:00.000Z",
      pinned: true,
    });
    const result = await compactRunEvents(pinned.handle.db, { now });
    expect(result).toEqual({ compactedRuns: 0, deletedEvents: 0 });
  });

  it("prunes the oldest log files above the byte budget", () => {
    const dir = tempDir("eka-logs-");
    mkdirSync(dir, { recursive: true });
    const first = join(dir, "old.log");
    const second = join(dir, "new.log");
    writeFileSync(first, "a".repeat(600));
    writeFileSync(second, "b".repeat(600));
    const result = pruneLogFiles([dir], 800);
    expect(result.deletedFiles).toBe(1);
    expect(result.deletedBytes).toBe(600);
  });

  it("combines events and logs in runRetention", async () => {
    const now = new Date("2026-03-01T00:00:00.000Z");
    const seeded = await seedRun({ id: "run_old2", finishedAt: "2026-01-15T00:00:00.000Z" });
    const logDir = join(seeded.dir, ".ekatools", "deployments");
    mkdirSync(logDir, { recursive: true });
    writeFileSync(join(logDir, "a.log"), "x".repeat(1000));
    const result = await runRetention(seeded.handle.db, {
      now,
      logDirs: [logDir],
      maxLogBytes: 100,
    });
    expect(result).toMatchObject({
      compactedRuns: 1,
      deletedEvents: 2,
      deletedLogFiles: 1,
      deletedLogBytes: 1000,
    });
  });
});
