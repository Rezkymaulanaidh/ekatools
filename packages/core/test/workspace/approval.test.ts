import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  type ApproveTaskResponse,
  EkaError,
  MANAGED_GITIGNORE_BLOCK,
  type TaskDto,
} from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../../src/db/client";
import { runMigrations } from "../../src/db/migrations";
import { listApprovalsForTask } from "../../src/db/repositories/approvals";
import { listAuditEvents } from "../../src/db/repositories/audit";
import { insertProject, type ProjectRow } from "../../src/db/repositories/projects";
import { getSetting } from "../../src/db/repositories/settings";
import { createTask, getTaskById, listTasks } from "../../src/db/repositories/tasks";
import {
  approveTaskChanges,
  getReviewNotes,
  rejectTaskChanges,
  requestTaskChanges,
} from "../../src/workspace/approval";
import { computeTaskDiff, parseUnifiedDiff } from "../../src/workspace/diff";
import { startTaskWorktree } from "../../src/workspace/manager";
import { runGit as gitCli, makeGitRepo, makeTempDir, removeDir } from "../helpers";

const dirs: string[] = [];
const handles: DbHandle[] = [];

function tempDir(prefix = "ekatools-approval-"): string {
  const dir = makeTempDir(prefix);
  dirs.push(dir);
  return dir;
}

function openDb(dir: string): DbHandle {
  const handle = createDb(join(dir, "state.db"));
  handles.push(handle);
  return handle;
}

function must<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) throw new Error(`Missing ${label}`);
  return value;
}

function makeIgnoredRepo(dir: string): void {
  makeGitRepo(dir);
  writeFileSync(join(dir, ".gitignore"), `${MANAGED_GITIGNORE_BLOCK}\n`);
  gitCli(dir, ["add", ".gitignore"]);
  gitCli(dir, ["-c", "commit.gpgsign=false", "commit", "-m", "chore: ignore ekatools"]);
}

async function setup(repoDir: string): Promise<{ handle: DbHandle; project: ProjectRow }> {
  const handle = openDb(tempDir("ekatools-approval-db-"));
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

async function createAndStart(
  handle: DbHandle,
  project: ProjectRow,
  id = "T-01",
  title = "Build feature",
  opts: { dependsOn?: string[] } = {},
) {
  const task = await createTask(handle.db, project.id, {
    id,
    title,
    description: `Description for ${title}`,
    acceptance: ["Works"],
    priority: 2,
    estimateRuns: 1,
    requirementIds: [],
    filesHint: [],
    dependsOn: opts.dependsOn ?? [],
  });
  return startTaskWorktree({ db: handle.db, project, task });
}

async function requireTask(handle: DbHandle, id: string): Promise<TaskDto> {
  const task = await getTaskById(handle.db, id);
  if (!task) throw new Error(`Missing task ${id}`);
  return task;
}

function writeRel(base: string, rel: string, content: string | Buffer): void {
  const target = join(base, rel);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

function commitAll(dir: string, message: string): void {
  gitCli(dir, ["add", "-A"]);
  gitCli(dir, ["-c", "commit.gpgsign=false", "commit", "-m", message]);
}

function commitCount(dir: string): number {
  return Number(gitCli(dir, ["rev-list", "--count", "HEAD"]).trim());
}

function branchNames(dir: string, branch: string): string {
  return gitCli(dir, ["branch", "--format=%(refname:short)", "--list", branch]);
}

function auditTypes(events: Array<{ type: string }>): string[] {
  return events.map((event) => event.type);
}

async function expectEkaError(promise: Promise<unknown>, code: string): Promise<EkaError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(EkaError);
    const eka = error as EkaError;
    expect(eka.code).toBe(code);
    return eka;
  }
  throw new Error(`Expected EkaError with code ${code}`);
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of dirs.splice(0)) removeDir(dir);
});

