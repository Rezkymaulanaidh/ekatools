import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type ApprovalDecision,
  type DiffFile,
  EkaError,
  MANAGED_GITIGNORE_BLOCK,
  type TaskDiff,
} from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../../src/db/client";
import { runMigrations } from "../../src/db/migrations";
import { insertProject, type ProjectRow } from "../../src/db/repositories/projects";
import { createTask, updateTask } from "../../src/db/repositories/tasks";
import {
  buildApprovedPatch,
  computeTaskDiff,
  hunkIdFor,
  parseUnifiedDiff,
} from "../../src/workspace/diff";
import { startTaskWorktree } from "../../src/workspace/manager";
import { runGit as gitCli, makeGitRepo, makeTempDir, removeDir } from "../helpers";

const dirs: string[] = [];
const handles: DbHandle[] = [];

function must<T>(value: T | null | undefined, label = "value"): T {
  if (value === null || value === undefined) throw new Error(`Missing ${label}`);
  return value;
}

function tempDir(prefix = "ekatools-diff-"): string {
  const dir = makeTempDir(prefix);
  dirs.push(dir);
  return dir;
}

function openDb(dir: string): DbHandle {
  const handle = createDb(join(dir, "state.db"));
  handles.push(handle);
  return handle;
}

function makeIgnoredRepo(dir: string): void {
  makeGitRepo(dir);
  writeFileSync(join(dir, ".gitignore"), `${MANAGED_GITIGNORE_BLOCK}\n`);
  gitCli(dir, ["add", ".gitignore"]);
  gitCli(dir, ["-c", "commit.gpgsign=false", "commit", "-m", "chore: ignore ekatools"]);
}

async function setup(repoDir: string): Promise<{ handle: DbHandle; project: ProjectRow }> {
  const handle = openDb(tempDir("ekatools-diff-db-"));
  runMigrations(handle.raw);
  const project = await insertProject(handle.db, {
    id: "prj_1",
    name: "Demo",
    rootPath: repoDir,
    baseBranch: "main",
    outputLanguage: "en",
    agentDefault: "builtin",
    modelDefault: null,
    budgetTokens: 200000,
    autoApprove: false,
  });
  return { handle, project };
}

async function startTask(handle: DbHandle, project: ProjectRow, id = "T-01", title = "Diff task") {
  const task = await createTask(handle.db, project.id, {
    id,
    title,
    description: "desc",
    acceptance: ["ok"],
    priority: 2,
    estimateRuns: 1,
    requirementIds: [],
    filesHint: [],
    dependsOn: [],
  });
  return startTaskWorktree({ db: handle.db, project, task });
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of dirs.splice(0)) removeDir(dir);
});

const THREE_HUNK_RAW = `${[
  "diff --git a/src/a.ts b/src/a.ts",
  "index 1111111..2222222 100644",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,3 +1,4 @@ function one",
  " a",
  " b",
  " c",
  "+d",
  "@@ -10,2 +11,3 @@ function two",
  " e",
  "+f",
  "@@ -20,3 +22,2 @@ function three",
  " g",
  "-h",
  " i",
].join("\n")}\n`;

function wrapDiff(files: DiffFile[]): TaskDiff {
  const additions = files.reduce((sum, file) => sum + file.additions, 0);
  const deletions = files.reduce((sum, file) => sum + file.deletions, 0);
  return {
    taskId: "T-01",
    branch: "eka/T-01-diff-task",
    baseSha: "a".repeat(40),
    targetBranch: "main",
    targetSha: "a".repeat(40),
    targetMoved: false,
    files,
    additions,
    deletions,
  };
}

