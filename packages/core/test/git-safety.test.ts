import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../src/db/client";
import { runMigrations } from "../src/db/migrations";
import { insertApproval } from "../src/db/repositories/approvals";
import { listAuditEvents } from "../src/db/repositories/audit";
import { insertProject, type ProjectRow } from "../src/db/repositories/projects";
import { createTask, getTaskById, updateTask } from "../src/db/repositories/tasks";
import {
  cleanupMergedBranches,
  compareTaskBranches,
  createCheckpoint,
  getTaskHistory,
  listCheckpoints,
  restoreCheckpoint,
  revertTask,
} from "../src/workspace/safety";
import { makeGitRepo, makeTempDir, removeDir, runGit } from "./helpers";

const dirs: string[] = [];
const handles: DbHandle[] = [];

function tempDir(prefix = "ekatools-safety-"): string {
  const dir = makeTempDir(prefix);
  dirs.push(dir);
  return dir;
}

function openDb(): DbHandle {
  const handle = createDb(join(tempDir("safety-db-"), "state.db"));
  handles.push(handle);
  runMigrations(handle.raw);
  return handle;
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of dirs.splice(0)) removeDir(dir);
});

function writeRel(root: string, rel: string, content: string): void {
  const target = join(root, rel);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

function commitAll(root: string, message: string): string {
  runGit(root, ["add", "-A"]);
  runGit(root, ["-c", "commit.gpgsign=false", "commit", "-m", message]);
  return runGit(root, ["rev-parse", "HEAD"]);
}

async function setup(): Promise<{ root: string; handle: DbHandle; project: ProjectRow }> {
  const root = tempDir("safety-repo-");
  makeGitRepo(root);
  const handle = openDb();
  const project = await insertProject(handle.db, {
    id: "prj_safety",
    name: "Safety",
    rootPath: root,
    baseBranch: "main",
    outputLanguage: "en",
    agentDefault: "builtin",
    modelDefault: null,
    budgetTokens: 1000,
    autoApprove: false,
  });
  return { root, handle, project };
}

async function seedTask(
  handle: DbHandle,
  projectId: string,
  id: string,
  patch: Parameters<typeof updateTask>[2] = {},
) {
  const created = await createTask(handle.db, projectId, {
    id,
    title: `Task ${id}`,
    description: "Do the work",
    acceptance: ["Works"],
    priority: 2,
    estimateRuns: 1,
    requirementIds: [],
    filesHint: [],
    dependsOn: [],
    risk: null,
    complexity: null,
  });
  return patch && Object.keys(patch).length > 0
    ? ((await updateTask(handle.db, created.id, patch)) ?? created)
    : created;
}

describe("checkpoints", () => {
  it("creates, lists, and restores checkpoints with confirmation and dirty protection", async () => {
    const { root, handle, project } = await setup();
    writeRel(root, "src/app.txt", "first\n");
    const firstSha = commitAll(root, "feat: first");
    const checkpoint = await createCheckpoint({
      db: handle.db,
      project,
      label: "before second change",
    });
    expect(checkpoint).toMatchObject({
      projectId: "prj_safety",
      taskId: null,
      runId: null,
      label: "before second change",
      kind: "git-ref",
      ref: firstSha,
    });
    expect(JSON.parse(checkpoint.metadata)).toMatchObject({ headSha: firstSha, dirty: false });
    expect((await listCheckpoints(handle.db, project)).map((item) => item.id)).toEqual([
      checkpoint.id,
    ]);

    writeRel(root, "src/app.txt", "second\n");
    commitAll(root, "feat: second");
    await expect(
      restoreCheckpoint({ db: handle.db, project, checkpointId: checkpoint.id, confirm: false }),
    ).rejects.toMatchObject({ code: "CONFIRMATION_REQUIRED" });

    writeRel(root, "src/app.txt", "dirty\n");
    await expect(
      restoreCheckpoint({ db: handle.db, project, checkpointId: checkpoint.id, confirm: true }),
    ).rejects.toMatchObject({ code: "CONFLICT_WORKTREE_DIRTY" });

    const restored = await restoreCheckpoint({
      db: handle.db,
      project,
      checkpointId: checkpoint.id,
      confirm: true,
      force: true,
    });
    expect(restored).toMatchObject({ taskId: null, location: root, headSha: firstSha });
    expect(readFileSync(join(root, "src/app.txt"), "utf8")).toBe("first\n");
    expect(readFileSync(join(root, "src/app.txt"), "utf8")).toBe("first\n");
    const audit = await listAuditEvents(handle.db, "prj_safety");
    expect(audit.map((event) => event.type)).toEqual(
      expect.arrayContaining(["checkpoint.created", "checkpoint.restored"]),
    );
  });
});

describe("branch cleanup and revert", () => {
  it("cleans merged done branches and reports skipped tasks", async () => {
    const { root, handle, project } = await setup();
    const baseSha = runGit(root, ["rev-parse", "main"]);
    runGit(root, ["checkout", "-b", "eka/T-01"]);
    writeRel(root, "feature.txt", "feature\n");
    commitAll(root, "feat: T-01");
    runGit(root, ["checkout", "main"]);
    runGit(root, ["merge", "--no-ff", "eka/T-01", "-m", "merge T-01"]);
    const mergeSha = runGit(root, ["rev-parse", "HEAD"]);
    await seedTask(handle, project.id, "T-01", {
      status: "done",
      branch: "eka/T-01",
      baseSha: mergeSha,
    });

    runGit(root, ["checkout", "-b", "eka/T-02", baseSha]);
    writeRel(root, "unmerged.txt", "unmerged\n");
    commitAll(root, "feat: unmerged T-02");
    runGit(root, ["checkout", "main"]);
    await seedTask(handle, project.id, "T-02", {
      status: "done",
      branch: "eka/T-02",
    });
    runGit(root, ["branch", "eka/T-03"]);
    await seedTask(handle, project.id, "T-03", { status: "ready", branch: "eka/T-03" });

    const cleanup = await cleanupMergedBranches(handle.db, project);
    expect(cleanup.deleted).toEqual(["eka/T-01"]);
    expect(cleanup.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ taskId: "T-02", reason: "branch_not_merged" }),
        expect.objectContaining({ taskId: "T-03", reason: "task_not_done" }),
      ]),
    );
    const branches = runGit(root, ["branch", "--format=%(refname:short)"]);
    expect(branches.split("\n")).not.toContain("eka/T-01");
    expect(branches.split("\n")).toContain("eka/T-02");
  });

  it("reverts an approved task merge commit and reopens the task", async () => {
    const { root, handle, project } = await setup();
    runGit(root, ["checkout", "-b", "eka/T-01"]);
    writeRel(root, "feature.txt", "feature\n");
    commitAll(root, "feat: T-01");
    runGit(root, ["checkout", "main"]);
    runGit(root, ["merge", "--no-ff", "eka/T-01", "-m", "merge T-01"]);
    const mergeSha = runGit(root, ["rev-parse", "HEAD"]);
    await seedTask(handle, project.id, "T-01", {
      status: "done",
      branch: "eka/T-01",
      baseSha: mergeSha,
    });
    await insertApproval(handle.db, {
      taskId: "T-01",
      decision: "approved",
      scope: JSON.stringify({ strategy: "merge", targetBranch: "main" }),
      mergeSha,
    });

    await expect(
      revertTask({ db: handle.db, project, taskId: "T-01", confirm: false }),
    ).rejects.toMatchObject({ code: "CONFIRMATION_REQUIRED" });

    const reverted = await revertTask({ db: handle.db, project, taskId: "T-01", confirm: true });
    expect(reverted.revertedCommit).toBe(mergeSha);
    expect(reverted.branch).toBe("main");
    expect(reverted.revertCommit).not.toBe(mergeSha);
    expect(reverted.task).toMatchObject({ id: "T-01", status: "backlog", stale: true });
    expect(existsSync(join(root, "feature.txt"))).toBe(false);
    expect((await getTaskById(handle.db, "T-01"))?.status).toBe("backlog");
    const audit = await listAuditEvents(handle.db, "prj_safety", "T-01");
    expect(audit.some((event) => event.type === "task.reverted")).toBe(true);
  });
});

