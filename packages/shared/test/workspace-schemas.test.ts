import { describe, expect, it } from "vitest";
import {
  approvalDecisionSchema,
  approveTaskRequestSchema,
  auditEventSchema,
  diffFileSchema,
  diffHunkSchema,
  isSafeRelativePath,
  rejectTaskRequestSchema,
  requestChangesRequestSchema,
  startTaskRequestSchema,
  taskBoardSchema,
  taskDiffSchema,
  workspacePrepareRequestSchema,
} from "../src/schemas/workspace";

const hunk = {
  id: "h_0123456789ab",
  header: "@@ -1,2 +1,3 @@",
  oldStart: 1,
  oldLines: 2,
  newStart: 1,
  newLines: 3,
  lines: [" context", "-old", "+new", "+extra"],
};

const file = {
  path: "src/index.ts",
  oldPath: null,
  change: "modified",
  binary: false,
  sizeBytes: null,
  additions: 2,
  deletions: 1,
  hunks: [hunk],
};

const task = {
  id: "T-01",
  projectId: "prj_1",
  title: "Build workspace",
  description: "Create worktrees.",
  acceptance: ["Worktree exists"],
  status: "review",
  priority: 2,
  estimateRuns: 1,
  requirementIds: ["R-01"],
  filesHint: ["src/index.ts"],
  dependsOn: [],
  branch: "eka/T-01-build-workspace",
  worktreePath: "/tmp/repo/.ekatools/worktrees/T-01",
  baseSha: "a".repeat(40),
  stale: false,
  createdAt: "2026-12-20T00:00:00.000Z",
  updatedAt: "2026-12-20T00:00:00.000Z",
};

const board = {
  projectId: "prj_1",
  counts: {
    backlog: 0,
    ready: 0,
    running: 0,
    review: 1,
    changes: 0,
    done: 0,
    blocked: 0,
    failed: 0,
    cancelled: 0,
  },
  progress: { done: 0, total: 1, percent: 0 },
  tasks: [
    {
      ...task,
      boardStatus: "review",
      blockedBy: [],
    },
  ],
};

describe("isSafeRelativePath", () => {
  it.each(["src/index.ts", ".gitignore", "docs/a b.md", "packages/core/src/workspace/diff.ts"])(
    "accepts %s",
    (path) => {
      expect(isSafeRelativePath(path)).toBe(true);
      expect(approvalDecisionSchema.safeParse({ path, hunks: "all" }).success).toBe(true);
    },
  );

  it.each([
    "",
    "../outside",
    "a/../b",
    "/etc/passwd",
    "C:\\Windows\\system.ini",
    "a\\b",
    "a//b",
    "a/./b",
    "./a",
    "a/",
    "a\0b",
  ])("rejects %j", (path) => {
    expect(isSafeRelativePath(path)).toBe(false);
    expect(approvalDecisionSchema.safeParse({ path, hunks: "all" }).success).toBe(false);
  });
});

describe("diffHunkSchema", () => {
  it("accepts a parsed hunk", () => {
    expect(diffHunkSchema.safeParse(hunk).success).toBe(true);
  });

  it("requires the stable hunk id format", () => {
    expect(diffHunkSchema.safeParse({ ...hunk, id: "h_XYZ" }).success).toBe(false);
    expect(diffHunkSchema.safeParse({ ...hunk, id: "h_0123456789a" }).success).toBe(false);
    expect(diffHunkSchema.safeParse({ ...hunk, id: "0123456789ab" }).success).toBe(false);
  });

  it("rejects unknown fields", () => {
    expect(diffHunkSchema.safeParse({ ...hunk, extra: true }).success).toBe(false);
  });
});

describe("diffFileSchema", () => {
  it("accepts a parsed file", () => {
    expect(diffFileSchema.safeParse(file).success).toBe(true);
  });

  it("accepts binary files without hunks and with a size", () => {
    const binary = {
      ...file,
      path: "assets/logo.png",
      change: "added",
      binary: true,
      sizeBytes: 512,
      additions: 0,
      deletions: 0,
      hunks: [],
    };
    expect(diffFileSchema.safeParse(binary).success).toBe(true);
  });

  it("rejects negative counts and unknown fields", () => {
    expect(diffFileSchema.safeParse({ ...file, additions: -1 }).success).toBe(false);
    expect(diffFileSchema.safeParse({ ...file, raw: "diff --git" }).success).toBe(false);
  });
});

describe("taskDiffSchema", () => {
  it("accepts a complete diff", () => {
    const diff = {
      taskId: "T-01",
      branch: "eka/T-01-build-workspace",
      baseSha: "a".repeat(40),
      targetBranch: "main",
      targetSha: "b".repeat(40),
      targetMoved: true,
      files: [file],
      additions: 2,
      deletions: 1,
    };
    expect(taskDiffSchema.safeParse(diff).success).toBe(true);
    expect(taskDiffSchema.safeParse({ ...diff, extra: 1 }).success).toBe(false);
  });
});