describe("parseUnifiedDiff", () => {
  it("parses modified files, hunk coordinates, lines and totals", () => {
    const parsed = parseUnifiedDiff(THREE_HUNK_RAW);
    expect(parsed.additions).toBe(2);
    expect(parsed.deletions).toBe(1);
    expect(parsed.files).toHaveLength(1);

    const file = must(parsed.files[0], "file");
    expect(file).toMatchObject({
      path: "src/a.ts",
      oldPath: null,
      change: "modified",
      binary: false,
      sizeBytes: null,
      additions: 2,
      deletions: 1,
    });
    expect(file.hunks).toHaveLength(3);
    expect(file.hunks[0]).toMatchObject({
      header: "@@ -1,3 +1,4 @@ function one",
      oldStart: 1,
      oldLines: 3,
      newStart: 1,
      newLines: 4,
      lines: [" a", " b", " c", "+d"],
    });
    expect(file.hunks[1]).toMatchObject({ oldStart: 10, oldLines: 2, newStart: 11, newLines: 3 });
    expect(file.hunks[2]).toMatchObject({
      oldStart: 20,
      oldLines: 3,
      newStart: 22,
      newLines: 2,
      lines: [" g", "-h", " i"],
    });
    for (const hunk of file.hunks) {
      expect(hunk.id).toMatch(/^h_[0-9a-f]{12}$/);
    }
  });

  it("derives stable hunk ids from path and coordinates", () => {
    const parsed = parseUnifiedDiff(THREE_HUNK_RAW);
    const hunk = must(must(parsed.files[0], "file").hunks[0], "hunk");
    const expectedTuple = createHash("sha256")
      .update(["src/a.ts", "1", "3", "1", "4"].join("\0"))
      .digest("hex")
      .slice(0, 12);
    expect(hunk.id).toBe(`h_${expectedTuple}`);
    expect(hunkIdFor("src/a.ts", 1, 3, 1, 4)).toBe(hunk.id);

    const rerendered = parseUnifiedDiff(
      THREE_HUNK_RAW.replace("index 1111111..2222222 100644", "index 3333333..4444444 100644"),
    );
    const rerenderedFile = must(rerendered.files[0], "rerendered");
    const parsedFile = must(parsed.files[0], "parsed");
    expect(rerenderedFile.hunks.map((item) => item.id)).toEqual(
      parsedFile.hunks.map((item) => item.id),
    );
    expect(hunkIdFor("src/b.ts", 1, 3, 1, 4)).not.toBe(hunk.id);
    expect(hunkIdFor("src/a.ts", 2, 3, 1, 4)).not.toBe(hunk.id);

    const duplicateTupleRaw = [
      "diff --git a/src/dup.ts b/src/dup.ts",
      "--- a/src/dup.ts",
      "+++ b/src/dup.ts",
      "@@ -1 +1 @@",
      "-a",
      "+b",
      "@@ -1 +1 @@",
      "-c",
      "+d",
    ].join("\n");
    const dup = must(parseUnifiedDiff(duplicateTupleRaw).files[0], "dup");
    expect(dup.hunks).toHaveLength(2);
    const firstDup = must(dup.hunks[0], "first dup hunk");
    expect(firstDup.id).toBe(hunkIdFor("src/dup.ts", 1, 1, 1, 1));
    expect(must(dup.hunks[1], "second dup hunk").id).toBe(`${firstDup.id}-2`);
  });

  it("parses added, deleted, renamed and mode-only changes", () => {
    const addedRaw = [
      "diff --git a/new.txt b/new.txt",
      "new file mode 100644",
      "index 0000000..1111111",
      "--- /dev/null",
      "+++ b/new.txt",
      "@@ -0,0 +1,2 @@",
      "+one",
      "+two",
    ].join("\n");
    const added = parseUnifiedDiff(addedRaw);
    expect(added.files[0]).toMatchObject({
      path: "new.txt",
      oldPath: null,
      change: "added",
      additions: 2,
      deletions: 0,
    });
    expect(must(added.files[0], "added file").hunks[0]).toMatchObject({
      oldStart: 0,
      oldLines: 0,
      newStart: 1,
      newLines: 2,
    });

    const deletedRaw = [
      "diff --git a/old.txt b/old.txt",
      "deleted file mode 100755",
      "--- a/old.txt",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
      "-one",
      "-two",
    ].join("\n");
    const deleted = parseUnifiedDiff(deletedRaw);
    expect(deleted.files[0]).toMatchObject({
      path: "old.txt",
      oldPath: null,
      change: "deleted",
      additions: 0,
      deletions: 2,
    });

    const renamedRaw = [
      "diff --git a/old-name.ts b/new-name.ts",
      "similarity index 80%",
      "rename from old-name.ts",
      "rename to new-name.ts",
      "index 1234567..89abcde 100644",
      "--- a/old-name.ts",
      "+++ b/new-name.ts",
      "@@ -1,2 +1,2 @@",
      " context",
      "-x",
      "+y",
    ].join("\n");
    const renamed = parseUnifiedDiff(renamedRaw);
    expect(renamed.files[0]).toMatchObject({
      path: "new-name.ts",
      oldPath: "old-name.ts",
      change: "renamed",
      additions: 1,
      deletions: 1,
    });

    const modeOnlyRaw = ["diff --git a/run.sh b/run.sh", "old mode 100644", "new mode 100755"].join(
      "\n",
    );
    const modeOnly = parseUnifiedDiff(modeOnlyRaw);
    expect(modeOnly.files[0]).toMatchObject({
      path: "run.sh",
      change: "modified",
      binary: false,
      additions: 0,
      deletions: 0,
      hunks: [],
    });
  });

  it("parses binary diff summaries and skips binary patch payloads", () => {
    const binarySummary = [
      "diff --git a/logo.png b/logo.png",
      "index 1111111..2222222 100644",
      "Binary files a/logo.png and b/logo.png differ",
    ].join("\n");
    const summary = parseUnifiedDiff(binarySummary, { binarySizes: { "logo.png": 512 } });
    expect(summary.files[0]).toMatchObject({
      path: "logo.png",
      change: "modified",
      binary: true,
      sizeBytes: 512,
      additions: 0,
      deletions: 0,
      hunks: [],
    });

    const binaryPatch = [
      "diff --git a/asset.bin b/asset.bin",
      "new file mode 100644",
      "index 0000000..abcdef0",
      "GIT binary patch",
      "literal 4",
      "LcmZQzWcm*P0SW;F",
      "",
      "literal 0",
      "HcmV?d00001",
      "",
      "diff --git a/src/after.ts b/src/after.ts",
      "--- a/src/after.ts",
      "+++ b/src/after.ts",
      "@@ -1 +1 @@",
      "-old",
      "+new",
    ].join("\n");
    const parsed = parseUnifiedDiff(binaryPatch);
    expect(parsed.files).toHaveLength(2);
    expect(parsed.files[0]).toMatchObject({
      path: "asset.bin",
      change: "added",
      binary: true,
      sizeBytes: 4,
      hunks: [],
    });
    expect(parsed.files[1]).toMatchObject({
      path: "src/after.ts",
      change: "modified",
      binary: false,
    });
    expect(JSON.stringify(parsed)).not.toContain("GIT binary patch");
    expect(JSON.stringify(parsed)).not.toContain("LcmZQz");
  });

  it("handles hunk headers without counts, no-newline markers and empty input", () => {
    const raw = [
      "diff --git a/one.txt b/one.txt",
      "--- a/one.txt",
      "+++ b/one.txt",
      "@@ -3 +3 @@",
      "-three",
      "\\ No newline at end of file",
      "+three!",
      "\\ No newline at end of file",
    ].join("\n");
    const parsed = parseUnifiedDiff(raw);
    expect(parsed.additions).toBe(1);
    expect(parsed.deletions).toBe(1);
    expect(must(parsed.files[0], "parsed file").hunks[0]).toMatchObject({
      oldStart: 3,
      oldLines: 1,
      newStart: 3,
      newLines: 1,
      lines: ["-three", "\\ No newline at end of file", "+three!", "\\ No newline at end of file"],
    });
    expect(parseUnifiedDiff("")).toEqual({ files: [], additions: 0, deletions: 0 });
  });
});

