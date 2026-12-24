import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { TaskDiff, WorkspaceInfo } from "@ekatools/shared";
import { EKATOOLS_DIR, MANAGED_GITIGNORE_BLOCK } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  cleanupDirs,
  createTestApp,
  jsonRequest,
  readError,
  seedPlan,
  type TestApp,
  tempDir,
} from "./helpers";

afterEach(() => {
  cleanupDirs();
});

function git(dir: string, args: string[]): string {
  const proc = Bun.spawnSync(["git", "-C", dir, ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${proc.stderr.toString()}`);
  }
  return proc.stdout.toString().trim();
}

function makeIgnoredRepo(dir: string): void {
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Test User"]);
  writeFileSync(join(dir, ".gitignore"), `${MANAGED_GITIGNORE_BLOCK}\n`);
  writeFileSync(join(dir, "README.md"), "# test\n");
  git(dir, ["add", ".gitignore", "README.md"]);
  git(dir, ["-c", "commit.gpgsign=false", "commit", "-m", "initial"]);
}

function writeRel(base: string, rel: string, content: string): void {
  const target = join(base, rel);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

function commitAll(dir: string, message: string): void {
  git(dir, ["add", "-A"]);
  git(dir, ["-c", "commit.gpgsign=false", "commit", "-m", message]);
}

interface WorkspaceTest {
  testApp: TestApp;
  projectId: string;
  dir: string;
}

async function planned(): Promise<WorkspaceTest> {
  const dir = tempDir("eka-ws-");
  makeIgnoredRepo(dir);
  const seeded = await seedPlan({ projectRoot: dir });
  const testApp = await createTestApp({ projectRoot: dir, homeDir: seeded.homeDir, init: false });
  return { testApp, projectId: seeded.projectId, dir };
}

describe("workspace routes", () => {
  it("prepares the workspace with an optional base ref", async () => {
    const { testApp } = await planned();
    try {
      const response = await jsonRequest(testApp.app, "/api/workspace/prepare", {
        method: "POST",
        body: {},
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as { workspace: WorkspaceInfo };
      expect(body.workspace).toMatchObject({
        rootPath: testApp.dir,
        isGitRepo: true,
        baseBranch: "main",
        dirty: false,
        dirtyFiles: [],
        warnings: [],
      });
      expect(existsSync(join(testApp.dir, EKATOOLS_DIR, "worktrees"))).toBe(true);
    } finally {
      testApp.close();
    }
  });

  it("returns 404 when the project is not initialized", async () => {
    const dir = tempDir("eka-ws-none-");
    const { app, close } = await createTestApp({ projectRoot: dir, init: false });
    try {
      const response = await jsonRequest(app, "/api/workspace/prepare", {
        method: "POST",
        body: {},
      });
      expect(response.status).toBe(404);
      const error = await readError(response);
      expect(error.error.code).toBe("NOT_FOUND");
      expect(error.error.remediation).toMatch(/init/i);
    } finally {
      close();
    }
  });

  it("rejects unknown fields with 400 VALIDATION_ERROR", async () => {
    const { testApp } = await planned();
    try {
      const response = await jsonRequest(testApp.app, "/api/workspace/prepare", {
        method: "POST",
        body: { base: "main", extra: true },
      });
      expect(response.status).toBe(400);
      const error = await readError(response);
      expect(error.error.code).toBe("VALIDATION_ERROR");
      expect(JSON.stringify(error.error.details)).toContain("extra");
    } finally {
      testApp.close();
    }
  });

  it("requires auth on workspace prepare", async () => {
    const { testApp } = await planned();
    try {
      const response = await testApp.app.request("/api/workspace/prepare", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(response.status).toBe(401);
      expect((await readError(response)).error.code).toBe("AUTH_MISSING_TOKEN");
    } finally {
      testApp.close();
    }
  });
});

describe("task workspace routes", () => {
  it("starts a task worktree and reports it in the board", async () => {
    const { testApp, projectId } = await planned();
    try {
      const started = await jsonRequest(testApp.app, "/api/tasks/T-01/start", {
        method: "POST",
        body: {},
      });
      expect(started.status).toBe(201);
      const startBody = (await started.json()) as {
        task: { id: string; status: string; branch: string | null; worktreePath: string | null };
        worktree: {
          taskId: string;
          branch: string;
          worktreePath: string;
          baseSha: string;
          created: boolean;
        };
        warnings: string[];
      };
      expect(startBody.task.id).toBe("T-01");
      expect(startBody.task.status).toBe("review");
      expect(startBody.worktree).toMatchObject({
        taskId: "T-01",
        created: true,
      });
      expect(startBody.worktree.branch).toBe("eka/T-01-create-invoice");
      expect(startBody.worktree.worktreePath).toBe(
        join(testApp.dir, EKATOOLS_DIR, "worktrees", "T-01"),
      );
      expect(existsSync(startBody.worktree.worktreePath)).toBe(true);
      expect(startBody.warnings).toEqual([]);

      const board = await jsonRequest(testApp.app, `/api/projects/${projectId}/board`);
      expect(board.status).toBe(200);
      const boardBody = (await board.json()) as {
        projectId: string;
        counts: { review: number };
        progress: { done: number; total: number };
        tasks: Array<{ id: string; boardStatus: string; blockedBy: unknown[] }>;
      };
      expect(boardBody.projectId).toBe(projectId);
      expect(boardBody.counts.review).toBe(1);
      expect(boardBody.tasks[0]).toMatchObject({ id: "T-01", boardStatus: "review" });
      expect(boardBody.tasks[1]).toMatchObject({ id: "T-02", boardStatus: "blocked" });
      expect(boardBody.tasks[1]?.blockedBy).toEqual([
        { id: "T-01", title: "Create invoice", status: "review" },
      ]);
      expect(boardBody.progress).toEqual({ done: 0, total: 3, percent: 0 });
    } finally {
      testApp.close();
    }
  });

  it("rejects blocked and unknown tasks on start", async () => {
    const { testApp } = await planned();
    try {
      const blocked = await jsonRequest(testApp.app, "/api/tasks/T-02/start", {
        method: "POST",
        body: {},
      });
      expect(blocked.status).toBe(400);
      const blockedError = await readError(blocked);
      expect(blockedError.error.code).toBe("VALIDATION_ERROR");
      expect(JSON.stringify(blockedError.error.details)).toContain("T-01");

      const missing = await jsonRequest(testApp.app, "/api/tasks/T-99/start", {
        method: "POST",
        body: {},
      });
      expect(missing.status).toBe(404);
      expect((await readError(missing)).error.code).toBe("NOT_FOUND");
    } finally {
      testApp.close();
    }
  });

  it("returns the task diff against the recorded base", async () => {
    const { testApp } = await planned();
    try {
      const noWorktree = await jsonRequest(testApp.app, "/api/tasks/T-01/diff");
      expect(noWorktree.status).toBe(400);
      expect((await readError(noWorktree)).error.code).toBe("VALIDATION_ERROR");

      const started = await jsonRequest(testApp.app, "/api/tasks/T-01/start", {
        method: "POST",
        body: {},
      });
      expect(started.status).toBe(201);
      const startBody = (await started.json()) as { worktree: { worktreePath: string } };
      writeRel(startBody.worktree.worktreePath, "src/invoice.ts", "export const total = 1;\n");
      writeRel(startBody.worktree.worktreePath, "README.md", "# test\ntask edit\n");

      const response = await jsonRequest(testApp.app, "/api/tasks/T-01/diff");
      expect(response.status).toBe(200);
      const diff = (await response.json()) as TaskDiff;
      expect(diff.taskId).toBe("T-01");
      expect(diff.branch).toBe("eka/T-01-create-invoice");
      expect(diff.targetBranch).toBe("main");
      expect(diff.targetMoved).toBe(false);
      expect(diff.files.map((file) => file.path).sort()).toEqual(["README.md", "src/invoice.ts"]);
      const invoice = diff.files.find((file) => file.path === "src/invoice.ts");
      expect(invoice).toMatchObject({ change: "added", additions: 1, deletions: 0 });
      expect(invoice?.hunks[0]?.lines).toEqual(["+export const total = 1;"]);
      expect(diff.additions).toBe(2);
      expect(diff.deletions).toBe(0);
    } finally {
      testApp.close();
    }
  });

  it("approves partial decisions and merges only selected hunks", async () => {
    const { testApp, dir } = await planned();
    try {
      const started = await jsonRequest(testApp.app, "/api/tasks/T-01/start", {
        method: "POST",
        body: {},
      });
      expect(started.status).toBe(201);
      const startBody = (await started.json()) as { worktree: { worktreePath: string } };
      const worktree = startBody.worktree.worktreePath;
      writeRel(worktree, "README.md", "# test\ntask edit\n");
      writeRel(worktree, "src/keep.ts", "keep\n");
      writeRel(worktree, "src/drop.ts", "drop\n");

      const diffResponse = await jsonRequest(testApp.app, "/api/tasks/T-01/diff");
      const diff = (await diffResponse.json()) as TaskDiff;
      const readmeHunk = diff.files.find((file) => file.path === "README.md")?.hunks[0];
      expect(readmeHunk).toBeTruthy();

      const approve = await jsonRequest(testApp.app, "/api/tasks/T-01/approve", {
        method: "POST",
        body: {
          decisions: [
            { path: "README.md", hunks: [readmeHunk?.id] },
            { path: "src/keep.ts", hunks: "all" },
            { path: "src/drop.ts", hunks: [] },
          ],
          mergeStrategy: "squash",
        },
      });
      expect(approve.status).toBe(200);
      const approveBody = (await approve.json()) as {
        taskId: string;
        status: string;
        mergeSha: string | null;
        rejected: string[];
        strategy: string;
        branchDeleted: boolean;
        worktreeRemoved: boolean;
      };
      expect(approveBody).toMatchObject({
        taskId: "T-01",
        status: "done",
        rejected: ["src/drop.ts"],
        strategy: "squash",
        branchDeleted: true,
        worktreeRemoved: true,
      });
      expect(approveBody.mergeSha).toMatch(/^[0-9a-f]{40}$/);
      expect(readFileSync(join(dir, "README.md"), "utf8")).toBe("# test\ntask edit\n");
      expect(readFileSync(join(dir, "src/keep.ts"), "utf8")).toBe("keep\n");
      expect(existsSync(join(dir, "src/drop.ts"))).toBe(false);
      expect(existsSync(worktree)).toBe(false);
      expect(git(dir, ["status", "--porcelain"])).toBe("");
    } finally {
      testApp.close();
    }
  });

  it("returns 409 with structured conflict details when the target diverges", async () => {
    const { testApp, dir } = await planned();
    try {
      const started = await jsonRequest(testApp.app, "/api/tasks/T-01/start", {
        method: "POST",
        body: {},
      });
      expect(started.status).toBe(201);
      const startBody = (await started.json()) as {
        worktree: { worktreePath: string; baseSha: string };
      };
      writeRel(startBody.worktree.worktreePath, "README.md", "# test\ntask change\n");
      writeRel(dir, "README.md", "# test\nmain change\n");
      commitAll(dir, "advance main conflict");
      const targetSha = git(dir, ["rev-parse", "HEAD"]);

      const approve = await jsonRequest(testApp.app, "/api/tasks/T-01/approve", {
        method: "POST",
        body: {},
      });
      expect(approve.status).toBe(409);
      const error = await readError(approve);
      expect(error.error.code).toBe("CONFLICT_APPROVAL_CONFLICT");
      expect(error.error.details).toMatchObject({
        taskId: "T-01",
        targetBranch: "main",
        targetSha: targetSha,
        baseSha: startBody.worktree.baseSha,
        conflictingFiles: expect.arrayContaining(["README.md"]),
      });
      expect(error.error.remediation).toMatch(/resolve|retry/i);
      expect(git(dir, ["rev-parse", "HEAD"])).toBe(targetSha);
      expect((await jsonRequest(testApp.app, "/api/tasks/T-01/diff")).status).toBe(200);
    } finally {
      testApp.close();
    }
  });

  it("rejects a task and cleans its worktree", async () => {
    const { testApp, dir } = await planned();
    try {
      const started = await jsonRequest(testApp.app, "/api/tasks/T-01/start", {
        method: "POST",
        body: {},
      });
      expect(started.status).toBe(201);
      const startBody = (await started.json()) as { worktree: { worktreePath: string } };
      writeRel(startBody.worktree.worktreePath, "README.md", "# test\nwip\n");

      const rejected = await jsonRequest(testApp.app, "/api/tasks/T-01/reject", {
        method: "POST",
        body: { note: "wrong direction", deleteBranch: true },
      });
      expect(rejected.status).toBe(200);
      const rejectBody = (await rejected.json()) as {
        taskId: string;
        status: string;
        branchDeleted: boolean;
        worktreeRemoved: boolean;
      };
      expect(rejectBody).toMatchObject({
        taskId: "T-01",
        status: "cancelled",
        branchDeleted: true,
        worktreeRemoved: true,
      });
      expect(existsSync(startBody.worktree.worktreePath)).toBe(false);
      expect(git(dir, ["status", "--porcelain"])).toBe("");

      const again = await jsonRequest(testApp.app, "/api/tasks/T-01/reject", {
        method: "POST",
        body: {},
      });
      expect(again.status).toBe(200);
      expect(await again.json()).toEqual({
        taskId: "T-01",
        status: "cancelled",
        branchDeleted: false,
        worktreeRemoved: false,
      });
    } finally {
      testApp.close();
    }
  });

  it("records change requests across iterations", async () => {
    const { testApp, dir } = await planned();
    try {
      const started = await jsonRequest(testApp.app, "/api/tasks/T-01/start", {
        method: "POST",
        body: {},
      });
      expect(started.status).toBe(201);
      const worktree = ((await started.json()) as { worktree: { worktreePath: string } }).worktree
        .worktreePath;
      writeRel(worktree, "README.md", "# test\nwip\n");

      const first = await jsonRequest(testApp.app, "/api/tasks/T-01/request-changes", {
        method: "POST",
        body: { notes: ["Fix typo", "Add test"] },
      });
      expect(first.status).toBe(200);
      expect(await first.json()).toEqual({
        taskId: "T-01",
        status: "changes",
        notes: ["Fix typo", "Add test"],
        iteration: 1,
      });

      const second = await jsonRequest(testApp.app, "/api/tasks/T-01/request-changes", {
        method: "POST",
        body: { notes: ["Also fix lint"] },
      });
      expect(second.status).toBe(200);
      expect(((await second.json()) as { iteration: number }).iteration).toBe(2);
      expect(existsSync(worktree)).toBe(true);
      expect(git(dir, ["status", "--porcelain"])).toBe("");

      const empty = await jsonRequest(testApp.app, "/api/tasks/T-01/request-changes", {
        method: "POST",
        body: { notes: [] },
      });
      expect(empty.status).toBe(400);
      expect((await readError(empty)).error.code).toBe("VALIDATION_ERROR");
    } finally {
      testApp.close();
    }
  });

  it("lists audit events for a task chronologically", async () => {
    const { testApp } = await planned();
    try {
      const started = await jsonRequest(testApp.app, "/api/tasks/T-01/start", {
        method: "POST",
        body: {},
      });
      expect(started.status).toBe(201);

      const audit = await jsonRequest(testApp.app, "/api/tasks/T-01/audit");
      expect(audit.status).toBe(200);
      const body = (await audit.json()) as {
        events: Array<{ id: string; projectId: string; taskId: string | null; type: string }>;
      };
      expect(body.events.length).toBeGreaterThan(0);
      expect(body.events.map((event) => event.type)).toContain("task.worktree_created");
      for (const event of body.events) {
        expect(event.projectId).toBeTruthy();
        expect(event.taskId).toBe("T-01");
        expect(event.id).toMatch(/^aud_/);
      }

      const missing = await jsonRequest(testApp.app, "/api/tasks/T-99/audit");
      expect(missing.status).toBe(404);
      expect((await readError(missing)).error.code).toBe("NOT_FOUND");
    } finally {
      testApp.close();
    }
  });

  it("returns 404 for tasks belonging to a foreign project", async () => {
    const { testApp } = await planned();
    try {
      const foreignRoot = tempDir("eka-ws-foreign-");
      const { insertProject, createTask } = await import("@ekatools/core");
      await insertProject(testApp.handle.db, {
        id: "prj_foreign",
        name: "Foreign App",
        rootPath: foreignRoot,
        baseBranch: "main",
        outputLanguage: "en",
        agentDefault: "builtin",
        modelDefault: null,
        budgetTokens: 200000,
        autoApprove: false,
      });
      await createTask(testApp.handle.db, "prj_foreign", {
        id: "T-77",
        title: "Foreign task",
        description: "Belongs to another project.",
        acceptance: ["Nope"],
        priority: 2,
        estimateRuns: 1,
        requirementIds: [],
        filesHint: [],
        dependsOn: [],
      });

      const response = await jsonRequest(testApp.app, "/api/tasks/T-77/start", {
        method: "POST",
        body: {},
      });
      expect(response.status).toBe(404);
      expect((await readError(response)).error.code).toBe("NOT_FOUND");

      const diff = await jsonRequest(testApp.app, "/api/tasks/T-77/diff");
      expect(diff.status).toBe(404);
      const audit = await jsonRequest(testApp.app, "/api/tasks/T-77/audit");
      expect(audit.status).toBe(404);
      const approve = await jsonRequest(testApp.app, "/api/tasks/T-77/approve", {
        method: "POST",
        body: {},
      });
      expect(approve.status).toBe(404);
    } finally {
      testApp.close();
    }
  });

  it("requires csrf on task mutations", async () => {
    const { testApp } = await planned();
    try {
      const response = await testApp.app.request("/api/tasks/T-01/start", {
        method: "POST",
        headers: {
          Authorization: "Bearer test-token-0123456789abcdef",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
      });
      expect(response.status).toBe(403);
      expect((await readError(response)).error.code).toBe("AUTH_CSRF_INVALID");
    } finally {
      testApp.close();
    }
  });

  it("creates a GitHub pull request through the API and records it in audit", async () => {
    const { testApp, dir } = await planned();
    const originalPath = process.env.PATH ?? "";
    try {
      const bare = tempDir("eka-pr-bare-");
      git(bare, ["init", "--bare"]);
      git(dir, ["remote", "add", "origin", "https://github.com/acme/demo.git"]);
      git(dir, ["remote", "set-url", "--push", "origin", bare]);
      const binDir = tempDir("eka-pr-bin-");
      writeFileSync(
        join(binDir, "gh"),
        `#!/bin/sh
if [ "$1" = "pr" ] && [ "$2" = "list" ]; then echo "[]"; exit 0; fi
if [ "$1" = "pr" ] && [ "$2" = "create" ]; then echo "https://github.com/acme/demo/pull/88"; exit 0; fi
exit 1
`,
        { mode: 0o755 },
      );
      process.env.PATH = `${binDir}:${originalPath}`;

      const started = await jsonRequest(testApp.app, "/api/tasks/T-01/start", {
        method: "POST",
        body: {},
      });
      expect(started.status).toBe(201);
      const startBody = (await started.json()) as {
        worktree: { worktreePath: string; branch: string };
      };
      writeRel(startBody.worktree.worktreePath, "feature.txt", "hello\n");
      commitAll(startBody.worktree.worktreePath, "feat: add feature");

      const unconfirmed = await jsonRequest(testApp.app, "/api/tasks/T-01/pull-request", {
        method: "POST",
        body: { confirm: false },
      });
      expect(unconfirmed.status).toBe(409);
      expect((await readError(unconfirmed)).error.code).toBe("CONFIRMATION_REQUIRED");

      const created = await jsonRequest(testApp.app, "/api/tasks/T-01/pull-request", {
        method: "POST",
        body: { confirm: true, title: "API pull request", draft: false },
      });
      expect(created.status).toBe(200);
      const body = (await created.json()) as {
        pullRequest: {
          number: number;
          url: string;
          title: string;
          baseBranch: string;
          headBranch: string;
          alreadyExisted: boolean;
        };
      };
      expect(body.pullRequest).toMatchObject({
        number: 88,
        url: "https://github.com/acme/demo/pull/88",
        title: "API pull request",
        baseBranch: "main",
        headBranch: startBody.worktree.branch,
        alreadyExisted: false,
      });
      expect(
        git(bare, ["rev-parse", "--verify", `refs/heads/${startBody.worktree.branch}`]),
      ).toMatch(/^[0-9a-f]{40}$/);
      const audit = await jsonRequest(testApp.app, "/api/tasks/T-01/audit");
      const auditBody = (await audit.json()) as { events: Array<{ type: string }> };
      expect(auditBody.events.map((event) => event.type)).toContain("pull_request.created");
    } finally {
      process.env.PATH = originalPath;
      testApp.close();
    }
  });
});

describe("board route", () => {
  it("returns 404 for unknown and foreign projects", async () => {
    const first = await planned();
    try {
      const second = await planned();
      try {
        const unknown = await jsonRequest(second.testApp.app, "/api/projects/prj_unknown/board");
        expect(unknown.status).toBe(404);
        expect((await readError(unknown)).error.code).toBe("NOT_FOUND");

        const foreign = await jsonRequest(
          second.testApp.app,
          `/api/projects/${first.projectId}/board`,
        );
        expect(foreign.status).toBe(404);
        expect((await readError(foreign)).error.code).toBe("NOT_FOUND");
      } finally {
        second.testApp.close();
      }
    } finally {
      first.testApp.close();
    }
  });

  it("shows derived board statuses and progress", async () => {
    const { testApp, projectId } = await planned();
    try {
      const response = await jsonRequest(testApp.app, `/api/projects/${projectId}/board`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        counts: Record<string, number>;
        progress: { done: number; total: number; percent: number };
        tasks: Array<{ id: string; boardStatus: string; blockedBy: Array<{ id: string }> }>;
      };
      expect(body.counts).toMatchObject({ backlog: 0, blocked: 2, ready: 1 });
      expect(body.progress).toEqual({ done: 0, total: 3, percent: 0 });
      expect(body.tasks[0]).toMatchObject({ id: "T-01", boardStatus: "ready" });
      expect(body.tasks[1]?.blockedBy.map((entry) => entry.id)).toEqual(["T-01"]);
      expect(body.tasks[2]?.blockedBy.map((entry) => entry.id)).toEqual(["T-02"]);
    } finally {
      testApp.close();
    }
  });
});