describe("task history and branch comparison", () => {
  it("collects history and compares task branch commits and diff stats", async () => {
    const { root, handle, project } = await setup();
    const baseSha = runGit(root, ["rev-parse", "HEAD"]);
    runGit(root, ["checkout", "-b", "eka/T-01"]);
    writeRel(root, "src/a.ts", "one\ntwo\n");
    const commitSha = commitAll(root, "feat: add a");
    await seedTask(handle, project.id, "T-01", {
      status: "review",
      branch: "eka/T-01",
      baseSha,
    });

    const comparison = await compareTaskBranches(handle.db, project, "T-01");
    expect(comparison).toMatchObject({
      taskId: "T-01",
      branch: "eka/T-01",
      base: baseSha,
      ahead: 1,
      behind: 0,
      changedFiles: ["src/a.ts"],
      additions: 2,
      deletions: 0,
    });
    expect(comparison.commits).toEqual([{ sha: commitSha, subject: "feat: add a" }]);

    const history = await getTaskHistory(handle.db, project, "T-01");
    expect(history.task.id).toBe("T-01");
    expect(history.commits).toEqual([{ sha: commitSha, subject: "feat: add a" }]);
    expect(history.runs).toEqual([]);
    expect(history.approvals).toEqual([]);
    expect(Array.isArray(history.audit)).toBe(true);
  });
});