describe("buildApprovedPatch", () => {
  it("returns every original section when decisions are omitted", () => {
    const parsed = parseUnifiedDiff(THREE_HUNK_RAW);
    const diff = wrapDiff(parsed.files);
    const built = buildApprovedPatch(diff, undefined);
    expect(built.patch).toBe(THREE_HUNK_RAW);
    expect(built.approvedFiles).toEqual(["src/a.ts"]);
    expect(built.rejectedFiles).toEqual([]);
    expect(built.approvedHunks).toEqual({ "src/a.ts": "all" });
  });

  it("reconstructs partial patches with adjusted new line numbers", () => {
    const parsed = parseUnifiedDiff(THREE_HUNK_RAW);
    const file = must(parsed.files[0], "file");
    const first = must(file.hunks[0], "first hunk");
    const second = must(file.hunks[1], "second hunk");
    const third = must(file.hunks[2], "third hunk");
    const diff = wrapDiff(parsed.files);

    const selected = buildApprovedPatch(diff, [{ path: "src/a.ts", hunks: [first.id, third.id] }]);
    expect(selected.approvedFiles).toEqual(["src/a.ts"]);
    expect(selected.rejectedFiles).toEqual([]);
    expect(selected.approvedHunks).toEqual({ "src/a.ts": [first.id, third.id] });
    expect(selected.patch).toBe(
      `${[
        "diff --git a/src/a.ts b/src/a.ts",
        "index 1111111..2222222 100644",
        "--- a/src/a.ts",
        "+++ b/src/a.ts",
        "@@ -1,3 +1,4 @@ function one",
        " a",
        " b",
        " c",
        "+d",
        "@@ -20,3 +21,2 @@ function three",
        " g",
        "-h",
        " i",
      ].join("\n")}\n`,
    );
    expect(selected.patch).not.toContain("+f");

    const onlyThird = buildApprovedPatch(diff, [{ path: "src/a.ts", hunks: [third.id] }]);
    expect(onlyThird.patch).toContain("@@ -20,3 +20,2 @@ function three\n");
    expect(onlyThird.patch).not.toContain("+d");
    expect(onlyThird.patch).not.toContain("+f");

    const onlySecond = buildApprovedPatch(diff, [{ path: "src/a.ts", hunks: [second.id] }]);
    expect(onlySecond.patch).toContain("@@ -10,2 +10,3 @@ function two\n");
    expect(onlySecond.patch).toContain("+f\n");
  });

  it("keeps the original section when all hunks are selected explicitly", () => {
    const parsed = parseUnifiedDiff(THREE_HUNK_RAW);
    const allIds = must(parsed.files[0], "file").hunks.map((hunk) => hunk.id);
    const built = buildApprovedPatch(wrapDiff(parsed.files), [{ path: "src/a.ts", hunks: allIds }]);
    expect(built.patch).toBe(THREE_HUNK_RAW);
    expect(built.approvedHunks).toEqual({ "src/a.ts": allIds });

    const allLiteral = buildApprovedPatch(wrapDiff(parsed.files), [
      { path: "src/a.ts", hunks: "all" },
    ]);
    expect(allLiteral.patch).toBe(THREE_HUNK_RAW);
  });

  it("treats omitted files and empty hunk lists as rejected", () => {
    const raw = `${THREE_HUNK_RAW}${[
      "diff --git a/src/b.ts b/src/b.ts",
      "--- a/src/b.ts",
      "+++ b/src/b.ts",
      "@@ -1 +1 @@",
      "-b",
      "+b2",
    ].join("\n")}\n`;
    const parsed = parseUnifiedDiff(raw);
    const diff = wrapDiff(parsed.files);

    const omitted = buildApprovedPatch(diff, [{ path: "src/a.ts", hunks: "all" }]);
    expect(omitted.approvedFiles).toEqual(["src/a.ts"]);
    expect(omitted.rejectedFiles).toEqual(["src/b.ts"]);
    expect(omitted.patch).not.toContain("src/b.ts");

    const emptyList = buildApprovedPatch(diff, [
      { path: "src/a.ts", hunks: [] },
      { path: "src/b.ts", hunks: "all" },
    ]);
    expect(emptyList.approvedFiles).toEqual(["src/b.ts"]);
    expect(emptyList.rejectedFiles).toEqual(["src/a.ts"]);
    expect(emptyList.approvedHunks["src/a.ts"]).toEqual([]);
    expect(emptyList.patch).toContain("src/b.ts");
    expect(emptyList.patch).not.toContain("src/a.ts");

    const none = buildApprovedPatch(diff, []);
    expect(none.approvedFiles).toEqual([]);
    expect(none.rejectedFiles).toEqual(["src/a.ts", "src/b.ts"]);
    expect(none.patch).toBe("");
  });

  it("supports binary and rename-only files only with all or empty hunks", () => {
    const raw = [
      "diff --git a/logo.png b/logo.png",
      "index 1111111..2222222 100644",
      "GIT binary patch",
      "literal 4",
      "LcmZQzWcm*P0SW;F",
      "",
      "diff --git a/old.ts b/new.ts",
      "similarity index 100%",
      "rename from old.ts",
      "rename to new.ts",
    ].join("\n");
    const parsed = parseUnifiedDiff(raw, { binarySizes: { "logo.png": 4 } });
    const diff = wrapDiff(parsed.files);

    const all = buildApprovedPatch(diff, [
      { path: "logo.png", hunks: "all" },
      { path: "new.ts", hunks: "all" },
    ]);
    expect(all.patch).toBe(`${raw}\n`);
    expect(all.approvedFiles).toEqual(["logo.png", "new.ts"]);

    const rejectedBinary = buildApprovedPatch(diff, [
      { path: "logo.png", hunks: [] },
      { path: "new.ts", hunks: "all" },
    ]);
    expect(rejectedBinary.rejectedFiles).toEqual(["logo.png"]);
    expect(rejectedBinary.patch).not.toContain("GIT binary patch");

    expect(() =>
      buildApprovedPatch(diff, [{ path: "logo.png", hunks: ["h_000000000000"] }]),
    ).toThrow(EkaError);
  });

  it("reconstructs headers for manually constructed diffs", () => {
    const manualFile: DiffFile = {
      path: "docs/new.md",
      oldPath: null,
      change: "added",
      binary: false,
      sizeBytes: null,
      additions: 1,
      deletions: 0,
      hunks: [
        {
          id: "h_aaaaaaaaaaaa",
          header: "@@ -0,0 +1 @@",
          oldStart: 0,
          oldLines: 0,
          newStart: 1,
          newLines: 1,
          lines: ["+hi"],
        },
      ],
    };
    const built = buildApprovedPatch(wrapDiff([manualFile]), undefined);
    expect(built.patch).toBe(
      `${[
        "diff --git a/docs/new.md b/docs/new.md",
        "new file mode 100644",
        "--- /dev/null",
        "+++ b/docs/new.md",
        "@@ -0,0 +1 @@",
        "+hi",
      ].join("\n")}\n`,
    );

    const renamed: DiffFile = {
      path: "new.ts",
      oldPath: "old.ts",
      change: "renamed",
      binary: false,
      sizeBytes: null,
      additions: 0,
      deletions: 0,
      hunks: [],
    };
    const renamedPatch = buildApprovedPatch(wrapDiff([renamed]), undefined).patch;
    expect(renamedPatch).toContain("rename from old.ts\nrename to new.ts\n");

    const binaryOnly: DiffFile = {
      path: "image.png",
      oldPath: null,
      change: "deleted",
      binary: true,
      sizeBytes: null,
      additions: 0,
      deletions: 0,
      hunks: [],
    };
    const binaryPatch = buildApprovedPatch(wrapDiff([binaryOnly]), undefined).patch;
    expect(binaryPatch).toContain("Binary files a/image.png and /dev/null differ\n");
  });

  it("rejects invalid, duplicate, unknown paths and unknown hunks", () => {
    const parsed = parseUnifiedDiff(
      `${THREE_HUNK_RAW}${[
        "diff --git a/logo.png b/logo.png",
        "Binary files a/logo.png and b/logo.png differ",
      ].join("\n")}\n`,
    );
    const diff = wrapDiff(parsed.files);
    const firstHunkId = must(must(parsed.files[0], "file").hunks[0], "hunk").id;

    const capture = (decisions: ApprovalDecision[]) => {
      try {
        buildApprovedPatch(diff, decisions);
        throw new Error("expected buildApprovedPatch to throw");
      } catch (error) {
        expect(error).toBeInstanceOf(EkaError);
        const eka = error as EkaError;
        expect(eka.code).toBe("VALIDATION_ERROR");
        return eka.details as Record<string, string[]>;
      }
    };

    const traversal = capture([{ path: "../outside.txt", hunks: "all" }]);
    expect(traversal.invalidPaths).toContain("../outside.txt");

    const absolute = capture([{ path: "/etc/passwd", hunks: "all" }]);
    expect(absolute.invalidPaths).toContain("/etc/passwd");

    const unknownPath = capture([{ path: "missing.ts", hunks: "all" }]);
    expect(unknownPath.unknownPaths).toContain("missing.ts");

    const duplicate = capture([
      { path: "src/a.ts", hunks: "all" },
      { path: "src/a.ts", hunks: [firstHunkId] },
    ]);
    expect(duplicate.duplicatePaths).toContain("src/a.ts");

    const unknownHunk = capture([{ path: "src/a.ts", hunks: ["h_000000000000"] }]);
    expect(unknownHunk.unknownHunks).toEqual([{ path: "src/a.ts", hunkId: "h_000000000000" }]);

    const binaryHunks = capture([{ path: "logo.png", hunks: ["h_000000000000"] }]);
    expect(binaryHunks.binaryFilesWithHunks).toContain("logo.png");
  });
});