describe("approveTaskChanges squash strategy", () => {
  it("applies all changes as one commit, cleans up and is idempotent", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const started = await createAndStart(handle, project);
    const worktree = started.worktree.worktreePath;
    const commitsBefore = commitCount(dir);

    writeFileSync(join(worktree, "README.md"), "# test\nfeature line\n");
    writeRel(worktree, "src/new.txt", "new\n");

    const response = await approveTaskChanges({
      db: handle.db,
      project,
      taskId: "T-01",
      request: {},
    });
    expect(response).toMatchObject({
      taskId: "T-01",
      status: "done",
      rejected: [],
      strategy: "squash",
      branchDeleted: true,
      worktreeRemoved: true,
    });
    expect(response.mergeSha).toMatch(/^[0-9a-f]{40}$/);
    const mergeSha = must(response.mergeSha, "mergeSha");
    expect(gitCli(dir, ["rev-parse", "HEAD"])).toBe(mergeSha);
    expect(commitCount(dir)).toBe(commitsBefore + 1);
    expect(gitCli(dir, ["log", "-1", "--format=%s"])).toContain("T-01");
    expect(gitCli(dir, ["log", "-1", "--format=%s"])).toContain("Build feature");
    expect(readFileSync(join(dir, "README.md"), "utf8")).toBe("# test\nfeature line\n");
    expect(readFileSync(join(dir, "src/new.txt"), "utf8")).toBe("new\n");
    expect(existsSync(worktree)).toBe(false);
    expect(gitCli(dir, ["status", "--porcelain"])).toBe("");
    expect(branchNames(dir, "eka/T-01-build-feature")).toBe("");

    const persisted = await requireTask(handle, "T-01");
    expect(persisted).toMatchObject({
      status: "done",
      branch: null,
      worktreePath: null,
      baseSha: started.worktree.baseSha,
    });
    const approvals = await listApprovalsForTask(handle.db, "T-01");
    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toMatchObject({
      decision: "approved",
      mergeSha,
      runId: null,
    });
    const events = await listAuditEvents(handle.db, project.id, "T-01");
    expect(auditTypes(events)).toEqual(
      expect.arrayContaining([
        "approval.recorded",
        "task.status_changed",
        "task.worktree_removed",
        "task.branch_deleted",
      ]),
    );
    const recorded = must(
      events.find((event) => event.type === "approval.recorded"),
      "recorded event",
    );
    expect(recorded.payload).toMatchObject({
      taskId: "T-01",
      strategy: "squash",
      mergeSha,
      decision: "approved",
      rejected: [],
    });

    const replay = await approveTaskChanges({
      db: handle.db,
      project,
      taskId: "T-01",
      request: { mergeStrategy: "merge" },
    });
    expect(replay).toMatchObject({
      taskId: "T-01",
      status: "done",
      mergeSha,
      rejected: [],
      strategy: "squash",
      branchDeleted: true,
      worktreeRemoved: true,
      alreadyApproved: true,
    });
    expect(commitCount(dir)).toBe(commitsBefore + 1);
    expect(gitCli(dir, ["rev-parse", "HEAD"])).toBe(mergeSha);
    expect(await listApprovalsForTask(handle.db, "T-01")).toHaveLength(1);
    expect(await listAuditEvents(handle.db, project.id, "T-01")).toHaveLength(events.length);
  });

  it("returns 409 on conflicting target advance, leaves target untouched, and retries once resolved", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const started = await createAndStart(handle, project);
    const worktree = started.worktree.worktreePath;
    writeFileSync(join(worktree, "README.md"), "# test\ntask change\n");

    writeFileSync(join(dir, "README.md"), "# test\nmain change\n");
    commitAll(dir, "advance main conflict");
    const targetHeadBefore = gitCli(dir, ["rev-parse", "HEAD"]);
    const baseSha = started.worktree.baseSha;

    const conflict = await expectEkaError(
      approveTaskChanges({ db: handle.db, project, taskId: "T-01", request: {} }),
      "CONFLICT_APPROVAL_CONFLICT",
    );
    expect(conflict.httpStatus).toBe(409);
    expect(conflict.details).toMatchObject({
      taskId: "T-01",
      targetBranch: "main",
      targetSha: targetHeadBefore,
      baseSha,
      rejected: [],
      conflictingFiles: expect.arrayContaining(["README.md"]),
      reason: expect.any(String),
    });
    expect(conflict.remediation).toMatch(/conflict|resolve|retry/i);
    expect(gitCli(dir, ["rev-parse", "HEAD"])).toBe(targetHeadBefore);
    expect(readFileSync(join(dir, "README.md"), "utf8")).toBe("# test\nmain change\n");
    expect(gitCli(dir, ["status", "--porcelain"])).toBe("");
    expect(gitCli(dir, ["diff", "--name-only", "--diff-filter=U"])).toBe("");
    expect(await requireTask(handle, "T-01")).toMatchObject({ status: "review" });
    expect(existsSync(worktree)).toBe(true);
    expect(await listApprovalsForTask(handle.db, "T-01")).toHaveLength(0);
    expect(await listTasks(handle.db, project.id)).toHaveLength(1);
    const events = await listAuditEvents(handle.db, project.id, "T-01");
    expect(auditTypes(events)).toContain("approval.conflict");

    gitCli(dir, ["reset", "--hard", baseSha]);
    const retry = await approveTaskChanges({
      db: handle.db,
      project,
      taskId: "T-01",
      request: {},
    });
    expect(retry.status).toBe("done");
    expect(retry.mergeSha).toMatch(/^[0-9a-f]{40}$/);
    expect(readFileSync(join(dir, "README.md"), "utf8")).toBe("# test\ntask change\n");
    expect(await listApprovalsForTask(handle.db, "T-01")).toHaveLength(1);
  });

  it("returns 409 when the base branch is not checked out and succeeds after switching back", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const started = await createAndStart(handle, project);
    writeFileSync(join(started.worktree.worktreePath, "README.md"), "# test\nfeature\n");
    gitCli(dir, ["checkout", "-b", "other"]);
    const targetSha = gitCli(dir, ["rev-parse", "HEAD"]);

    const conflict = await expectEkaError(
      approveTaskChanges({ db: handle.db, project, taskId: "T-01", request: {} }),
      "CONFLICT_APPROVAL_CONFLICT",
    );
    expect(conflict.details).toMatchObject({
      reason: "target_branch_not_checked_out",
      expected: "main",
      actual: "other",
      taskId: "T-01",
      targetBranch: "main",
      targetSha,
      baseSha: started.worktree.baseSha,
    });
    expect(conflict.remediation).toContain("git switch main");
    expect(gitCli(dir, ["rev-parse", "HEAD"])).toBe(targetSha);
    expect(await requireTask(handle, "T-01")).toMatchObject({ status: "review" });

    gitCli(dir, ["checkout", "main"]);
    const approved = await approveTaskChanges({
      db: handle.db,
      project,
      taskId: "T-01",
      request: {},
    });
    expect(approved.status).toBe("done");
    expect(readFileSync(join(dir, "README.md"), "utf8")).toBe("# test\nfeature\n");
  });

  it("rejects partial or uncommitted changes for merge and rebase strategies", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const started = await createAndStart(handle, project);
    const worktree = started.worktree.worktreePath;
    const headBefore = gitCli(dir, ["rev-parse", "HEAD"]);
    writeFileSync(join(worktree, "README.md"), "# test\ntask change\n");
    writeFileSync(join(worktree, "other.txt"), "other\n");

    const partial = await expectEkaError(
      approveTaskChanges({
        db: handle.db,
        project,
        taskId: "T-01",
        request: {
          decisions: [{ path: "README.md", hunks: "all" }],
          mergeStrategy: "merge",
        },
      }),
      "VALIDATION_ERROR",
    );
    expect(partial.details).toMatchObject({
      strategy: "merge",
      rejected: ["other.txt"],
    });
    expect(partial.remediation).toMatch(/squash|patch-only/i);
    expect(gitCli(dir, ["rev-parse", "HEAD"])).toBe(headBefore);

    const uncommitted = await expectEkaError(
      approveTaskChanges({
        db: handle.db,
        project,
        taskId: "T-01",
        request: { mergeStrategy: "rebase" },
      }),
      "VALIDATION_ERROR",
    );
    expect(uncommitted.details).toMatchObject({
      taskId: "T-01",
      reason: "worktree_dirty",
    });
    expect(uncommitted.remediation).toMatch(/commit|squash/i);
    expect(gitCli(dir, ["rev-parse", "HEAD"])).toBe(headBefore);
    expect(await listApprovalsForTask(handle.db, "T-01")).toHaveLength(0);
    expect((await requireTask(handle, "T-01")).status).toBe("review");
  });

  it("leaves task in review without writing an approval when all changes are rejected", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const started = await createAndStart(handle, project);
    writeFileSync(join(started.worktree.worktreePath, "README.md"), "# test\nfeature\n");
    const headBefore = gitCli(dir, ["rev-parse", "HEAD"]);

    const response = await approveTaskChanges({
      db: handle.db,
      project,
      taskId: "T-01",
      request: { decisions: [] },
    });
    expect(response).toMatchObject({
      taskId: "T-01",
      status: "review",
      mergeSha: null,
      rejected: ["README.md"],
      strategy: "squash",
      branchDeleted: false,
      worktreeRemoved: false,
    });
    expect(gitCli(dir, ["rev-parse", "HEAD"])).toBe(headBefore);
    expect(existsSync(started.worktree.worktreePath)).toBe(true);
    expect((await requireTask(handle, "T-01")).status).toBe("review");
    expect(await listApprovalsForTask(handle.db, "T-01")).toHaveLength(0);
    const events = await listAuditEvents(handle.db, project.id, "T-01");
    expect(auditTypes(events)).toContain("approval.rejected_all");
    expect(
      events.filter(
        (event) =>
          event.type === "task.status_changed" &&
          typeof event.payload === "object" &&
          event.payload !== null &&
          (event.payload as { to?: string }).to === "done",
      ),
    ).toHaveLength(0);
    expect(auditTypes(events)).not.toContain("approval.recorded");

    const second = await approveTaskChanges({
      db: handle.db,
      project,
      taskId: "T-01",
      request: { decisions: [{ path: "README.md", hunks: [] }] },
    });
    expect(second.rejected).toEqual(["README.md"]);
    expect(second.status).toBe("review");
  });

  it("applies only selected hunks with adjusted line numbers and preserves unrelated dirty target files", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const baseLines = Array.from({ length: 20 }, (_, index) => `base-${index + 1}`);
    writeRel(dir, "src/multi.txt", `${baseLines.join("\n")}\n`);
    writeRel(dir, "notes.txt", "base notes\n");
    gitCli(dir, ["add", "src/multi.txt", "notes.txt"]);
    gitCli(dir, ["-c", "commit.gpgsign=false", "commit", "-m", "fixtures"]);
    const { handle, project } = await setup(dir);
    const started = await createAndStart(handle, project);
    const worktree = started.worktree.worktreePath;

    const modified = ["base-1", "task-2a", "task-2b", ...baseLines.slice(1)];
    modified[19] = "task-18";
    writeRel(worktree, "src/multi.txt", `${modified.join("\n")}\n`);
    writeRel(worktree, "other.txt", "other new\n");

    const diff = await computeTaskDiff({ db: handle.db, project, task: started.task });
    const multi = must(
      diff.files.find((file) => file.path === "src/multi.txt"),
      "multi diff",
    );
    expect(multi.hunks).toHaveLength(2);
    const secondHunk = must(multi.hunks[1], "second hunk");
    expect(secondHunk.oldStart).toBe(15);
    expect(secondHunk.newStart).toBe(17);

    writeFileSync(join(dir, "notes.txt"), "local dirty\n");
    writeFileSync(join(dir, "scratch.txt"), "untracked\n");

    const response = await approveTaskChanges({
      db: handle.db,
      project,
      taskId: "T-01",
      request: {
        decisions: [{ path: "src/multi.txt", hunks: [secondHunk.id] }],
        mergeStrategy: "squash",
      },
    });
    expect(response).toMatchObject({
      status: "done",
      strategy: "squash",
      rejected: ["other.txt"],
      branchDeleted: true,
      worktreeRemoved: true,
    });
    expect(response.mergeSha).toMatch(/^[0-9a-f]{40}$/);

    const targetMulti = readFileSync(join(dir, "src/multi.txt"), "utf8");
    expect(targetMulti).toContain("task-18");
    expect(targetMulti).not.toContain("task-2a");
    expect(targetMulti).not.toContain("task-2b");
    expect(targetMulti).toContain("base-17");
    expect(existsSync(join(dir, "other.txt"))).toBe(false);
    expect(readFileSync(join(dir, "notes.txt"), "utf8")).toBe("local dirty\n");
    expect(gitCli(dir, ["show", "HEAD:notes.txt"])).toBe("base notes");
    expect(readFileSync(join(dir, "scratch.txt"), "utf8")).toBe("untracked\n");
    const status = gitCli(dir, ["status", "--porcelain"]);
    expect(status).toContain("M notes.txt");
    expect(status).toContain("?? scratch.txt");

    const approvals = await listApprovalsForTask(handle.db, "T-01");
    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toMatchObject({ decision: "partial" });
    const scope = JSON.parse(must(approvals[0], "approval").scope) as {
      rejected: string[];
      approvedFiles: string[];
      approvedHunks: Record<string, string[]>;
    };
    expect(scope.rejected).toEqual(["other.txt"]);
    expect(scope.approvedFiles).toEqual(["src/multi.txt"]);
    expect(scope.approvedHunks["src/multi.txt"]).toEqual([secondHunk.id]);

    const partialEvents = await listAuditEvents(handle.db, project.id, "T-01");
    const recorded = must(
      partialEvents.find((event) => event.type === "approval.recorded"),
      "approval recorded",
    );
    expect(recorded.payload).toMatchObject({
      decision: "partial",
      rejected: ["other.txt"],
      strategy: "squash",
    });
  });

  it("approves binary additions and rename hunks atomically", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    writeFileSync(join(dir, "old-name.txt"), "line one\nline two\nline three\nline four\n");
    gitCli(dir, ["add", "old-name.txt"]);
    gitCli(dir, ["-c", "commit.gpgsign=false", "commit", "-m", "rename fixture"]);
    const { handle, project } = await setup(dir);
    const started = await createAndStart(handle, project);
    const worktree = started.worktree.worktreePath;

    gitCli(worktree, ["mv", "old-name.txt", "new-name.txt"]);
    writeFileSync(
      join(worktree, "new-name.txt"),
      "line one\nline two\nline three\nline four changed\n",
    );
    const binaryBytes = Buffer.from([0, 1, 2, 255, 7]);
    writeFileSync(join(worktree, "logo.bin"), binaryBytes);

    const response = await approveTaskChanges({
      db: handle.db,
      project,
      taskId: "T-01",
      request: {},
    });
    expect(response).toMatchObject({
      status: "done",
      rejected: [],
      strategy: "squash",
      branchDeleted: true,
      worktreeRemoved: true,
    });
    expect(existsSync(join(dir, "old-name.txt"))).toBe(false);
    expect(readFileSync(join(dir, "new-name.txt"), "utf8")).toBe(
      "line one\nline two\nline three\nline four changed\n",
    );
    expect(readFileSync(join(dir, "logo.bin")).equals(binaryBytes)).toBe(true);
    expect(gitCli(dir, ["status", "--porcelain"])).toBe("");
  });

  it("rejects invalid decisions including path traversal without touching target", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const started = await createAndStart(handle, project);
    writeFileSync(join(started.worktree.worktreePath, "README.md"), "# test\nfeature\n");
    const headBefore = gitCli(dir, ["rev-parse", "HEAD"]);

    const traversal = await expectEkaError(
      approveTaskChanges({
        db: handle.db,
        project,
        taskId: "T-01",
        request: { decisions: [{ path: "../outside.txt", hunks: "all" }] },
      }),
      "VALIDATION_ERROR",
    );
    expect(traversal.details).toMatchObject({
      invalidPaths: ["../outside.txt"],
    });
    expect(existsSync(join(dir, "..", "outside.txt"))).toBe(false);

    const unknownPath = await expectEkaError(
      approveTaskChanges({
        db: handle.db,
        project,
        taskId: "T-01",
        request: { decisions: [{ path: "nope.txt", hunks: "all" }] },
      }),
      "VALIDATION_ERROR",
    );
    expect(unknownPath.details).toMatchObject({ unknownPaths: ["nope.txt"] });

    const unknownHunk = await expectEkaError(
      approveTaskChanges({
        db: handle.db,
        project,
        taskId: "T-01",
        request: {
          decisions: [{ path: "README.md", hunks: ["h_000000000000"] }],
        },
      }),
      "VALIDATION_ERROR",
    );
    expect(unknownHunk.details).toMatchObject({
      unknownHunks: [{ path: "README.md", hunkId: "h_000000000000" }],
    });

    const duplicate = await expectEkaError(
      approveTaskChanges({
        db: handle.db,
        project,
        taskId: "T-01",
        request: {
          decisions: [
            { path: "README.md", hunks: "all" },
            { path: "README.md", hunks: [] },
          ],
        },
      }),
      "VALIDATION_ERROR",
    );
    expect(duplicate.details).toMatchObject({ duplicatePaths: ["README.md"] });

    expect(gitCli(dir, ["rev-parse", "HEAD"])).toBe(headBefore);
    expect(gitCli(dir, ["status", "--porcelain"])).toBe("");
    expect((await requireTask(handle, "T-01")).status).toBe("review");
    expect(existsSync(started.worktree.worktreePath)).toBe(true);
    expect(await listApprovalsForTask(handle.db, "T-01")).toHaveLength(0);
  });

  it("rejects approval when there are no changes to review", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    await createAndStart(handle, project);
    const headBefore = gitCli(dir, ["rev-parse", "HEAD"]);

    const error = await expectEkaError(
      approveTaskChanges({ db: handle.db, project, taskId: "T-01", request: {} }),
      "VALIDATION_ERROR",
    );
    expect(error.message).toMatch(/no changes to review/i);
    expect(error.remediation).toMatch(/edit|reject/i);
    expect(gitCli(dir, ["rev-parse", "HEAD"])).toBe(headBefore);
    expect((await requireTask(handle, "T-01")).status).toBe("review");
    expect(await listApprovalsForTask(handle.db, "T-01")).toHaveLength(0);
  });
});

