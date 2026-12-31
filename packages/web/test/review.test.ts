import type { DiffFile, DiffHunk, TaskDiff } from "@ekatools/shared";
import { describe, expect, it } from "vitest";
import {
  buildInitialSelections,
  decisionsFromSelections,
  filterDiffFiles,
  formatDiffStat,
  mergeStrategyLabel,
  reviewCommentCounts,
  type Selections,
  splitHunkLineColumns,
  splitHunkLines,
  toggleFile,
  toggleHunk,
  wrapDiffText,
} from "../src/lib/review";

function hunk(id: string, lines: string[]): DiffHunk {
  return {
    id,
    header: `@@ hunk ${id}`,
    oldStart: 1,
    oldLines: lines.length,
    newStart: 1,
    newLines: lines.length,
    lines,
  };
}

function file(path: string, hunks: DiffHunk[], overrides: Partial<DiffFile> = {}): DiffFile {
  return {
    path,
    oldPath: null,
    change: "modified",
    binary: false,
    sizeBytes: 12,
    additions: hunks.reduce(
      (sum, hunk) => sum + hunk.lines.filter((line) => line.startsWith("+")).length,
      0,
    ),
    deletions: hunks.reduce(
      (sum, hunk) => sum + hunk.lines.filter((line) => line.startsWith("-")).length,
      0,
    ),
    hunks,
    ...overrides,
  };
}

function diff(files: DiffFile[], overrides: Partial<TaskDiff> = {}): TaskDiff {
  return {
    taskId: "T-01",
    branch: "eka/t-01",
    baseSha: "a".repeat(40),
    targetBranch: "main",
    targetSha: "b".repeat(40),
    targetMoved: false,
    files,
    additions: files.reduce((sum, file) => sum + file.additions, 0),
    deletions: files.reduce((sum, file) => sum + file.deletions, 0),
    ...overrides,
  };
}

const sample = diff([
  file("src/a.ts", [hunk("h_aaa1", ["+added"]), hunk("h_aaa2", ["-removed"])]),
  file("src/b.ts", [hunk("h_bbb1", ["+x"])]),
]);

describe("buildInitialSelections", () => {
  it("marks every hunk of every file as selected", () => {
    expect(buildInitialSelections(sample)).toEqual({
      "src/a.ts": ["h_aaa1", "h_aaa2"],
      "src/b.ts": ["h_bbb1"],
    });
  });

  it("returns an empty object for a diff with no files", () => {
    expect(buildInitialSelections(diff([]))).toEqual({});
  });
});

describe("toggleHunk", () => {
  it("deselects a selected hunk", () => {
    const selections = toggleHunk({ "src/a.ts": ["h_aaa1", "h_aaa2"] }, "src/a.ts", "h_aaa1");
    expect(selections).toEqual({ "src/a.ts": ["h_aaa2"] });
  });

  it("selects an unselected hunk", () => {
    const selections = toggleHunk({ "src/a.ts": ["h_aaa2"] }, "src/a.ts", "h_aaa1");
    expect([...(selections["src/a.ts"] ?? [])].sort()).toEqual(["h_aaa1", "h_aaa2"]);
  });

  it("does not mutate the input", () => {
    const before: Selections = { "src/a.ts": ["h_aaa1"] };
    toggleHunk(before, "src/a.ts", "h_aaa1");
    expect(before).toEqual({ "src/a.ts": ["h_aaa1"] });
  });

  it("ignores unknown paths", () => {
    const before: Selections = { "src/a.ts": ["h_aaa1"] };
    expect(toggleHunk(before, "src/missing.ts", "h_xxx1")).toEqual(before);
  });
});

describe("toggleFile", () => {
  it("selects all hunks of a file when none are selected", () => {
    const selections = toggleFile(sample, { "src/a.ts": [] }, "src/a.ts");
    expect(selections).toEqual({ "src/a.ts": ["h_aaa1", "h_aaa2"] });
  });

  it("clears a file when it is partially selected", () => {
    const selections = toggleFile(sample, { "src/a.ts": ["h_aaa2"] }, "src/a.ts");
    expect(selections).toEqual({ "src/a.ts": [] });
  });

  it("clears a fully selected file", () => {
    const selections = toggleFile(sample, { "src/a.ts": ["h_aaa1", "h_aaa2"] }, "src/a.ts");
    expect(selections).toEqual({ "src/a.ts": [] });
  });
});

