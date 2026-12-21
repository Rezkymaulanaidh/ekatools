import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  approveTaskChanges,
  createDb,
  createTask,
  type DbHandle,
  initProject,
  listAuditEvents,
  openProject,
  type ProjectRow,
  rejectTaskChanges,
  requestTaskChanges,
  startTaskWorktree,
} from "@ekatools/core";
import {
  type ApproveTaskResponse,
  type AuditEventDto,
  EKATOOLS_DIR,
  EkaError,
  MANAGED_GITIGNORE_BLOCK,
  type TaskBoard,
  type TaskDiff,
  type TaskWorktreeInfo,
  type WorkspaceInfo,
} from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupDirs, parseErrorOutput, parseJsonOutput, runEka, tempDir } from "./helpers";

interface StartTaskOutput {
  task: { id: string; status: string };
  worktree: TaskWorktreeInfo;
  warnings: string[];
}
interface CleanOutput {
  cleaned: string[];
  skipped: Array<{ taskId: string; reason: string }>;
}
interface RecoverOutput {
  taskId: string;
  recovered: boolean;
  worktreePath: string | null;
}

function makeIgnoredRepo(dir: string): void {
  mkdirSync(dir, { recursive: true });
  const git = (args: string[]): void => {
    const result = Bun.spawnSync(["git", ...args], {
      cwd: dir,
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
    });
    if (result.exitCode !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${result.stderr.toString()}`);
    }
  };
  git(["init", "-b", "main"]);
  git(["config", "user.email", "test@example.com"]);
  git(["config", "user.name", "Test User"]);
  writeFileSync(join(dir, "README.md"), "# test\n");
  writeFileSync(join(dir, ".gitignore"), `${MANAGED_GITIGNORE_BLOCK}\n`);
  git(["add", "."]);
  git(["-c", "commit.gpgsign=false", "commit", "-m", "initial"]);
}
async function setupWorkspace(repoDir: string): Promise<{ handle: DbHandle; project: ProjectRow }> {
  const init = await initProject({
    rootPath: repoDir,
    name: "Demo",
    outputLanguage: "en",
    baseBranch: "main",
  });
  const handle = createDb(join(repoDir, EKATOOLS_DIR, "state.db"));
  handles.push(handle);
  return { handle, project: init.project };
}
async function addTask(
  handle: DbHandle,
  projectId: string,
  id: string,
  title: string,
  dependsOn: string[] = [],
): Promise<void> {
  await createTask(handle.db, projectId, {
    id,
    title,
    description: `Description for ${title}`,
    acceptance: ["Works"],
    priority: 2,
    estimateRuns: 1,
    requirementIds: [],
    filesHint: [],
    dependsOn,
  });
}
async function requireTask(handle: DbHandle, id: string) {
  const { getTaskById } = await import("@ekatools/core");
  const task = await getTaskById(handle.db, id);
  if (!task) throw new Error(`Missing task ${id}`);
  return task;
}
function writeRel(base: string, rel: string, content: string): void {
  const target = join(base, rel);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}
function gitIn(dir: string, args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], {
    cwd: dir,
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
  });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr.toString()}`);
  }
  return result.stdout.toString().trim();
}
const handles: DbHandle[] = [];
afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  cleanupDirs();
});

interface WorkspaceSeed {
  dir: string;
  homeDir: string;
  handle: DbHandle;
  project: ProjectRow;
}
async function seedWorkspaceRepo(): Promise<WorkspaceSeed> {
  const dir = tempDir("ekatools-cli-ws-repo-");
  const homeDir = tempDir("ekatools-cli-ws-home-");
  makeIgnoredRepo(dir);
  const { handle, project } = await setupWorkspace(dir);
  await addTask(handle, project.id, "T-01", "Build feature");
  await addTask(handle, project.id, "T-02", "Track status", ["T-01"]);
  return { dir, homeDir, handle, project };
}