describe("approveTaskChanges merge and rebase strategies", () => {
  it("merges a committed task branch with a no-ff merge commit", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const started = await createAndStart(handle, project);
    const worktree = started.worktree.worktreePath;
    writeRel(worktree, "src/merge.txt", "merged\n");
    commitAll(worktree, "task merge commit");
    expect(gitCli(worktree, ["status", "--porcelain"])).toBe("");

    const response = await approveTaskChanges({
      db: handle.db,
      project,
      taskId: "T-01",
      request: { mergeStrategy: "merge", message: "Merge T-01 feature" },
    });
    expect(response).toMatchObject({
      status: "done",
      rejected: [],
      strategy: "merge",
      branchDeleted: true,
      worktreeRemoved: true,
    });
    expect(response.mergeSha).toBe(gitCli(dir, ["rev-parse", "HEAD"]));
    const parents = gitCli(dir, ["rev-list", "--parents", "-n", "1", "HEAD"]).split(" ");
    expect(parents).toHaveLength(3);
    expect(gitCli(dir, ["log", "-1", "--format=%s"])).toBe("Merge T-01 feature");
    expect(readFileSync(join(dir, "src/merge.txt"), "utf8")).toBe("merged\n");
    expect(gitCli(dir, ["status", "--porcelain"])).toBe("");
    expect((await requireTask(handle, "T-01")).status).toBe("done");
    const events = await listAuditEvents(handle.db, project.id, "T-01");
    expect(auditTypes(events)).toContain("approval.recorded");
    const recorded = must(
      events.find((event) => event.type === "approval.recorded"),
      "recorded event",
    );
    expect(recorded.payload).toMatchObject({ strategy: "merge", mergeSha: response.mergeSha });
  });

  it("reports merge conflicts, aborts cleanly and leaves target untouched", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const started = await createAndStart(handle, project);
    const worktree = started.worktree.worktreePath;
    writeFileSync(join(worktree, "README.md"), "# test\ntask merge\n");
    commitAll(worktree, "task readme");
    writeFileSync(join(dir, "README.md"), "# test\nmain merge\n");
    commitAll(dir, "main readme");
    const targetHeadBefore = gitCli(dir, ["rev-parse", "HEAD"]);

    const conflict = await expectEkaError(
      approveTaskChanges({
        db: handle.db,
        project,
        taskId: "T-01",
        request: { mergeStrategy: "merge" },
      }),
      "CONFLICT_APPROVAL_CONFLICT",
    );
    expect(conflict.httpStatus).toBe(409);
    expect(conflict.details).toMatchObject({
      reason: "merge_conflict",
      conflictingFiles: ["README.md"],
      taskId: "T-01",
      targetBranch: "main",
      targetSha: targetHeadBefore,
      baseSha: started.worktree.baseSha,
    });
    expect(gitCli(dir, ["rev-parse", "HEAD"])).toBe(targetHeadBefore);
    expect(readFileSync(join(dir, "README.md"), "utf8")).toBe("# test\nmain merge\n");
    expect(gitCli(dir, ["status", "--porcelain"])).toBe("");
    expect(await listApprovalsForTask(handle.db, "T-01")).toHaveLength(0);
    expect((await requireTask(handle, "T-01")).status).toBe("review");
    expect(existsSync(worktree)).toBe(true);
  });

  it("rejects merge on a dirty target checkout", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const started = await createAndStart(handle, project);
    const worktree = started.worktree.worktreePath;
    writeRel(worktree, "src/merge.txt", "merged\n");
    commitAll(worktree, "task commit");
    writeFileSync(join(dir, "README.md"), "# dirty main\n");
    const headBefore = gitCli(dir, ["rev-parse", "HEAD"]);

    const error = await expectEkaError(
      approveTaskChanges({
        db: handle.db,
        project,
        taskId: "T-01",
        request: { mergeStrategy: "merge" },
      }),
      "VALIDATION_ERROR",
    );
    expect(error.details).toMatchObject({
      taskId: "T-01",
      reason: "target_not_clean",
      dirtyFiles: ["README.md"],
    });
    expect(error.remediation).toMatch(/clean|stash|commit/i);
    expect(gitCli(dir, ["rev-parse", "HEAD"])).toBe(headBefore);
    expect(readFileSync(join(dir, "README.md"), "utf8")).toBe("# dirty main\n");
    expect((await requireTask(handle, "T-01")).status).toBe("review");
  });

  it("rebases committed task changes onto the advanced target and fast-forwards", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const started = await createAndStart(handle, project);
    const worktree = started.worktree.worktreePath;
    writeRel(worktree, "src/rebase.txt", "rebased\n");
    commitAll(worktree, "task rebase commit");
    writeRel(dir, "src/main-only.txt", "main only\n");
    commitAll(dir, "advance main non-conflicting");
    const targetBefore = gitCli(dir, ["rev-parse", "HEAD"]);

    const response = await approveTaskChanges({
      db: handle.db,
      project,
      taskId: "T-01",
      request: { mergeStrategy: "rebase" },
    });
    expect(response).toMatchObject({
      status: "done",
      rejected: [],
      strategy: "rebase",
      branchDeleted: true,
      worktreeRemoved: true,
    });
    expect(response.mergeSha).toBe(gitCli(dir, ["rev-parse", "HEAD"]));
    expect(gitCli(dir, ["rev-parse", "HEAD~1"])).toBe(targetBefore);
    expect(gitCli(dir, ["log", "-1", "--format=%s"])).toBe("task rebase commit");
    const parents = gitCli(dir, ["rev-list", "--parents", "-n", "1", "HEAD"]).split(" ");
    expect(parents).toHaveLength(2);
    expect(readFileSync(join(dir, "src/rebase.txt"), "utf8")).toBe("rebased\n");
    expect(readFileSync(join(dir, "src/main-only.txt"), "utf8")).toBe("main only\n");
    expect(gitCli(dir, ["status", "--porcelain"])).toBe("");
    expect((await requireTask(handle, "T-01")).status).toBe("done");
  });

  it("reports rebase conflicts, aborts cleanly and leaves target untouched", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const started = await createAndStart(handle, project);
    const worktree = started.worktree.worktreePath;
    const branch = started.worktree.branch;
    writeFileSync(join(worktree, "README.md"), "# test\ntask rebase\n");
    commitAll(worktree, "task rebase conflict");
    writeFileSync(join(dir, "README.md"), "# test\nmain rebase\n");
    commitAll(dir, "main rebase conflict");
    const targetHeadBefore = gitCli(dir, ["rev-parse", "HEAD"]);

    const conflict = await expectEkaError(
      approveTaskChanges({
        db: handle.db,
        project,
        taskId: "T-01",
        request: { mergeStrategy: "rebase" },
      }),
      "CONFLICT_APPROVAL_CONFLICT",
    );
    expect(conflict.details).toMatchObject({
      reason: "rebase_conflict",
      conflictingFiles: ["README.md"],
      taskId: "T-01",
      targetBranch: "main",
      targetSha: targetHeadBefore,
      baseSha: started.worktree.baseSha,
    });
    expect(gitCli(dir, ["rev-parse", "HEAD"])).toBe(targetHeadBefore);
    expect(readFileSync(join(dir, "README.md"), "utf8")).toBe("# test\nmain rebase\n");
    expect(gitCli(dir, ["status", "--porcelain"])).toBe("");
    expect(gitCli(worktree, ["status", "--porcelain"])).toBe("");
    expect(gitCli(worktree, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe(branch);
    expect(readFileSync(join(worktree, "README.md"), "utf8")).toBe("# test\ntask rebase\n");
    expect((await requireTask(handle, "T-01")).status).toBe("review");
    expect(await listApprovalsForTask(handle.db, "T-01")).toHaveLength(0);
    const events = await listAuditEvents(handle.db, project.id, "T-01");
    expect(auditTypes(events)).toContain("approval.conflict");
  });

  it("supports patch-only without touching target or completing the task", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const started = await createAndStart(handle, project);
    const worktree = started.worktree.worktreePath;
    writeFileSync(join(worktree, "README.md"), "# test\npatch change\n");
    const headBefore = gitCli(dir, ["rev-parse", "HEAD"]);

    const response = await approveTaskChanges({
      db: handle.db,
      project,
      taskId: "T-01",
      request: { mergeStrategy: "patch-only" },
    });
    expect(response).toMatchObject({
      taskId: "T-01",
      status: "review",
      mergeSha: null,
      rejected: [],
      strategy: "patch-only",
      branchDeleted: false,
      worktreeRemoved: false,
    });
    const patchPath = must(response.patchPath, "patchPath");
    expect(patchPath).toContain(join(".ekatools", "patches", "T-01.patch"));
    expect(existsSync(patchPath)).toBe(true);
    expect(readFileSync(patchPath, "utf8")).toContain("+patch change");
    expect(gitCli(dir, ["apply", "--check", patchPath])).toBe("");
    expect(gitCli(dir, ["rev-parse", "HEAD"])).toBe(headBefore);
    expect(readFileSync(join(dir, "README.md"), "utf8")).toBe("# test\n");
    expect(existsSync(worktree)).toBe(true);
    expect((await requireTask(handle, "T-01")).status).toBe("review");
    const approvals = await listApprovalsForTask(handle.db, "T-01");
    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toMatchObject({ decision: "approved", mergeSha: null });
    const events = await listAuditEvents(handle.db, project.id, "T-01");
    expect(auditTypes(events)).toEqual(
      expect.arrayContaining(["approval.patch_written", "approval.recorded"]),
    );
    const written = must(
      events.find((event) => event.type === "approval.patch_written"),
      "patch written event",
    );
    expect(written.payload).toMatchObject({ strategy: "patch-only", patchPath });
  });
});