describe("decisionsFromSelections", () => {
  it("uses 'all' when every hunk of a file is selected", () => {
    const decisions = decisionsFromSelections(sample, buildInitialSelections(sample));
    expect(decisions).toEqual([
      { path: "src/a.ts", hunks: "all" },
      { path: "src/b.ts", hunks: "all" },
    ]);
  });

  it("uses an empty array when no hunk is selected", () => {
    const decisions = decisionsFromSelections(sample, {
      "src/a.ts": [],
      "src/b.ts": [],
    });
    expect(decisions).toEqual([
      { path: "src/a.ts", hunks: [] },
      { path: "src/b.ts", hunks: [] },
    ]);
  });

  it("lists hunk ids in file order for partial selections", () => {
    const decisions = decisionsFromSelections(sample, {
      "src/a.ts": ["h_aaa2"],
      "src/b.ts": ["h_bbb1"],
    });
    expect(decisions).toEqual([
      { path: "src/a.ts", hunks: ["h_aaa2"] },
      { path: "src/b.ts", hunks: "all" },
    ]);
  });

  it("keeps diff file order even when selection keys are inserted out of order", () => {
    const decisions = decisionsFromSelections(sample, {
      "src/b.ts": ["h_bbb1"],
      "src/a.ts": ["h_aaa1"],
    });
    expect(decisions.map((decision) => decision.path)).toEqual(["src/a.ts", "src/b.ts"]);
  });

  it("treats binary files without hunks as all-or-nothing", () => {
    const binary = diff([
      file("img.png", [], { binary: true, additions: 0, deletions: 0, sizeBytes: null }),
    ]);
    expect(decisionsFromSelections(binary, buildInitialSelections(binary))).toEqual([
      { path: "img.png", hunks: "all" },
    ]);
    expect(decisionsFromSelections(binary, { "img.png": [] })).toEqual([
      { path: "img.png", hunks: [] },
    ]);
  });
});

describe("formatDiffStat", () => {
  it("formats file additions and deletions", () => {
    const target = file("src/a.ts", [hunk("h_aaa1", ["+one", "+two", "-old", " context"])]);
    expect(formatDiffStat(target)).toBe("+2 -1");
  });

  it("pluralizes files for a whole diff", () => {
    expect(formatDiffStat(sample)).toBe("+2 files, -1 files");
    expect(formatDiffStat(diff([]))).toBe("+0 files, -0 files");
  });
});

describe("splitHunkLines", () => {
  it("classifies added, removed, context, and header-only lines", () => {
    expect(splitHunkLines(["+add", "-del", " ctx", "@@ meta", ""])).toEqual([
      { kind: "add", line: "+add" },
      { kind: "del", line: "-del" },
      { kind: "context", line: " ctx" },
      { kind: "context", line: "@@ meta" },
      { kind: "context", line: "" },
    ]);
  });
});

describe("mergeStrategyLabel", () => {
  it("labels every strategy", () => {
    expect(mergeStrategyLabel("squash")).toBe("Squash into one commit");
    expect(mergeStrategyLabel("merge")).toBe("Merge commit (--no-ff)");
    expect(mergeStrategyLabel("rebase")).toBe("Rebase then fast-forward");
    expect(mergeStrategyLabel("patch-only")).toBe("Write patch, keep review");
  });
});

describe("filterDiffFiles and wrapping", () => {
  it("filters files by substring, glob, old path and comma list", () => {
    expect(filterDiffFiles(sample, "a.ts").map((file) => file.path)).toEqual(["src/a.ts"]);
    expect(filterDiffFiles(sample, "src/*.ts").map((file) => file.path)).toEqual([
      "src/a.ts",
      "src/b.ts",
    ]);
    expect(filterDiffFiles(sample, "missing, b.ts").map((file) => file.path)).toEqual(["src/b.ts"]);
    expect(filterDiffFiles(sample, "")).toHaveLength(2);
    const renamed = diff([file("src/new.ts", [], { oldPath: "src/old.ts", change: "renamed" })]);
    expect(filterDiffFiles(renamed, "old.ts")).toHaveLength(1);
  });

  it("wraps text at width and preserves short lines", () => {
    expect(wrapDiffText("abcdef", 2)).toEqual(["ab", "cd", "ef"]);
    expect(wrapDiffText("hello", 20)).toEqual(["hello"]);
    expect(wrapDiffText("hello")).toEqual(["hello"]);
  });
});

describe("splitHunkLineColumns", () => {
  it("pairs deletions and additions beside context with line numbers", () => {
    const rows = splitHunkLineColumns(hunk("h_1", ["-old", "+new", "+extra", " ctx"]));
    expect(rows).toEqual([
      {
        left: { kind: "del", lineNumber: 1, text: "-old" },
        right: { kind: "add", lineNumber: 1, text: "+new" },
      },
      {
        left: null,
        right: { kind: "add", lineNumber: 2, text: "+extra" },
      },
      {
        left: { kind: "context", lineNumber: 2, text: " ctx" },
        right: { kind: "context", lineNumber: 3, text: " ctx" },
      },
    ]);
  });
});

describe("reviewCommentCounts", () => {
  it("counts total, open, and stale comments", () => {
    const base = {
      taskId: "T-01",
      filePath: "src/a.ts",
      hunkId: "h_aaa1",
      line: 1,
      body: "note",
      author: "user",
      createdAt: "2027-01-01T00:00:00.000Z",
      updatedAt: "2027-01-01T00:00:00.000Z",
    };
    expect(
      reviewCommentCounts([
        { ...base, id: "c1", resolved: false, stale: false },
        { ...base, id: "c2", resolved: false, stale: true },
        { ...base, id: "c3", resolved: true, stale: true },
      ]),
    ).toEqual({ total: 3, open: 2, stale: 1 });
  });
});
