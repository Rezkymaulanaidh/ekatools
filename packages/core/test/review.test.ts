import { join } from "node:path";
import type { ReviewCommentDto, TaskDiff } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../src/db/client";
import { runMigrations } from "../src/db/migrations";
import {
  createReviewComment,
  deleteReviewComment,
  listReviewComments,
  syncReviewCommentStaleness,
  updateReviewComment,
} from "../src/db/repositories/review-comments";
import { createTask } from "../src/db/repositories/tasks";
import {
  buildSplitRows,
  buildUnifiedRows,
  compareDiffHunks,
  computeStaleCommentIds,
  detectStaleDiff,
  filterTaskDiff,
  getReviewCommentStaleness,
  isReviewCommentStale,
  matchesDiffPath,
  wrapDiffLine,
} from "../src/review";
import { makeTempDir, removeDir } from "./helpers";

const dirs: string[] = [];
const handles: DbHandle[] = [];

function temp(): string {
  const dir = makeTempDir();
  dirs.push(dir);
  return dir;
}

function openDb(): DbHandle {
  const handle = createDb(join(temp(), "state.db"));
  runMigrations(handle.raw);
  handles.push(handle);
  return handle;
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of dirs.splice(0)) removeDir(dir);
});

function fixtureDiff(): TaskDiff {
  return {
    taskId: "T-01",
    branch: "task/T-01",
    baseSha: "aaaa",
    targetBranch: "main",
    targetSha: "bbbb",
    targetMoved: false,
    additions: 2,
    deletions: 1,
    files: [
      {
        path: "src/app.ts",
        oldPath: null,
        change: "modified",
        binary: false,
        sizeBytes: null,
        additions: 2,
        deletions: 1,
        hunks: [
          {
            id: "h_aaaaaaaaaaaa",
            header: "@@ -1,2 +1,3 @@",
            oldStart: 1,
            oldLines: 2,
            newStart: 1,
            newLines: 3,
            lines: ["-old", "+new", "+extra", " context"],
          },
        ],
      },
      {
        path: "README.md",
        oldPath: null,
        change: "added",
        binary: false,
        sizeBytes: null,
        additions: 1,
        deletions: 0,
        hunks: [
          {
            id: "h_bbbbbbbbbbbb",
            header: "@@ -0,0 +1,1 @@",
            oldStart: 0,
            oldLines: 0,
            newStart: 1,
            newLines: 1,
            lines: ["+hello"],
          },
        ],
      },
    ],
  };
}