describe("requestTaskChanges and rejectTaskChanges", () => {
  it("stores review notes across iterations and keeps the worktree", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const started = await createAndStart(handle, project);
    const worktree = started.worktree.worktreePath;
    writeFileSync(join(worktree, "README.md"), "# test\nwip\n");

    const first = await requestTaskChanges({
      db: handle.db,
      project,
      taskId: "T-01",
      request: { notes: ["Fix typo", "Add test"] },
    });
    expect(first).toEqual({
      taskId: "T-01",
      status: "changes",
      notes: ["Fix typo", "Add test"],
      iteration: 1,
    });
    expect((await requireTask(handle, "T-01")).status).toBe("changes");
    expect(existsSync(worktree)).toBe(true);
    expect(readFileSync(join(worktree, "README.md"), "utf8")).toBe("# test\nwip\n");
    expect(gitCli(dir, ["status", "--porcelain"])).toBe("");
    expect(await getReviewNotes(handle.db, project.id, "T-01")).toEqual(["Fix typo", "Add test"]);
    const stored = must(
      await getSetting(handle.db, "review_notes:prj_1:T-01"),
      "stored review notes",
    );
    expect(JSON.parse(stored)).toMatchObject([{ iteration: 1, notes: ["Fix typo", "Add test"] }]);
    const firstEvents = await listAuditEvents(handle.db, project.id, "T-01");
    expect(auditTypes(firstEvents)).toEqual(
      expect.arrayContaining(["task.changes_requested", "task.status_changed"]),
    );
    const requested = must(
      firstEvents.find((event) => event.type === "task.changes_requested"),
      "changes requested event",
    );
    expect(requested.payload).toMatchObject({
      taskId: "T-01",
      iteration: 1,
      notes: ["Fix typo", "Add test"],
    });
    const changed = must(
      firstEvents.find(
        (event) =>
          event.type === "task.status_changed" &&
          typeof event.payload === "object" &&
          event.payload !== null &&
          (event.payload as { to?: string }).to === "changes",
      ),
      "status changed event",
    );
    expect(changed.payload).toMatchObject({ from: "review", to: "changes" });

    const second = await requestTaskChanges({
      db: handle.db,
      project,
      taskId: "T-01",
      request: { notes: ["Still wrong"] },
    });
    expect(second).toEqual({
      taskId: "T-01",
      status: "changes",
      notes: ["Still wrong"],
      iteration: 2,
    });
    expect(await getReviewNotes(handle.db, project.id, "T-01")).toEqual([
      "Fix typo",
      "Add test",
      "Still wrong",
    ]);
    const secondEvents = await listAuditEvents(handle.db, project.id, "T-01");
    expect(secondEvents.filter((event) => event.type === "task.status_changed")).toHaveLength(2);
    expect(secondEvents.filter((event) => event.type === "task.changes_requested")).toHaveLength(2);

    const empty = await expectEkaError(
      requestTaskChanges({
        db: handle.db,
        project,
        taskId: "T-01",
        request: { notes: [] },
      }),
      "VALIDATION_ERROR",
    );
    expect(empty.details).toMatchObject({ field: "notes" });
    expect(empty.remediation).toMatch(/note/i);
    const blank = await expectEkaError(
      requestTaskChanges({
        db: handle.db,
        project,
        taskId: "T-01",
        request: { notes: ["  "] },
      }),
      "VALIDATION_ERROR",
    );
    expect(blank.details).toMatchObject({ field: "notes" });
    expect(await getReviewNotes(handle.db, project.id, "T-01")).toEqual([
      "Fix typo",
      "Add test",
      "Still wrong",
    ]);
  });

  it("rejects a dirty worktree task, cancels it and audits the rejection", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const started = await createAndStart(handle, project);
    const worktree = started.worktree.worktreePath;
    writeFileSync(join(worktree, "README.md"), "# test\ndirty reject\n");
    writeFileSync(join(worktree, "scratch.txt"), "wip\n");
    const headBefore = gitCli(dir, ["rev-parse", "HEAD"]);

    const response = await rejectTaskChanges({
      db: handle.db,
      project,
      taskId: "T-01",
      request: { note: "Not needed" },
    });
    expect(response).toEqual({
      taskId: "T-01",
      status: "cancelled",
      branchDeleted: true,
      worktreeRemoved: true,
    });
    expect(existsSync(worktree)).toBe(false);
    expect(branchNames(dir, started.worktree.branch)).toBe("");
    expect(gitCli(dir, ["rev-parse", "HEAD"])).toBe(headBefore);
    expect(gitCli(dir, ["status", "--porcelain"])).toBe("");
    const task = await requireTask(handle, "T-01");
    expect(task).toMatchObject({ status: "cancelled", branch: null, worktreePath: null });
    expect(await listApprovalsForTask(handle.db, "T-01")).toHaveLength(0);
    const events = await listAuditEvents(handle.db, project.id, "T-01");
    expect(auditTypes(events)).toEqual(
      expect.arrayContaining([
        "approval.rejected",
        "task.status_changed",
        "task.worktree_removed",
        "task.branch_deleted",
      ]),
    );
    const rejected = must(
      events.find((event) => event.type === "approval.rejected"),
      "rejected event",
    );
    expect(rejected.payload).toMatchObject({
      taskId: "T-01",
      note: "Not needed",
      branchDeleted: true,
      worktreeRemoved: true,
    });
    const statusEvent = must(
      events.find(
        (event) =>
          event.type === "task.status_changed" &&
          typeof event.payload === "object" &&
          event.payload !== null &&
          (event.payload as { to?: string }).to === "cancelled",
      ),
      "status event",
    );
    expect(statusEvent.payload).toMatchObject({ from: "review", to: "cancelled" });
  });

  it("can keep the task branch on reject", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const started = await createAndStart(handle, project, "T-02", "Keep branch");
    writeFileSync(join(started.worktree.worktreePath, "README.md"), "# test\nwip\n");

    const response = await rejectTaskChanges({
      db: handle.db,
      project,
      taskId: "T-02",
      request: { deleteBranch: false },
    });
    expect(response).toEqual({
      taskId: "T-02",
      status: "cancelled",
      branchDeleted: false,
      worktreeRemoved: true,
    });
    expect(branchNames(dir, started.worktree.branch)).toBe(started.worktree.branch);
    const task = await requireTask(handle, "T-02");
    expect(task).toMatchObject({
      status: "cancelled",
      branch: started.worktree.branch,
      worktreePath: null,
    });
  });

  it("refuses destructive transitions for completed, cancelled, missing or unstarted tasks", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const started = await createAndStart(handle, project, "T-01", "Complete me");
    writeFileSync(join(started.worktree.worktreePath, "README.md"), "# test\ndone\n");
    const approved = await approveTaskChanges({
      db: handle.db,
      project,
      taskId: "T-01",
      request: {},
    });
    expect(approved.status).toBe("done");

    const rejectDone = await expectEkaError(
      rejectTaskChanges({ db: handle.db, project, taskId: "T-01", request: {} }),
      "CONFLICT_TASK_NOT_REVIEWABLE",
    );
    expect(rejectDone.httpStatus).toBe(409);
    expect(rejectDone.details).toMatchObject({ taskId: "T-01", status: "done" });

    const changesDone = await expectEkaError(
      requestTaskChanges({
        db: handle.db,
        project,
        taskId: "T-01",
        request: { notes: ["Too late"] },
      }),
      "CONFLICT_TASK_NOT_REVIEWABLE",
    );
    expect(changesDone.details).toMatchObject({ taskId: "T-01", status: "done" });

    await createTask(handle.db, project.id, {
      id: "T-02",
      title: "Unstarted",
      description: "desc",
      acceptance: ["ok"],
      priority: 2,
      estimateRuns: 1,
      requirementIds: [],
      filesHint: [],
      dependsOn: [],
    });
    const unstarted = await expectEkaError(
      rejectTaskChanges({ db: handle.db, project, taskId: "T-02", request: {} }),
      "VALIDATION_ERROR",
    );
    expect(unstarted.details).toMatchObject({ taskId: "T-02" });

    const startedNext = await createAndStart(handle, project, "T-03", "Reject me");
    writeFileSync(join(startedNext.worktree.worktreePath, "README.md"), "# test\nx\n");
    await rejectTaskChanges({ db: handle.db, project, taskId: "T-03", request: {} });
    const approveCancelled = await expectEkaError(
      approveTaskChanges({ db: handle.db, project, taskId: "T-03", request: {} }),
      "CONFLICT_TASK_NOT_REVIEWABLE",
    );
    expect(approveCancelled.httpStatus).toBe(409);
    expect(approveCancelled.details).toMatchObject({ taskId: "T-03", status: "cancelled" });

    const missing = await expectEkaError(
      approveTaskChanges({ db: handle.db, project, taskId: "T-404", request: {} }),
      "NOT_FOUND",
    );
    expect(missing.httpStatus).toBe(404);
    await expectEkaError(
      rejectTaskChanges({ db: handle.db, project, taskId: "T-404", request: {} }),
      "NOT_FOUND",
    );
    await expectEkaError(
      requestTaskChanges({
        db: handle.db,
        project,
        taskId: "T-404",
        request: { notes: ["missing"] },
      }),
      "NOT_FOUND",
    );

    const foreignProject = { ...project, id: "prj_other" };
    const foreign = await expectEkaError(
      approveTaskChanges({
        db: handle.db,
        project: foreignProject,
        taskId: "T-04",
        request: {},
      }),
      "NOT_FOUND",
    );
    expect(foreign.details).toMatchObject({ projectId: "prj_other", taskId: "T-04" });

    const newTask = await createAndStart(handle, project, "T-04", "No worktree?");
    expect(newTask.task.status).toBe("review");
    expect(await requireTask(handle, "T-03")).toMatchObject({ status: "cancelled" });
  });
});