describe("computeTaskDiff", () => {
  it("diffs the recorded base against working tree, commits, untracked and binary files", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const started = await startTask(handle, project);
    const worktree = started.worktree.worktreePath;
    const baseSha = started.worktree.baseSha;

    const empty = await computeTaskDiff({ db: handle.db, project, task: started.task });
    expect(empty).toEqual({
      taskId: "T-01",
      branch: "eka/T-01-diff-task",
      baseSha,
      targetBranch: "main",
      targetSha: baseSha,
      targetMoved: false,
      files: [],
      additions: 0,
      deletions: 0,
    });

    writeFileSync(join(worktree, "README.md"), "# test\ntask edit\n");
    mkdirSync(join(worktree, "src"), { recursive: true });
    writeFileSync(join(worktree, "src/new.txt"), "hello\n");
    writeFileSync(join(worktree, "logo.bin"), Buffer.from([0, 1, 2, 3, 255]));
    writeFileSync(join(worktree, "committed.txt"), "committed\n");
    gitCli(worktree, ["add", "committed.txt"]);
    gitCli(worktree, ["-c", "commit.gpgsign=false", "commit", "-m", "task commit"]);

    const diff = await computeTaskDiff({ db: handle.db, project, task: started.task });
    expect(diff.targetMoved).toBe(false);
    expect(diff.baseSha).toBe(baseSha);
    expect(diff.targetSha).toBe(baseSha);
    const byPath = new Map(diff.files.map((file) => [file.path, file]));
    expect([...byPath.keys()].sort()).toEqual(
      ["README.md", "committed.txt", "logo.bin", "src/new.txt"].sort(),
    );

    const readme = must(byPath.get("README.md"), "README diff");
    expect(readme).toMatchObject({
      change: "modified",
      oldPath: null,
      binary: false,
      additions: 1,
      deletions: 0,
    });
    expect(readme.hunks).toHaveLength(1);
    expect(must(readme.hunks[0], "README hunk").lines).toContain("+task edit");

    expect(byPath.get("src/new.txt")).toMatchObject({
      change: "added",
      binary: false,
      additions: 1,
      deletions: 0,
    });
    expect(must(byPath.get("src/new.txt"), "new file").hunks[0]).toMatchObject({
      oldStart: 0,
      oldLines: 0,
      newStart: 1,
      newLines: 1,
      lines: ["+hello"],
    });
    expect(byPath.get("logo.bin")).toMatchObject({
      change: "added",
      binary: true,
      sizeBytes: 5,
      additions: 0,
      deletions: 0,
      hunks: [],
    });
    expect(byPath.get("committed.txt")).toMatchObject({
      change: "added",
      binary: false,
      additions: 1,
    });
    expect(diff.additions).toBe(3);
    expect(diff.deletions).toBe(0);
    expect(JSON.stringify(diff)).not.toContain("GIT binary patch");
    expect(JSON.stringify(diff)).not.toContain("LcmZ");

    const again = await computeTaskDiff({ db: handle.db, project, task: started.task });
    const readmeAgain = must(
      again.files.find((file) => file.path === "README.md"),
      "README diff again",
    );
    expect(must(readmeAgain.hunks[0], "again hunk").id).toBe(
      must(readme.hunks[0], "README hunk").id,
    );

    writeFileSync(join(dir, "elsewhere.txt"), "target moved\n");
    gitCli(dir, ["add", "elsewhere.txt"]);
    gitCli(dir, ["-c", "commit.gpgsign=false", "commit", "-m", "advance main"]);
    const moved = await computeTaskDiff({ db: handle.db, project, task: started.task });
    expect(moved.targetMoved).toBe(true);
    expect(moved.targetSha).toBe(gitCli(dir, ["rev-parse", "HEAD"]));
    expect(moved.baseSha).toBe(baseSha);
    expect(moved.files.map((file) => file.path)).toContain("README.md");
  });

  it("detects renames, deletions and deleted binary sizes", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    writeFileSync(join(dir, "old-name.txt"), "line one\nline two\nline three\nline four\n");
    writeFileSync(join(dir, "remove-me.txt"), "gone\n");
    writeFileSync(join(dir, "old.bin"), Buffer.from([0, 1, 2, 3]));
    gitCli(dir, ["add", "old-name.txt", "remove-me.txt", "old.bin"]);
    gitCli(dir, ["-c", "commit.gpgsign=false", "commit", "-m", "fixtures"]);
    const { handle, project } = await setup(dir);
    const started = await startTask(handle, project);
    const worktree = started.worktree.worktreePath;

    gitCli(worktree, ["mv", "old-name.txt", "new-name.txt"]);
    writeFileSync(
      join(worktree, "new-name.txt"),
      "line one\nline two\nline three\nline four changed\n",
    );
    rmSync(join(worktree, "remove-me.txt"));
    rmSync(join(worktree, "old.bin"));

    const diff = await computeTaskDiff({ db: handle.db, project, task: started.task });
    const byPath = new Map(diff.files.map((file) => [file.path, file]));
    expect(byPath.get("new-name.txt")).toMatchObject({
      path: "new-name.txt",
      oldPath: "old-name.txt",
      change: "renamed",
      binary: false,
    });
    expect(byPath.get("remove-me.txt")).toMatchObject({
      path: "remove-me.txt",
      change: "deleted",
      additions: 0,
      deletions: 1,
    });
    expect(byPath.get("old.bin")).toMatchObject({
      path: "old.bin",
      change: "deleted",
      binary: true,
      sizeBytes: null,
      hunks: [],
    });
  });

  it("rejects tasks without a valid worktree, base sha or tree", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const task = await createTask(handle.db, project.id, {
      id: "T-01",
      title: "No tree",
      description: "desc",
      acceptance: ["ok"],
      priority: 2,
      estimateRuns: 1,
      requirementIds: [],
      filesHint: [],
      dependsOn: [],
    });
    await expect(computeTaskDiff({ db: handle.db, project, task })).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
    await updateTask(handle.db, "T-01", {
      worktreePath: join(dir, ".ekatools", "worktrees", "T-01"),
    });
    await expect(computeTaskDiff({ db: handle.db, project, task })).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });

    const started = await startTask(handle, project, "T-02", "Bad sha");
    await updateTask(handle.db, "T-02", { baseSha: null });
    const badSha = { ...started.task, baseSha: null };
    await expect(computeTaskDiff({ db: handle.db, project, task: badSha })).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });

    removeDir(started.worktree.worktreePath);
    await expect(
      computeTaskDiff({ db: handle.db, project, task: started.task }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    const outside = { ...started.task, worktreePath: join(dir, "elsewhere") };
    mkdirSync(join(dir, "elsewhere"), { recursive: true });
    await expect(computeTaskDiff({ db: handle.db, project, task: outside })).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
  });
});