describe("cli workspace prepare", () => {
  it("prepares a git workspace and prints WorkspaceInfo json", async () => {
    const seed = await seedWorkspaceRepo();
    const result = await runEka(["workspace", "prepare", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    const info = parseJsonOutput<WorkspaceInfo>(result.stdout);
    expect(info).toMatchObject({
      isGitRepo: true,
      baseBranch: "main",
      dirty: false,
    });
    expect(info.baseSha).toMatch(/^[0-9a-f]{40}$/);
    expect(existsSync(join(seed.dir, EKATOOLS_DIR, "worktrees"))).toBe(true);
  });
  it("prints a human summary and warns on a dirty checkout", async () => {
    const seed = await seedWorkspaceRepo();
    writeRel(seed.dir, "notes.txt", "dirty\n");
    const result = await runEka(["workspace", "prepare"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("main");
    expect(result.stdout).toMatch(/dirty|uncommitted/i);
    expect(result.stdout).toContain("notes.txt");
  });
  it("rejects --base pointing at a missing ref with exit 1 and json error", async () => {
    const seed = await seedWorkspaceRepo();
    const result = await runEka(["workspace", "prepare", "--base", "nope", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    const error = parseErrorOutput(result.stderr);
    expect(error.error.code).toBe("VALIDATION_ERROR");
  });
});

describe("cli task start", () => {
  it("starts a worktree and reports branch, worktree and warnings", async () => {
    const seed = await seedWorkspaceRepo();
    const result = await runEka(["task", "start", "T-01", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    const response = parseJsonOutput<StartTaskOutput>(result.stdout);
    expect(response.worktree).toMatchObject({
      taskId: "T-01",
      created: true,
      branch: "eka/T-01-build-feature",
    });
    expect(response.worktree.worktreePath).toContain(join(EKATOOLS_DIR, "worktrees", "T-01"));
    expect(response.task.status).toBe("review");
    expect(existsSync(response.worktree.worktreePath)).toBe(true);
    expect(response.warnings).toEqual([]);
  });
  it("is idempotent when started twice", async () => {
    const seed = await seedWorkspaceRepo();
    await runEka(["task", "start", "T-01", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    const second = await runEka(["task", "start", "T-01", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(second.code).toBe(0);
    const response = parseJsonOutput<StartTaskOutput>(second.stdout);
    expect(response.worktree.created).toBe(false);
  });
  it("rejects blocked tasks with a validation error", async () => {
    const seed = await seedWorkspaceRepo();
    const result = await runEka(["task", "start", "T-02", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(result.code).toBe(1);
    const error = parseErrorOutput(result.stderr);
    expect(error.error.code).toBe("VALIDATION_ERROR");
    expect(JSON.stringify(error.error.details)).toContain("T-01");
  });
  it("prints human output with branch and worktree path", async () => {
    const seed = await seedWorkspaceRepo();
    const result = await runEka(["task", "start", "T-01"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("eka/T-01-build-feature");
    expect(result.stdout).toContain("T-01");
  });
});

describe("cli review approve", () => {
  it("approves all changes with squash and returns the merge sha", async () => {
    const seed = await seedWorkspaceRepo();
    const started = await startTaskWorktree({
      db: seed.handle.db,
      project: seed.project,
      task: await requireTask(seed.handle, "T-01"),
    });
    writeRel(started.worktree.worktreePath, "src/new.txt", "new\n");
    const result = await runEka(["review", "T-01", "--approve", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    const response = parseJsonOutput<ApproveTaskResponse>(result.stdout);
    expect(response).toMatchObject({
      taskId: "T-01",
      status: "done",
      rejected: [],
      strategy: "squash",
      branchDeleted: true,
      worktreeRemoved: true,
    });
    expect(response.mergeSha).toMatch(/^[0-9a-f]{40}$/);
    expect(readFileSync(join(seed.dir, "src/new.txt"), "utf8")).toBe("new\n");
    expect(gitIn(seed.dir, ["status", "--porcelain"])).toBe("");
    expect(existsSync(started.worktree.worktreePath)).toBe(false);
  });
  it("approves partial hunks via --decisions and leaves rejected hunks out", async () => {
    const seed = await seedWorkspaceRepo();
    const started = await startTaskWorktree({
      db: seed.handle.db,
      project: seed.project,
      task: await requireTask(seed.handle, "T-01"),
    });
    const worktree = started.worktree.worktreePath;
    writeRel(worktree, "README.md", "# test\napproved line\n");
    writeRel(worktree, "other.txt", "rejected\n");
    const task = await requireTask(seed.handle, "T-01");
    const diff = await import("@ekatools/core").then((core) =>
      core.computeTaskDiff({ db: seed.handle.db, project: seed.project, task }),
    );
    const readme = diff.files.find((file) => file.path === "README.md");
    if (!readme || readme.hunks.length === 0) throw new Error("Expected README hunks");
    const hunkId = readme.hunks[0]?.id;
    if (!hunkId) throw new Error("Expected hunk id");
    const decisions = JSON.stringify([{ path: "README.md", hunks: [hunkId] }]);
    const result = await runEka(
      ["review", "T-01", "--approve", "--decisions", decisions, "--json"],
      {
        cwd: seed.dir,
        homeDir: seed.homeDir,
        env: {},
      },
    );
    expect(result.code).toBe(0);
    const response = parseJsonOutput<ApproveTaskResponse>(result.stdout);
    expect(response.rejected).toEqual(["other.txt"]);
    expect(response.status).toBe("done");
    expect(readFileSync(join(seed.dir, "README.md"), "utf8")).toBe("# test\napproved line\n");
    expect(existsSync(join(seed.dir, "other.txt"))).toBe(false);
  });
  it("leaves the task in review when every file is rejected", async () => {
    const seed = await seedWorkspaceRepo();
    const started = await startTaskWorktree({
      db: seed.handle.db,
      project: seed.project,
      task: await requireTask(seed.handle, "T-01"),
    });
    writeRel(started.worktree.worktreePath, "README.md", "# test\nfeature\n");
    const result = await runEka(["review", "T-01", "--approve", "--decisions", "[]", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(result.code).toBe(0);
    const response = parseJsonOutput<ApproveTaskResponse>(result.stdout);
    expect(response).toMatchObject({
      status: "review",
      mergeSha: null,
      rejected: ["README.md"],
      branchDeleted: false,
      worktreeRemoved: false,
    });
    expect(existsSync(started.worktree.worktreePath)).toBe(true);
    expect((await requireTask(seed.handle, "T-01")).status).toBe("review");
  });
  it("validates decisions json and rejects unknown paths without touching the target", async () => {
    const seed = await seedWorkspaceRepo();
    const started = await startTaskWorktree({
      db: seed.handle.db,
      project: seed.project,
      task: await requireTask(seed.handle, "T-01"),
    });
    writeRel(started.worktree.worktreePath, "README.md", "# test\nfeature\n");
    const headBefore = gitIn(seed.dir, ["rev-parse", "HEAD"]);
    const bad = await runEka(["review", "T-01", "--approve", "--decisions", "not-json", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(bad.code).toBe(1);
    expect(parseErrorOutput(bad.stderr).error.code).toBe("VALIDATION_ERROR");
    const unknown = await runEka(
      [
        "review",
        "T-01",
        "--approve",
        "--decisions",
        JSON.stringify([{ path: "missing.txt", hunks: "all" }]),
        "--json",
      ],
      { cwd: seed.dir, homeDir: seed.homeDir, env: {} },
    );
    expect(unknown.code).toBe(1);
    const error = parseErrorOutput(unknown.stderr);
    expect(error.error.code).toBe("VALIDATION_ERROR");
    expect(JSON.stringify(error.error.details)).toContain("missing.txt");
    expect(gitIn(seed.dir, ["rev-parse", "HEAD"])).toBe(headBefore);
  });
  it("prints a human approval summary", async () => {
    const seed = await seedWorkspaceRepo();
    const started = await startTaskWorktree({
      db: seed.handle.db,
      project: seed.project,
      task: await requireTask(seed.handle, "T-01"),
    });
    writeRel(started.worktree.worktreePath, "src/new.txt", "new\n");
    const result = await runEka(["review", "T-01", "--approve"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/approved/i);
    expect(result.stdout).toContain("Merge SHA: ");
  });
  it("respects --strategy patch-only without completing the task", async () => {
    const seed = await seedWorkspaceRepo();
    const started = await startTaskWorktree({
      db: seed.handle.db,
      project: seed.project,
      task: await requireTask(seed.handle, "T-01"),
    });
    writeRel(started.worktree.worktreePath, "README.md", "# test\nfeature\n");
    const result = await runEka(
      ["review", "T-01", "--approve", "--strategy", "patch-only", "--json"],
      { cwd: seed.dir, homeDir: seed.homeDir, env: {} },
    );
    expect(result.code).toBe(0);
    const response = parseJsonOutput<ApproveTaskResponse>(result.stdout);
    expect(response).toMatchObject({ strategy: "patch-only", mergeSha: null, status: "review" });
    expect(response.patchPath).toContain("T-01.patch");
    if (response.patchPath === undefined) throw new Error("Expected patchPath");
    expect(existsSync(response.patchPath)).toBe(true);
    expect((await requireTask(seed.handle, "T-01")).status).toBe("review");
  });
});

describe("cli review reject and request-changes", () => {
  it("rejects a task, cancels it and cleans up worktree and branch", async () => {
    const seed = await seedWorkspaceRepo();
    const started = await startTaskWorktree({
      db: seed.handle.db,
      project: seed.project,
      task: await requireTask(seed.handle, "T-01"),
    });
    writeRel(started.worktree.worktreePath, "README.md", "# test\nfeature\n");
    const result = await runEka(["review", "T-01", "--reject", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(result.code).toBe(0);
    const response = parseJsonOutput<ApproveTaskResponse>(result.stdout);
    expect(response).toMatchObject({
      taskId: "T-01",
      status: "cancelled",
      branchDeleted: true,
      worktreeRemoved: true,
    });
    expect(existsSync(started.worktree.worktreePath)).toBe(false);

    expect((await requireTask(seed.handle, "T-01")).status).toBe("cancelled");
  });
  it("records review notes with --request-changes", async () => {
    const seed = await seedWorkspaceRepo();
    const started = await startTaskWorktree({
      db: seed.handle.db,
      project: seed.project,
      task: await requireTask(seed.handle, "T-01"),
    });
    writeRel(started.worktree.worktreePath, "README.md", "# test\nfeature\n");
    const result = await runEka(["review", "T-01", "--request-changes", "Fix the typo", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(result.code).toBe(0);
    const response = parseJsonOutput<ApproveTaskResponse>(result.stdout);
    expect(response).toMatchObject({
      taskId: "T-01",
      status: "changes",
      notes: ["Fix the typo"],
      iteration: 1,
    });
    expect(existsSync(started.worktree.worktreePath)).toBe(true);
    expect((await requireTask(seed.handle, "T-01")).status).toBe("changes");
  });
});

describe("cli review diff preview", () => {
  it("prints a diff summary and exits 0 without action flags in non-TTY", async () => {
    const seed = await seedWorkspaceRepo();
    const started = await startTaskWorktree({
      db: seed.handle.db,
      project: seed.project,
      task: await requireTask(seed.handle, "T-01"),
    });
    writeRel(started.worktree.worktreePath, "README.md", "# test\nfeature line\n");
    const result = await runEka(["review", "T-01"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("README.md");
    expect(result.stdout).toContain("feature line");
  });
  it("outputs diff json with --json and no action flags", async () => {
    const seed = await seedWorkspaceRepo();
    const started = await startTaskWorktree({
      db: seed.handle.db,
      project: seed.project,
      task: await requireTask(seed.handle, "T-01"),
    });
    writeRel(started.worktree.worktreePath, "README.md", "# test\nfeature line\n");
    const result = await runEka(["review", "T-01", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(result.code).toBe(0);
    const diff = parseJsonOutput<TaskDiff>(result.stdout);
    expect(diff.taskId).toBe("T-01");
    expect(diff.files.map((file: { path: string }) => file.path)).toEqual(["README.md"]);
    expect(diff.additions).toBe(1);
  });
  it("errors when the task has no worktree", async () => {
    const seed = await seedWorkspaceRepo();
    const result = await runEka(["review", "T-01", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(result.code).toBe(1);
    expect(parseErrorOutput(result.stderr).error.code).toBe("VALIDATION_ERROR");
  });
});

describe("cli audit", () => {
  it("prints chronological audit events for a task as json", async () => {
    const seed = await seedWorkspaceRepo();
    await runEka(["task", "start", "T-01", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    const result = await runEka(["audit", "T-01", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(result.code).toBe(0);
    const events = parseJsonOutput<{ events: AuditEventDto[] }>(result.stdout);
    expect(events.events.length).toBeGreaterThan(0);
    const types = events.events.map((event: { type: string }) => event.type);
    expect(types).toContain("task.worktree_created");
    expect(types).toContain("task.branch_created");
    expect(types).toContain("task.status_changed");
  });
  it("prints human chronological lines and fails on unknown task", async () => {
    const seed = await seedWorkspaceRepo();
    await runEka(["task", "start", "T-01", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    const result = await runEka(["audit", "T-01"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("task.worktree_created");
    const missing = await runEka(["audit", "T-404", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(missing.code).toBe(1);
    expect(parseErrorOutput(missing.stderr).error.code).toBe("NOT_FOUND");
  });
});

describe("cli board", () => {
  it("returns a TaskBoard with counts, progress and blockedBy names", async () => {
    const seed = await seedWorkspaceRepo();
    const result = await runEka(["board", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(result.code).toBe(0);
    const board = parseJsonOutput<TaskBoard>(result.stdout);
    expect(board.projectId).toBe(seed.project.id);
    expect(board.tasks.map((task: { id: string }) => task.id)).toEqual(["T-01", "T-02"]);
    expect(board.tasks[0]).toMatchObject({ boardStatus: "ready", blockedBy: [] });
    expect(board.tasks[1]).toMatchObject({
      boardStatus: "blocked",
      blockedBy: [{ id: "T-01", title: "Build feature", status: "backlog" }],
    });
    expect(board.progress).toEqual({ done: 0, total: 2, percent: 0 });
    expect(board.counts).toMatchObject({ ready: 1, blocked: 1, done: 0 });
  });
  it("prints grouped human output with counts and blocker names", async () => {
    const seed = await seedWorkspaceRepo();
    const result = await runEka(["board"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("0/2");
    expect(result.stdout).toContain("T-01");
    expect(result.stdout).toContain("T-02");
    expect(result.stdout).toContain("Build feature");
  });
  it("promotes ready tasks after approval and reflects done progress", async () => {
    const seed = await seedWorkspaceRepo();
    const started = await startTaskWorktree({
      db: seed.handle.db,
      project: seed.project,
      task: await requireTask(seed.handle, "T-01"),
    });
    writeRel(started.worktree.worktreePath, "src/new.txt", "new\n");
    await runEka(["review", "T-01", "--approve", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    const result = await runEka(["board", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(result.code).toBe(0);
    const board = parseJsonOutput<TaskBoard>(result.stdout);
    expect(board.progress).toEqual({ done: 1, total: 2, percent: 50 });
    expect(board.tasks[1]).toMatchObject({ boardStatus: "ready", blockedBy: [] });
  });
});

describe("cli task clean and recover", () => {
  it("cleans merged worktrees and skips dirty ones", async () => {
    const seed = await seedWorkspaceRepo();
    const started = await startTaskWorktree({
      db: seed.handle.db,
      project: seed.project,
      task: await requireTask(seed.handle, "T-01"),
    });
    const { updateTask } = await import("@ekatools/core");
    await updateTask(seed.handle.db, "T-01", { status: "done" });
    writeRel(started.worktree.worktreePath, "dirty.txt", "dirty\n");
    const result = await runEka(["task", "clean", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(result.code).toBe(0);
    const response = parseJsonOutput<CleanOutput>(result.stdout);
    expect(response.cleaned).toEqual([]);
    expect(response.skipped).toEqual([{ taskId: "T-01", reason: "dirty worktree" }]);
    expect(existsSync(started.worktree.worktreePath)).toBe(true);
    const { rmSync } = await import("node:fs");
    rmSync(join(started.worktree.worktreePath, "dirty.txt"));
    const second = await runEka(["task", "clean", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(second.code).toBe(0);
    const cleaned = parseJsonOutput<CleanOutput>(second.stdout);
    expect(cleaned.cleaned).toEqual(["T-01"]);
    expect(existsSync(started.worktree.worktreePath)).toBe(false);
  });
  it("recovers a missing worktree from the task branch", async () => {
    const seed = await seedWorkspaceRepo();
    const started = await startTaskWorktree({
      db: seed.handle.db,
      project: seed.project,
      task: await requireTask(seed.handle, "T-01"),
    });
    const worktree = started.worktree.worktreePath;
    writeRel(worktree, "src/new.txt", "committed\n");
    const { runGitChecked } = await import("@ekatools/core");
    runGitChecked(["add", "src/new.txt"], { cwd: worktree });
    runGitChecked(["-c", "commit.gpgsign=false", "commit", "-m", "new file"], { cwd: worktree });
    const { rmSync } = await import("node:fs");
    rmSync(worktree, { recursive: true, force: true });
    gitIn(seed.dir, ["worktree", "prune"]);
    expect(existsSync(worktree)).toBe(false);
    const result = await runEka(["task", "recover", "T-01", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(result.code).toBe(0);
    const response = parseJsonOutput<ApproveTaskResponse>(result.stdout);
    expect(response).toMatchObject({ taskId: "T-01", recovered: true, worktreePath: worktree });
    expect(existsSync(worktree)).toBe(true);
    expect(readFileSync(join(worktree, "src/new.txt"), "utf8")).toBe("committed\n");
    expect((await requireTask(seed.handle, "T-01")).status).toBe("review");
  });
  it("reports idempotent recovery when the worktree already exists", async () => {
    const seed = await seedWorkspaceRepo();
    await startTaskWorktree({
      db: seed.handle.db,
      project: seed.project,
      task: await requireTask(seed.handle, "T-01"),
    });
    const result = await runEka(["task", "recover", "T-01", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(result.code).toBe(0);
    const response = parseJsonOutput<RecoverOutput>(result.stdout);
    expect(response.recovered).toBe(false);
  });
  it("errors when recovering a task without a branch", async () => {
    const seed = await seedWorkspaceRepo();
    const result = await runEka(["task", "recover", "T-01", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(result.code).toBe(1);
    expect(parseErrorOutput(result.stderr).error.code).toBe("VALIDATION_ERROR");
  });
});

describe("cli command plumbing", () => {
  it("supports --help on every new command", async () => {
    const seed = await seedWorkspaceRepo();
    for (const argv of [
      ["workspace", "--help"],
      ["workspace", "prepare", "--help"],
      ["task", "--help"],
      ["task", "start", "--help"],
      ["task", "clean", "--help"],
      ["task", "recover", "--help"],
      ["board", "--help"],
      ["review", "--help"],
      ["audit", "--help"],
    ]) {
      const result = await runEka(argv, { cwd: seed.dir, homeDir: seed.homeDir, env: {} });
      expect(result.code).toBe(0);
      expect(result.stdout).toMatch(/Usage|Options/i);
    }
  });
  it("errors with a project not initialized message outside a project", async () => {
    const dir = tempDir("ekatools-cli-nows-");
    const result = await runEka(["board", "--json"], { cwd: dir, homeDir: dir, env: {} });
    expect(result.code).toBe(1);
    const error = parseErrorOutput(result.stderr);
    expect(error.error.remediation).toContain("eka init");
  });
});

describe("core wiring used by cli", () => {
  it("records audit events for approve, reject and request changes", async () => {
    const seed = await seedWorkspaceRepo();
    const started = await startTaskWorktree({
      db: seed.handle.db,
      project: seed.project,
      task: await requireTask(seed.handle, "T-01"),
    });
    writeRel(started.worktree.worktreePath, "README.md", "# test\nfeature\n");
    await approveTaskChanges({
      db: seed.handle.db,
      project: seed.project,
      taskId: "T-01",
      request: {},
    });
    const approvedEvents = await listAuditEvents(seed.handle.db, seed.project.id, "T-01");
    expect(approvedEvents.map((event) => event.type)).toContain("approval.recorded");
    await requestTaskChanges({
      db: seed.handle.db,
      project: seed.project,
      taskId: "T-02",
      request: { notes: ["Needs work"] },
    }).catch(() => undefined);
    const startedT02 = await startTaskWorktree({
      db: seed.handle.db,
      project: seed.project,
      task: await requireTask(seed.handle, "T-02"),
    });
    writeRel(startedT02.worktree.worktreePath, "README.md", "# test\nsecond\n");
    await requestTaskChanges({
      db: seed.handle.db,
      project: seed.project,
      taskId: "T-02",
      request: { notes: ["Needs work"] },
    });
    const changeEvents = await listAuditEvents(seed.handle.db, seed.project.id, "T-02");
    expect(changeEvents.map((event) => event.type)).toContain("task.changes_requested");
    await rejectTaskChanges({
      db: seed.handle.db,
      project: seed.project,
      taskId: "T-02",
      request: { note: "nope" },
    });
    const rejectEvents = await listAuditEvents(seed.handle.db, seed.project.id, "T-02");
    expect(rejectEvents.map((event) => event.type)).toContain("approval.rejected");
  });
  it("opens the same project the cli uses via openProject", async () => {
    const seed = await seedWorkspaceRepo();
    const opened = openProject(seed.dir);
    try {
      expect(opened.project.id).toBe(seed.project.id);
      expect(opened.rootPath).toBe(seed.dir);
    } finally {
      opened.dbHandle.close();
    }
  });
  it("exposes EkaError exit codes matching policy codes", () => {
    const error = new EkaError("POLICY_DENIED", "nope", {});
    expect(error.exitCode).toBe(4);
    expect(new EkaError("CANCELLED", "nope", {}).exitCode).toBe(3);
    expect(new EkaError("VALIDATION_ERROR", "nope", {}).exitCode).toBe(1);
    expect(new EkaError("INTERNAL_ERROR", "nope", {}).exitCode).toBe(2);
  });
});