describe("approvalDecisionSchema", () => {
  it("accepts all or a hunk id list", () => {
    expect(approvalDecisionSchema.safeParse({ path: "src/a.ts", hunks: "all" }).success).toBe(true);
    expect(approvalDecisionSchema.safeParse({ path: "src/a.ts", hunks: [hunk.id] }).success).toBe(
      true,
    );
    expect(approvalDecisionSchema.safeParse({ path: "src/a.ts", hunks: [] }).success).toBe(true);
  });

  it("rejects unknown hunk id formats and unknown fields", () => {
    expect(
      approvalDecisionSchema.safeParse({ path: "src/a.ts", hunks: ["h_0123456789ab", "bad"] })
        .success,
    ).toBe(false);
    expect(
      approvalDecisionSchema.safeParse({ path: "src/a.ts", hunks: "all", extra: true }).success,
    ).toBe(false);
  });
});

describe("approveTaskRequestSchema", () => {
  it("accepts an empty request and a full request", () => {
    expect(approveTaskRequestSchema.safeParse({}).success).toBe(true);
    const request = {
      decisions: [{ path: "src/a.ts", hunks: "all" }],
      mergeStrategy: "squash",
      deleteWorktree: false,
      deleteBranch: false,
      message: "feat: custom",
      createPullRequest: true,
      pullRequest: {
        title: "Add feature",
        body: "Pull request body",
        draft: true,
        base: "main",
      },
    };
    expect(approveTaskRequestSchema.safeParse(request).success).toBe(true);
  });

  it("rejects duplicate decision paths", () => {
    const request = {
      decisions: [
        { path: "src/a.ts", hunks: "all" },
        { path: "src/a.ts", hunks: [] },
      ],
    };
    expect(approveTaskRequestSchema.safeParse(request).success).toBe(false);
  });

  it("rejects unknown strategies, empty messages and unknown fields", () => {
    expect(approveTaskRequestSchema.safeParse({ mergeStrategy: "octopus" }).success).toBe(false);
    expect(approveTaskRequestSchema.safeParse({ message: "   " }).success).toBe(false);
    expect(approveTaskRequestSchema.safeParse({ force: true }).success).toBe(false);
    expect(approveTaskRequestSchema.safeParse({ pullRequest: { title: "  " } }).success).toBe(
      false,
    );
    expect(approveTaskRequestSchema.safeParse({ pullRequest: { draft: "yes" } }).success).toBe(
      false,
    );
  });
});

describe("other request schemas", () => {
  it("validates reject requests", () => {
    expect(rejectTaskRequestSchema.safeParse({}).success).toBe(true);
    expect(
      rejectTaskRequestSchema.safeParse({ note: "out of scope", deleteBranch: false }).success,
    ).toBe(true);
    expect(rejectTaskRequestSchema.safeParse({ reason: "x" }).success).toBe(false);
  });

  it("requires non-empty change request notes", () => {
    expect(requestChangesRequestSchema.safeParse({ notes: ["add tests"] }).success).toBe(true);
    expect(requestChangesRequestSchema.safeParse({ notes: [] }).success).toBe(false);
    expect(requestChangesRequestSchema.safeParse({ notes: ["  "] }).success).toBe(false);
    expect(requestChangesRequestSchema.safeParse({ notes: ["ok"], extra: 1 }).success).toBe(false);
  });

  it("accepts optional base refs only", () => {
    expect(startTaskRequestSchema.safeParse({}).success).toBe(true);
    expect(startTaskRequestSchema.safeParse({ base: "main" }).success).toBe(true);
    expect(startTaskRequestSchema.safeParse({ base: "" }).success).toBe(false);
    expect(startTaskRequestSchema.safeParse({ branch: "x" }).success).toBe(false);
    expect(workspacePrepareRequestSchema.safeParse({ base: "origin/main" }).success).toBe(true);
  });
});

describe("auditEventSchema", () => {
  it("accepts nullable task ids and arbitrary payloads", () => {
    expect(
      auditEventSchema.safeParse({
        id: "aud_01",
        projectId: "prj_1",
        taskId: null,
        type: "workspace.prepared",
        payload: { dirty: false },
        createdAt: "2026-12-20T00:00:00.000Z",
      }).success,
    ).toBe(true);
  });

  it("rejects unknown fields", () => {
    expect(
      auditEventSchema.safeParse({
        id: "aud_01",
        projectId: "prj_1",
        taskId: "T-01",
        type: "x",
        payload: null,
        createdAt: "now",
        extra: true,
      }).success,
    ).toBe(false);
  });
});

describe("taskBoardSchema", () => {
  it("accepts a derived board with every status count", () => {
    expect(taskBoardSchema.safeParse(board).success).toBe(true);
  });

  it("requires blockedBy entries to carry id, title and status", () => {
    const blocked = {
      ...board,
      tasks: [
        {
          ...task,
          boardStatus: "blocked",
          blockedBy: [{ id: "T-00", title: "Setup", status: "ready" }],
        },
      ],
    };
    expect(taskBoardSchema.safeParse(blocked).success).toBe(true);
    expect(
      taskBoardSchema.safeParse({
        ...blocked,
        tasks: [{ ...blocked.tasks[0], blockedBy: [{ id: "T-00" }] }],
      }).success,
    ).toBe(false);
  });

  it("rejects missing status counts", () => {
    const { backlog: _backlog, ...counts } = board.counts;
    expect(taskBoardSchema.safeParse({ ...board, counts }).success).toBe(false);
  });
});
