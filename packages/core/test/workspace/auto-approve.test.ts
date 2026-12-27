import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { MANAGED_GITIGNORE_BLOCK, type TaskDto } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { tryAutoApproveTaskChanges } from "../../src/continuous/auto-approve";
import { createDb, type DbHandle } from "../../src/db/client";
import { runMigrations } from "../../src/db/migrations";
import { listApprovalsForTask } from "../../src/db/repositories/approvals";
import { listAuditEvents } from "../../src/db/repositories/audit";
import { insertProject, type ProjectRow } from "../../src/db/repositories/projects";
import { createTask, getTaskById } from "../../src/db/repositories/tasks";
import { startTaskWorktree } from "../../src/workspace/manager";
import { runGit as gitCli, makeGitRepo, makeTempDir, removeDir } from "../helpers";

const dirs: string[] = [];
const handles: DbHandle[] = [];

function tempDir(prefix = "ekatools-auto-approve-"): string {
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
  const handle = openDb(tempDir("ekatools-auto-approve-db-"));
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

async function createAndStart(handle: DbHandle, project: ProjectRow): Promise<TaskDto> {
  const task = await createTask(handle.db, project.id, {
    id: "T-01",
    title: "Update docs",
    description: "Document the feature",
    acceptance: ["Docs updated"],
    priority: 2,
    estimateRuns: 1,
    requirementIds: [],
    filesHint: [],
    dependsOn: [],
  });
  await startTaskWorktree({ db: handle.db, project, task });
  const started = await getTaskById(handle.db, "T-01");
  if (!started) throw new Error("Missing started task");
  return started;
}

function writeRel(base: string, rel: string, content: string): void {
  const target = join(base, rel);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of dirs.splice(0)) removeDir(dir);
});

describe("tryAutoApproveTaskChanges", () => {
  it("approves a docs-only review diff and marks the task done", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const task = await createAndStart(handle, project);
    if (!task.worktreePath) throw new Error("Missing worktree");
    writeRel(task.worktreePath, "docs/guide.md", "# Guide\n");

    const result = await tryAutoApproveTaskChanges({
      db: handle.db,
      project,
      taskId: "T-01",
    });

    expect(result).toBe("approved");
    expect(await getTaskById(handle.db, "T-01")).toMatchObject({ status: "done" });
    expect(await listApprovalsForTask(handle.db, "T-01")).toHaveLength(1);
    expect(existsSync(join(dir, "docs/guide.md"))).toBe(true);
    const events = await listAuditEvents(handle.db, project.id, "T-01");
    expect(events.map((event) => event.type)).toContain("continuous.auto_approved");
  });

  it("skips a diff with disallowed files and leaves the task in review", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const task = await createAndStart(handle, project);
    if (!task.worktreePath) throw new Error("Missing worktree");
    writeRel(task.worktreePath, "docs/guide.md", "# Guide\n");
    writeRel(task.worktreePath, "src/app.ts", "export const x = 1;\n");

    const result = await tryAutoApproveTaskChanges({
      db: handle.db,
      project,
      taskId: "T-01",
    });

    expect(result).toBe("skipped");
    expect(await getTaskById(handle.db, "T-01")).toMatchObject({ status: "review" });
    expect(await listApprovalsForTask(handle.db, "T-01")).toHaveLength(0);
    const events = await listAuditEvents(handle.db, project.id, "T-01");
    const skipped = events.find((event) => event.type === "continuous.auto_approve_skipped");
    expect(skipped?.payload).toMatchObject({
      taskId: "T-01",
      reason: "disallowed_files",
      files: ["docs/guide.md", "src/app.ts"],
    });
  });

  it("skips an empty diff and records the reason", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    await createAndStart(handle, project);

    const result = await tryAutoApproveTaskChanges({
      db: handle.db,
      project,
      taskId: "T-01",
    });

    expect(result).toBe("skipped");
    expect(await getTaskById(handle.db, "T-01")).toMatchObject({ status: "review" });
    const events = await listAuditEvents(handle.db, project.id, "T-01");
    expect(
      events.find((event) => event.type === "continuous.auto_approve_skipped")?.payload,
    ).toMatchObject({
      reason: "empty_diff",
    });
  });

  it("returns failed on an approval conflict and leaves the task in review", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const task = await createAndStart(handle, project);
    if (!task.worktreePath) throw new Error("Missing worktree");
    writeRel(task.worktreePath, "docs/guide.md", "# Task docs\n");
    writeRel(dir, "docs/guide.md", "# Main docs\n");
    gitCli(dir, ["add", "docs/guide.md"]);
    gitCli(dir, ["-c", "commit.gpgsign=false", "commit", "-m", "advance main"]);

    const result = await tryAutoApproveTaskChanges({
      db: handle.db,
      project,
      taskId: "T-01",
    });

    expect(result).toBe("failed");
    expect(await getTaskById(handle.db, "T-01")).toMatchObject({ status: "review" });
    expect(await listApprovalsForTask(handle.db, "T-01")).toHaveLength(0);
    const events = await listAuditEvents(handle.db, project.id, "T-01");
    const failed = events.find((event) => event.type === "continuous.auto_approve_failed");
    expect(failed?.payload).toMatchObject({
      taskId: "T-01",
      code: "CONFLICT_APPROVAL_CONFLICT",
    });
  });

  it("leaves non-review tasks untouched", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    await createTask(handle.db, project.id, {
      id: "T-02",
      title: "Not started",
      description: "Backlog task",
      acceptance: ["Works"],
      priority: 2,
      estimateRuns: 1,
      requirementIds: [],
      filesHint: [],
      dependsOn: [],
    });

    const result = await tryAutoApproveTaskChanges({
      db: handle.db,
      project,
      taskId: "T-02",
    });

    expect(result).toBe("skipped");
    expect(await getTaskById(handle.db, "T-02")).toMatchObject({ status: "backlog" });
  });
});
