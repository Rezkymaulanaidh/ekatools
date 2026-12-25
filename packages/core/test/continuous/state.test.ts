import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isContinuousPaused, setContinuousPaused } from "../../src/continuous/state";
import { createDb, type DbHandle } from "../../src/db/client";
import { runMigrations } from "../../src/db/migrations";
import { makeTempDir, removeDir } from "../helpers";

const tempDirs: string[] = [];
const handles: DbHandle[] = [];

function freshHandle(): DbHandle {
  const dir = makeTempDir();
  tempDirs.push(dir);
  const handle = createDb(join(dir, "state.db"));
  handles.push(handle);
  runMigrations(handle.raw);
  handle.raw.exec(`
    INSERT INTO projects (id, name, root_path, base_branch, output_language, agent_default, created_at, updated_at)
    VALUES ('prj_1', 'Demo', '/tmp/demo', 'main', 'en', 'builtin', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z');
  `);
  return handle;
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of tempDirs.splice(0)) removeDir(dir);
});

describe("continuous state", () => {
  it("defaults to not paused and upserts paused state with timestamps", async () => {
    const handle = freshHandle();
    expect(await isContinuousPaused(handle.db, "prj_1")).toBe(false);
    await setContinuousPaused(handle.db, "prj_1", true, "2026-12-22T10:00:00.000Z");
    expect(await isContinuousPaused(handle.db, "prj_1")).toBe(true);
    await setContinuousPaused(handle.db, "prj_1", false, "2026-12-22T10:05:00.000Z");
    expect(await isContinuousPaused(handle.db, "prj_1")).toBe(false);
    const row = handle.raw
      .query("SELECT paused, updated_at FROM continuous_state WHERE project_id = 'prj_1'")
      .get() as { paused: number; updated_at: string };
    expect(row).toEqual({ paused: 0, updated_at: "2026-12-22T10:05:00.000Z" });
  });
});