describe("backlog promotion after approval", () => {
  it("promotes unblocked backlog tasks to ready and keeps blocked ones", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const first = await createAndStart(handle, project, "T-01", "First");
    await createTask(handle.db, project.id, {
      id: "T-02",
      title: "Dependent",
      description: "desc",
      acceptance: ["ok"],
      priority: 2,
      estimateRuns: 1,
      requirementIds: [],
      filesHint: [],
      dependsOn: ["T-01"],
    });
    await createTask(handle.db, project.id, {
      id: "T-03",
      title: "Independent",
      description: "desc",
      acceptance: ["ok"],
      priority: 2,
      estimateRuns: 1,
      requirementIds: [],
      filesHint: [],
      dependsOn: [],
    });
    await createTask(handle.db, project.id, {
      id: "T-05",
      title: "Still blocked",
      description: "desc",
      acceptance: ["ok"],
      priority: 2,
      estimateRuns: 1,
      requirementIds: [],
      filesHint: [],
      dependsOn: [],
    });
    await createTask(handle.db, project.id, {
      id: "T-04",
      title: "Waiting on backlog",
      description: "desc",
      acceptance: ["ok"],
      priority: 2,
      estimateRuns: 1,
      requirementIds: [],
      filesHint: [],
      dependsOn: ["T-05"],
    });
    writeFileSync(join(first.worktree.worktreePath, "README.md"), "# test\npromote\n");

    const response: ApproveTaskResponse = await approveTaskChanges({
      db: handle.db,
      project,
      taskId: "T-01",
      request: {},
    });
    expect(response.status).toBe("done");
    expect((await requireTask(handle, "T-02")).status).toBe("ready");
    expect((await requireTask(handle, "T-03")).status).toBe("ready");
    expect((await requireTask(handle, "T-04")).status).toBe("backlog");
    const dependentEvents = await listAuditEvents(handle.db, project.id, "T-02");
    expect(dependentEvents).toEqual([
      expect.objectContaining({
        type: "task.status_changed",
        payload: expect.objectContaining({ from: "backlog", to: "ready" }),
      }),
    ]);
    expect(await listAuditEvents(handle.db, project.id, "T-04")).toHaveLength(0);
  });
});

describe("diff parsing helper sanity for approval tests", () => {
  it("produces the same hunk id when diffs are reparsed", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const started = await createAndStart(handle, project);
    writeFileSync(join(started.worktree.worktreePath, "README.md"), "# test\nsanity\n");
    const first = await computeTaskDiff({ db: handle.db, project, task: started.task });
    const second = await computeTaskDiff({ db: handle.db, project, task: started.task });
    const firstHunk = must(first.files[0], "first file").hunks[0];
    const secondHunk = must(second.files[0], "second file").hunks[0];
    expect(must(firstHunk, "first hunk").id).toBe(must(secondHunk, "second hunk").id);
    const parsed = parseUnifiedDiff(
      "diff --git a/x.txt b/x.txt\n--- a/x.txt\n+++ b/x.txt\n@@ -1 +1 @@\n-a\n+b\n",
    );
    expect(parsed.files).toHaveLength(1);
  });
});