function fixtureComment(overrides: Partial<ReviewCommentDto> = {}): ReviewCommentDto {
  return {
    id: "cmd_1",
    taskId: "T-01",
    filePath: "src/app.ts",
    hunkId: "h_aaaaaaaaaaaa",
    line: 2,
    body: "Please rename",
    author: "user",
    resolved: false,
    stale: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("review diff helpers", () => {
  it("filters files by substring and glob, recalculating stats", () => {
    const diff = fixtureDiff();
    expect(filterTaskDiff(diff, "readme").files.map((file) => file.path)).toEqual(["README.md"]);
    expect(filterTaskDiff(diff, "*.ts").files.map((file) => file.path)).toEqual(["src/app.ts"]);
    const filtered = filterTaskDiff(diff, "README.md");
    expect(filtered.additions).toBe(1);
    expect(filtered.deletions).toBe(0);
    expect(matchesDiffPath("src/app.ts", "*.ts")).toBe(true);
    expect(matchesDiffPath("src/app.ts", "src/*.ts")).toBe(true);
    expect(matchesDiffPath("src/app.ts", "lib/**")).toBe(false);
    expect(filterTaskDiff(diff, " ").files).toHaveLength(2);
  });

  it("wraps long diff lines at the requested width", () => {
    expect(wrapDiffLine("abcdefgh", 3)).toEqual(["abc", "def", "gh"]);
    expect(wrapDiffLine("short", 10)).toEqual(["short"]);
    expect(wrapDiffLine("", 3)).toEqual([""]);
    expect(wrapDiffLine("abcdef", undefined)).toEqual(["abcdef"]);
  });

  it("builds unified rows with line numbers and wrapped continuations", () => {
    const rows = buildUnifiedRows(fixtureDiff(), { filter: "*.ts", wrapWidth: 4 });
    const fileRow = rows.find((row) => row.kind === "file");
    expect(fileRow?.text).toContain("src/app.ts");
    expect(rows.some((row) => row.kind === "hunk" && row.hunkId === "h_aaaaaaaaaaaa")).toBe(true);
    const lines = rows.filter((row) => row.kind === "line");
    expect(lines[0]).toMatchObject({ lineKind: "del", oldLine: 1, newLine: null, text: "-old" });
    expect(lines.filter((row) => row.text === "text").length).toBeGreaterThan(0);
    expect(lines.some((row) => row.continuation === true)).toBe(true);
    expect(rows.some((row) => row.filePath === "README.md")).toBe(false);
  });

  it("builds split rows pairing deletions with additions", () => {
    const rows = buildSplitRows(fixtureDiff(), { filter: "*.ts" });
    const split = rows.filter((row) => row.kind === "split");
    expect(split[0]).toMatchObject({
      left: { kind: "del", lineNumber: 1, text: "-old" },
      right: { kind: "add", lineNumber: 1, text: "+new" },
    });
    expect(split[1]).toMatchObject({
      right: { kind: "add", lineNumber: 2, text: "+extra" },
    });
    expect(split[1]?.left).toBeUndefined();
    expect(split[2]).toMatchObject({
      left: { kind: "context", lineNumber: 2 },
      right: { kind: "context", lineNumber: 3 },
    });
  });

  it("compares hunk changes between two diffs and detects stale diffs", () => {
    const before = fixtureDiff();
    const after = fixtureDiff();
    const appFile = after.files[0];
    if (!appFile) throw new Error("fixture missing file");
    const hunk = appFile.hunks[0];
    if (!hunk) throw new Error("fixture missing hunk");
    hunk.lines = ["-old", "+updated", "+extra", " context"];
    const comparison = compareDiffHunks(before, after);
    expect(comparison.changed).toEqual([{ filePath: "src/app.ts", hunkId: "h_aaaaaaaaaaaa" }]);
    expect(comparison.unchanged).toHaveLength(1);
    expect(comparison.added).toEqual([]);
    expect(comparison.removed).toEqual([]);
    expect(detectStaleDiff(after, before)).toMatchObject({
      stale: true,
      targetMoved: false,
      changedHunks: 1,
      addedHunks: 0,
      removedHunks: 0,
    });
    const moved = { ...after, targetMoved: true };
    expect(detectStaleDiff(moved)).toMatchObject({ stale: true, targetMoved: true });
    expect(detectStaleDiff(after, after)).toMatchObject({ stale: false });
  });

  it("detects stale comments against missing files, hunks and lines", () => {
    const diff = fixtureDiff();
    expect(getReviewCommentStaleness(diff, fixtureComment())).toEqual({
      stale: false,
      reason: null,
    });
    expect(getReviewCommentStaleness(diff, fixtureComment({ filePath: "src/missing.ts" }))).toEqual(
      { stale: true, reason: "file_missing" },
    );
    expect(getReviewCommentStaleness(diff, fixtureComment({ hunkId: "h_cccccccccccc" }))).toEqual({
      stale: true,
      reason: "hunk_missing",
    });
    expect(getReviewCommentStaleness(diff, fixtureComment({ line: 99 }))).toEqual({
      stale: true,
      reason: "line_missing",
    });
    expect(isReviewCommentStale(diff, fixtureComment({ hunkId: null, line: 50 }))).toBe(true);
    expect(
      computeStaleCommentIds(diff, [
        fixtureComment(),
        fixtureComment({ id: "cmd_2", filePath: "README.md" }),
      ]),
    ).toEqual(["cmd_2"]);
  });
});

describe("review comment repository", () => {
  async function seedTask(handle: DbHandle) {
    const now = "2026-01-01T00:00:00.000Z";
    handle.raw.exec(`
      INSERT INTO projects (id, name, root_path, base_branch, output_language, agent_default, created_at, updated_at)
      VALUES ('prj_review', 'Review', '/tmp/review', 'main', 'en', 'builtin', '${now}', '${now}');
    `);
    return createTask(handle.db, "prj_review", {
      title: "Review task",
      description: "Review changes",
      acceptance: ["Reviewed"],
      priority: 1,
      estimateRuns: 1,
      requirementIds: [],
      filesHint: [],
      dependsOn: [],
    });
  }

  it("creates, lists, updates, resolves and deletes comments", async () => {
    const handle = openDb();
    const task = await seedTask(handle);
    const comment = await createReviewComment(handle.db, {
      taskId: task.id,
      filePath: "src/app.ts",
      hunkId: "h_aaaaaaaaaaaa",
      line: 2,
      body: "  Please rename  ",
    });
    expect(comment.body).toBe("Please rename");
    expect(comment.author).toBe("user");
    expect(comment.resolved).toBe(false);
    expect(comment.stale).toBe(false);

    const updated = await updateReviewComment(handle.db, comment.id, {
      body: "Updated comment",
      resolved: true,
    });
    expect(updated).toMatchObject({ body: "Updated comment", resolved: true });
    expect(await listReviewComments(handle.db, task.id)).toHaveLength(0);
    expect(await listReviewComments(handle.db, task.id, { includeResolved: true })).toHaveLength(1);

    await updateReviewComment(handle.db, comment.id, { resolved: false });
    expect(await listReviewComments(handle.db, task.id)).toHaveLength(1);

    expect(await deleteReviewComment(handle.db, comment.id)).toBe(true);
    expect(await deleteReviewComment(handle.db, comment.id)).toBe(false);
  });

  it("rejects unsafe paths and empty bodies and syncs stale flags", async () => {
    const handle = openDb();
    const task = await seedTask(handle);
    await expect(
      createReviewComment(handle.db, {
        taskId: task.id,
        filePath: "../escape.ts",
        body: "unsafe",
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(
      createReviewComment(handle.db, {
        taskId: task.id,
        filePath: "src/app.ts",
        body: "   ",
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    const kept = await createReviewComment(handle.db, {
      taskId: task.id,
      filePath: "src/app.ts",
      hunkId: "h_aaaaaaaaaaaa",
      line: 2,
      body: "Still valid",
    });
    const stale = await createReviewComment(handle.db, {
      taskId: task.id,
      filePath: "src/gone.ts",
      body: "Gone file",
    });
    const refreshed = await syncReviewCommentStaleness(handle.db, task.id, fixtureDiff());
    expect(refreshed.find((comment) => comment.id === kept.id)?.stale).toBe(false);
    expect(refreshed.find((comment) => comment.id === stale.id)?.stale).toBe(true);
  });
});
