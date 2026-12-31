import { rmSync } from "node:fs";
import type { ReviewCommentDto, TaskDiff } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { formatDiffHuman } from "../src/render/review";
import { seedProject } from "./fixtures";
import { parseErrorOutput, parseJsonOutput, runEka } from "./helpers";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function seeded(): Promise<{ dir: string; homeDir: string }> {
  const seededProject = await seedProject();
  dirs.push(seededProject.dir, seededProject.homeDir);
  return { dir: seededProject.dir, homeDir: seededProject.homeDir };
}

const sampleDiff: TaskDiff = {
  taskId: "T-01",
  branch: "eka/T-01-demo",
  baseSha: "a".repeat(40),
  targetBranch: "main",
  targetSha: "a".repeat(40),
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
          header: "@@ -0,0 +1 @@",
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

describe("review comment CLI actions", () => {
  it("adds, lists, resolves and deletes inline comments", async () => {
    const { dir, homeDir } = await seeded();
    const created = await runEka(
      [
        "review",
        "T-01",
        "--comment",
        "Rename this value",
        "--file",
        "src/app.ts",
        "--hunk",
        "h_aaaaaaaaaaaa",
        "--line",
        "2",
        "--json",
      ],
      { cwd: dir, homeDir, env: {} },
    );
    expect(created.code).toBe(0);
    const comment = parseJsonOutput<{ comment: ReviewCommentDto }>(created.stdout).comment;
    expect(comment).toMatchObject({
      taskId: "T-01",
      filePath: "src/app.ts",
      hunkId: "h_aaaaaaaaaaaa",
      line: 2,
      body: "Rename this value",
      resolved: false,
    });

    const listed = await runEka(["review", "T-01", "--comments", "--json"], {
      cwd: dir,
      homeDir,
      env: {},
    });
    expect(listed.code).toBe(0);
    expect(parseJsonOutput<{ comments: ReviewCommentDto[] }>(listed.stdout).comments).toHaveLength(
      1,
    );

    const humanList = await runEka(["review", "T-01", "--comments"], {
      cwd: dir,
      homeDir,
      env: {},
    });
    expect(humanList.code).toBe(0);
    expect(humanList.stdout).toContain("Rename this value");

    const resolved = await runEka(["review", "T-01", "--resolve-comment", comment.id, "--json"], {
      cwd: dir,
      homeDir,
      env: {},
    });
    expect(resolved.code).toBe(0);
    expect(parseJsonOutput<{ comment: ReviewCommentDto }>(resolved.stdout).comment.resolved).toBe(
      true,
    );

    const deleted = await runEka(["review", "T-01", "--delete-comment", comment.id, "--json"], {
      cwd: dir,
      homeDir,
      env: {},
    });
    expect(deleted.code).toBe(0);
    expect(parseJsonOutput<{ deleted: boolean; id: string }>(deleted.stdout)).toEqual({
      deleted: true,
      id: comment.id,
    });
  });

  it("validates comment flags", async () => {
    const { dir, homeDir } = await seeded();
    const missingFile = await runEka(["review", "T-01", "--comment", "orphan", "--json"], {
      cwd: dir,
      homeDir,
      env: {},
    });
    expect(missingFile.code).toBe(1);
    expect(parseErrorOutput(missingFile.stderr).error.code).toBe("VALIDATION_ERROR");

    const badHunk = await runEka(
      ["review", "T-01", "--comment", "note", "--file", "src/a.ts", "--hunk", "nope", "--json"],
      { cwd: dir, homeDir, env: {} },
    );
    expect(badHunk.code).toBe(1);
    expect(parseErrorOutput(badHunk.stderr).error.code).toBe("VALIDATION_ERROR");
  });
});

describe("formatDiffHuman upgrades", () => {
  it("filters files, wraps lines, renders split mode and inline comments", () => {
    const filtered = formatDiffHuman(sampleDiff, { filter: "README" });
    expect(filtered).toContain("README.md");
    expect(filtered).not.toContain("src/app.ts");

    const wrapped = formatDiffHuman(sampleDiff, { wrapWidth: 4 });
    expect(wrapped).toContain(" con");
    expect(wrapped).toContain("text");

    const split = formatDiffHuman(sampleDiff, { mode: "split" });
    expect(split).toContain("│");
    expect(split).toContain("old");
    expect(split).toContain("new");

    const comment: ReviewCommentDto = {
      id: "cmd_1",
      taskId: "T-01",
      filePath: "src/app.ts",
      hunkId: "h_aaaaaaaaaaaa",
      line: 2,
      body: "Check new line",
      author: "user",
      resolved: false,
      stale: false,
      createdAt: "2027-01-01T00:00:00.000Z",
      updatedAt: "2027-01-01T00:00:00.000Z",
    };
    const annotated = formatDiffHuman(sampleDiff, { comments: [comment] });
    expect(annotated).toContain("Check new line");
    expect(annotated).toContain("src/app.ts");
  });
});
