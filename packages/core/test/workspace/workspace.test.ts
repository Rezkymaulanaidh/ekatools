import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EKATOOLS_DIR, EkaError, MANAGED_GITIGNORE_BLOCK } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../../src/db/client";
import { runMigrations } from "../../src/db/migrations";
import { listAuditEvents } from "../../src/db/repositories/audit";
import { insertProject, type ProjectRow } from "../../src/db/repositories/projects";
import { createTask, getTaskById, updateTask } from "../../src/db/repositories/tasks";
import {
  getGitStatus,
  isGitRepository,
  resolveBaseRef,
  resolveCommit,
  runGit,
  runGitChecked,
} from "../../src/workspace/git";
import {
  cleanMergedWorktrees,
  cleanupTaskWorktree,
  makeTaskBranchName,
  makeTaskSlug,
  prepareWorkspace,
  recoverTaskWorktree,
  startTaskWorktree,
} from "../../src/workspace/manager";
import { runGit as gitCli, makeGitRepo, makeTempDir, removeDir } from "../helpers";

const dirs: string[] = [];
const handles: DbHandle[] = [];

function tempDir(prefix = "ekatools-ws-"): string {
  const dir = makeTempDir(prefix);
  dirs.push(dir);
  return dir;
}

function openDb(dir: string): DbHandle {
  const handle = createDb(join(dir, "state.db"));
  handles.push(handle);
  return handle;
}

async function setup(
  repoDir: string,
  opts: { baseBranch?: string } = {},
): Promise<{ handle: DbHandle; project: ProjectRow }> {
  const handle = openDb(tempDir("ekatools-db-"));
  runMigrations(handle.raw);
  const project = await insertProject(handle.db, {
    id: "prj_1",
    name: "Demo",
    rootPath: repoDir,
    baseBranch: opts.baseBranch ?? "main",
    outputLanguage: "en",
    agentDefault: "builtin",
    modelDefault: null,
    budgetTokens: 200000,
    autoApprove: false,
  });
  return { handle, project };
}

function makeIgnoredRepo(dir: string, opts: { branch?: string } = {}): void {
  makeGitRepo(dir, opts);
  writeFileSync(join(dir, ".gitignore"), `${MANAGED_GITIGNORE_BLOCK}\n`);
  gitCli(dir, ["add", ".gitignore"]);
  gitCli(dir, ["-c", "commit.gpgsign=false", "commit", "-m", "chore: ignore ekatools"]);
}

function addTask(
  handle: DbHandle,
  id: string,
  title: string,
  opts: { dependsOn?: string[] } = {},
): ReturnType<typeof createTask> {
  return createTask(handle.db, "prj_1", {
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
}

async function requireTask(handle: DbHandle, id: string) {
  const task = await getTaskById(handle.db, id);
  if (!task) throw new Error(`Missing task ${id}`);
  return task;
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of dirs.splice(0)) removeDir(dir);
});

describe("git helpers", () => {
  it("runs git without shell interpolation and reports failures", () => {
    const dir = tempDir();
    makeGitRepo(dir);
    const ok = runGit(["rev-parse", "--is-inside-work-tree"], { cwd: dir });
    expect(ok.ok).toBe(true);
    expect(ok.stdout.trim()).toBe("true");
    expect(ok.exitCode).toBe(0);

    const failing = runGit(["rev-parse", "--verify", "missing-ref"], { cwd: dir });
    expect(failing.ok).toBe(false);
    expect(failing.exitCode).not.toBe(0);
    expect(failing.stderr.length).toBeGreaterThan(0);

    const injected = runGit(["not-a-git-command", "; touch hacked"], { cwd: dir });
    expect(injected.ok).toBe(false);
    expect(existsSync(join(dir, "hacked"))).toBe(false);

    expect(() => runGitChecked(["rev-parse", "--verify", "missing-ref"], { cwd: dir })).toThrow(
      EkaError,
    );
    try {
      runGitChecked(["rev-parse", "--verify", "nope"], { cwd: dir });
    } catch (error) {
      expect(error).toBeInstanceOf(EkaError);
      expect((error as EkaError).code).toBe("INTERNAL_ERROR");
      expect((error as EkaError).details).toMatchObject({ exitCode: expect.any(Number) });
    }
  });

  it("detects repositories and reports status", () => {
    const plain = tempDir();
    expect(isGitRepository(plain)).toBe(false);
    expect(getGitStatus(plain)).toEqual({
      branch: null,
      headSha: null,
      dirty: false,
      dirtyFiles: [],
    });

    const dir = tempDir();
    makeGitRepo(dir);
    expect(isGitRepository(dir)).toBe(true);
    const clean = getGitStatus(dir);
    expect(clean.branch).toBe("main");
    expect(clean.headSha).toMatch(/^[0-9a-f]{40}$/);
    expect(clean.dirty).toBe(false);
    expect(clean.dirtyFiles).toEqual([]);

    writeFileSync(join(dir, "README.md"), "# changed\n");
    writeFileSync(join(dir, "new.txt"), "new\n");
    const dirty = getGitStatus(dir);
    expect(dirty.dirty).toBe(true);
    expect(dirty.dirtyFiles).toEqual(expect.arrayContaining(["README.md", "new.txt"]));
  });

  it("resolves base refs and commits with actionable errors", () => {
    const mainDir = tempDir();
    makeGitRepo(mainDir);
    expect(resolveBaseRef(mainDir)).toBe("main");
    expect(resolveBaseRef(mainDir, "main")).toBe("main");
    expect(resolveCommit(mainDir, "main")).toMatch(/^[0-9a-f]{40}$/);

    const masterDir = tempDir();
    makeGitRepo(masterDir, { branch: "master" });
    expect(resolveBaseRef(masterDir)).toBe("master");

    const featureDir = tempDir();
    makeGitRepo(featureDir, { branch: "trunk" });
    expect(resolveBaseRef(featureDir)).toBe("trunk");

    expect(() => resolveBaseRef(mainDir, "does-not-exist")).toThrow(EkaError);
    try {
      resolveBaseRef(mainDir, "does-not-exist");
    } catch (error) {
      expect((error as EkaError).code).toBe("VALIDATION_ERROR");
      expect((error as EkaError).remediation).toBeTruthy();
    }

    const emptyDir = tempDir();
    gitCli(emptyDir, ["init", "-b", "main"]);
    expect(() => resolveBaseRef(emptyDir)).toThrow(EkaError);
    expect(() => resolveCommit(mainDir, "missing")).toThrow(EkaError);
    try {
      resolveCommit(mainDir, "missing");
    } catch (error) {
      expect((error as EkaError).code).toBe("VALIDATION_ERROR");
      expect((error as EkaError).details).toMatchObject({ ref: "missing" });
    }
  });
});

describe("slugs and branch names", () => {
  it("builds ascii kebab slugs capped at 40 chars", () => {
    expect(makeTaskSlug("Build the Workspace!")).toBe("build-the-workspace");
    expect(makeTaskSlug("Café Déjà Vu")).toBe("cafe-deja-vu");
    expect(makeTaskSlug("  multiple---separators__here  ")).toBe("multiple-separators-here");
    expect(makeTaskSlug("!!!")).toBe("task");
    expect(makeTaskSlug("")).toBe("task");
    const long = makeTaskSlug(`${"A".repeat(10)} ${"B".repeat(60)}`);
    expect(long.length).toBeLessThanOrEqual(40);
    expect(long.endsWith("-")).toBe(false);
    expect(long).toMatch(/^[a-z0-9-]+$/);
  });

  it("avoids collisions with task branches and local git branches", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    await addTask(handle, "T-01", "Add login");

    expect(await makeTaskBranchName(handle.db, project.id, "T-01", "Add login")).toBe(
      "eka/T-01-add-login",
    );

    gitCli(dir, ["branch", "eka/T-01-add-login"]);
    expect(await makeTaskBranchName(handle.db, project.id, "T-01", "Add login", dir)).toBe(
      "eka/T-01-add-login-2",
    );

    await updateTask(handle.db, "T-01", { branch: "eka/T-01-add-login-2" });
    expect(await makeTaskBranchName(handle.db, project.id, "T-01", "Add login", dir)).toBe(
      "eka/T-01-add-login-3",
    );

    await expect(makeTaskBranchName(handle.db, project.id, "../bad", "Add login")).rejects.toThrow(
      EkaError,
    );
    await expect(makeTaskBranchName(handle.db, project.id, "bad/id", "Add login")).rejects.toThrow(
      EkaError,
    );
  });
});

describe("prepareWorkspace", () => {
  it("prepares a clean repo without touching tracked files", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const head = resolveCommit(dir, "main");

    const info = await prepareWorkspace({ db: handle.db, project });
    expect(info).toMatchObject({
      rootPath: dir,
      isGitRepo: true,
      baseBranch: "main",
      baseSha: head,
      headSha: head,
      dirty: false,
      dirtyFiles: [],
      warnings: [],
    });
    for (const sub of ["worktrees", "runs", "artifacts", "previews", "deployments"]) {
      expect(existsSync(join(dir, EKATOOLS_DIR, sub))).toBe(true);
    }
    expect(
      readFileSync(join(dir, ".gitignore"), "utf8").split(MANAGED_GITIGNORE_BLOCK),
    ).toHaveLength(2);
    expect(gitCli(dir, ["status", "--porcelain"])).toBe("");

    const events = await listAuditEvents(handle.db, project.id);
    expect(events.map((event) => event.type)).toEqual(["workspace.prepared"]);
    expect(events[0]?.payload).toMatchObject({ baseBranch: "main", baseSha: head, dirty: false });
  });

  it("accepts an explicit base ref", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const initial = resolveCommit(dir, "main");
    writeFileSync(join(dir, "README.md"), "# second\n");
    gitCli(dir, ["add", "README.md"]);
    gitCli(dir, ["-c", "commit.gpgsign=false", "commit", "-m", "second"]);

    const info = await prepareWorkspace({ db: handle.db, project, base: "HEAD~1" });
    expect(info.baseSha).toBe(initial);
    expect(info.headSha).not.toBe(initial);
  });

  it("warns on a dirty checkout and leaves tracked files untouched", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    writeFileSync(join(dir, "README.md"), "# local edit\n");
    writeFileSync(join(dir, "scratch.txt"), "untracked\n");
    const trackedBefore = readFileSync(join(dir, "README.md"), "utf8");

    const info = await prepareWorkspace({ db: handle.db, project });
    expect(info.dirty).toBe(true);
    expect(info.dirtyFiles).toEqual(expect.arrayContaining(["README.md", "scratch.txt"]));
    expect(info.warnings.length).toBeGreaterThan(0);
    expect(info.warnings.join(" ")).toMatch(/uncommitted/i);
    expect(readFileSync(join(dir, "README.md"), "utf8")).toBe(trackedBefore);
  });

  it("adds the managed block to an untracked .gitignore but never modifies a tracked one", async () => {
    const untrackedDir = tempDir();
    makeGitRepo(untrackedDir);
    writeFileSync(join(untrackedDir, ".gitignore"), "node_modules/\n");
    const untracked = await setup(untrackedDir);
    await prepareWorkspace({ db: untracked.handle.db, project: untracked.project });
    expect(readFileSync(join(untrackedDir, ".gitignore"), "utf8")).toBe(
      `node_modules/\n${MANAGED_GITIGNORE_BLOCK}\n`,
    );

    const trackedDir = tempDir();
    makeGitRepo(trackedDir);
    writeFileSync(join(trackedDir, ".gitignore"), "node_modules/\n");
    gitCli(trackedDir, ["add", ".gitignore"]);
    gitCli(trackedDir, ["-c", "commit.gpgsign=false", "commit", "-m", "ignore node modules"]);
    const tracked = await setup(trackedDir);
    const info = await prepareWorkspace({ db: tracked.handle.db, project: tracked.project });
    expect(readFileSync(join(trackedDir, ".gitignore"), "utf8")).toBe("node_modules/\n");
    expect(info.warnings.join(" ")).toMatch(/tracked.*managed block/i);
  });

  it("rejects non-git directories with actionable remediation", async () => {
    const dir = tempDir();
    const { handle, project } = await setup(dir);
    await expect(prepareWorkspace({ db: handle.db, project })).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      remediation: expect.stringMatching(/git init/),
    });
  });
});

describe("startTaskWorktree", () => {
  it("creates an isolated worktree and branch, records status review and audits", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const task = await addTask(handle, "T-01", "Build feature");
    const baseSha = resolveCommit(dir, "main");

    const started = await startTaskWorktree({ db: handle.db, project, task });
    expect(started.worktree).toEqual({
      taskId: "T-01",
      branch: "eka/T-01-build-feature",
      worktreePath: join(dir, EKATOOLS_DIR, "worktrees", "T-01"),
      baseSha,
      created: true,
    });
    expect(started.task.status).toBe("review");
    expect(started.task.branch).toBe("eka/T-01-build-feature");
    expect(started.task.worktreePath).toBe(started.worktree.worktreePath);
    expect(started.task.baseSha).toBe(baseSha);
    expect(started.warnings).toEqual([]);

    expect(existsSync(join(started.worktree.worktreePath, "README.md"))).toBe(true);
    const persisted = await requireTask(handle, "T-01");
    expect(persisted).toMatchObject({
      status: "review",
      branch: "eka/T-01-build-feature",
      worktreePath: started.worktree.worktreePath,
      baseSha,
    });

    // Main checkout remains clean.
    expect(gitCli(dir, ["status", "--porcelain"])).toBe("");
    writeFileSync(join(started.worktree.worktreePath, "feature.txt"), "hello\n");
    expect(existsSync(join(dir, "feature.txt"))).toBe(false);

    const events = await listAuditEvents(handle.db, project.id, "T-01");
    expect(events.map((event) => event.type)).toEqual([
      "task.worktree_created",
      "task.branch_created",
      "task.status_changed",
    ]);
    expect(events[0]?.payload).toMatchObject({
      taskId: "T-01",
      branch: "eka/T-01-build-feature",
      baseSha,
    });

    // Idempotent replay returns the existing worktree.
    const replay = await startTaskWorktree({ db: handle.db, project, task: persisted });
    expect(replay.worktree).toMatchObject({
      branch: "eka/T-01-build-feature",
      worktreePath: started.worktree.worktreePath,
      created: false,
    });
    expect(replay.task.status).toBe("review");
    expect(existsSync(join(replay.worktree.worktreePath, "feature.txt"))).toBe(true);
  });

  it("disambiguates branch names for tasks with the same title", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const first = await addTask(handle, "T-01", "Same title");
    const second = await addTask(handle, "T-02", "Same title");

    const startedFirst = await startTaskWorktree({ db: handle.db, project, task: first });
    const startedSecond = await startTaskWorktree({ db: handle.db, project, task: second });
    expect(startedFirst.worktree.branch).toBe("eka/T-01-same-title");
    expect(startedSecond.worktree.branch).toBe("eka/T-02-same-title");
    expect(startedFirst.worktree.worktreePath).not.toBe(startedSecond.worktree.worktreePath);
    expect(gitCli(dir, ["status", "--porcelain"])).toBe("");
  });

  it("honors an explicit base ref", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const baseSha = resolveCommit(dir, "main");
    writeFileSync(join(dir, "README.md"), "# moved\n");
    gitCli(dir, ["add", "README.md"]);
    gitCli(dir, ["-c", "commit.gpgsign=false", "commit", "-m", "advance main"]);
    const task = await addTask(handle, "T-01", "From base");

    const started = await startTaskWorktree({ db: handle.db, project, task, base: baseSha });
    expect(started.worktree.baseSha).toBe(baseSha);
    expect(started.task.baseSha).toBe(baseSha);
    expect(readFileSync(join(started.worktree.worktreePath, "README.md"), "utf8")).toBe("# test\n");
  });

  it("rejects unmet dependencies naming the blockers", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    await addTask(handle, "T-01", "First task");
    const blocked = await addTask(handle, "T-02", "Second task", { dependsOn: ["T-01"] });

    await expect(
      startTaskWorktree({ db: handle.db, project, task: blocked }),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      details: { blocking: [{ id: "T-01", title: "First task", status: "backlog" }] },
      remediation: expect.stringContaining("T-01"),
    });
    expect(existsSync(join(dir, EKATOOLS_DIR, "worktrees", "T-02"))).toBe(false);

    await updateTask(handle.db, "T-01", { status: "done" });
    const started = await startTaskWorktree({ db: handle.db, project, task: blocked });
    expect(started.task.status).toBe("review");
  });

  it("rejects done or cancelled tasks", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    await addTask(handle, "T-01", "Done task");
    await updateTask(handle.db, "T-01", { status: "done" });
    await expect(
      startTaskWorktree({ db: handle.db, project, task: await requireTask(handle, "T-01") }),
    ).rejects.toMatchObject({ code: "CONFLICT_TASK_NOT_REVIEWABLE" });

    await updateTask(handle.db, "T-01", { status: "cancelled" });
    await expect(
      startTaskWorktree({ db: handle.db, project, task: await requireTask(handle, "T-01") }),
    ).rejects.toMatchObject({ code: "CONFLICT_TASK_NOT_REVIEWABLE" });
  });

  it("rejects non-git directories", async () => {
    const dir = tempDir();
    const { handle, project } = await setup(dir);
    const task = await addTask(handle, "T-01", "No repo");
    await expect(startTaskWorktree({ db: handle.db, project, task })).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      remediation: expect.stringMatching(/git init/),
    });
  });

  it("recovers a missing worktree directory when the branch still exists", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const task = await addTask(handle, "T-01", "Recover me");
    const started = await startTaskWorktree({ db: handle.db, project, task });
    removeDir(started.worktree.worktreePath);
    gitCli(dir, ["worktree", "prune"]);

    const restarted = await startTaskWorktree({
      db: handle.db,
      project,
      task: await requireTask(handle, "T-01"),
    });
    expect(restarted.worktree.created).toBe(true);
    expect(restarted.worktree.branch).toBe("eka/T-01-recover-me");
    expect(restarted.warnings.join(" ")).toMatch(/recover/i);
    expect(existsSync(join(started.worktree.worktreePath, "README.md"))).toBe(true);
  });
});

describe("cleanupTaskWorktree", () => {
  it("removes a clean worktree and deletes only the eka branch", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const task = await addTask(handle, "T-01", "Cleanup");
    const started = await startTaskWorktree({ db: handle.db, project, task });
    const worktreePath = started.worktree.worktreePath;

    const result = await cleanupTaskWorktree({
      db: handle.db,
      project,
      task: started.task,
      deleteBranch: true,
    });
    expect(result).toEqual({ removedWorktree: true, deletedBranch: true, warnings: [] });
    expect(existsSync(worktreePath)).toBe(false);
    expect(gitCli(dir, ["branch", "--list", "eka/T-01-cleanup"])).toBe("");
    expect(gitCli(dir, ["status", "--porcelain"])).toBe("");

    const updated = await requireTask(handle, "T-01");
    expect(updated).toMatchObject({
      worktreePath: null,
      branch: null,
      baseSha: expect.any(String),
    });
    const types = (await listAuditEvents(handle.db, project.id, "T-01")).map((e) => e.type);
    expect(types).toContain("task.worktree_removed");
    expect(types).toContain("task.branch_deleted");

    const again = await cleanupTaskWorktree({ db: handle.db, project, task: updated });
    expect(again).toEqual({ removedWorktree: false, deletedBranch: false, warnings: [] });
  });

  it("refuses to remove a dirty worktree without force", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const task = await addTask(handle, "T-01", "Dirty");
    const started = await startTaskWorktree({ db: handle.db, project, task });
    writeFileSync(join(started.worktree.worktreePath, "README.md"), "# dirty\n");
    writeFileSync(join(started.worktree.worktreePath, "scratch.txt"), "x\n");

    await expect(
      cleanupTaskWorktree({ db: handle.db, project, task: started.task }),
    ).rejects.toMatchObject({
      code: "CONFLICT_WORKTREE_DIRTY",
      details: {
        taskId: "T-01",
        dirtyFiles: expect.arrayContaining(["README.md", "scratch.txt"]),
      },
      remediation: expect.stringMatching(/force/i),
    });
    expect(existsSync(started.worktree.worktreePath)).toBe(true);
    expect(gitCli(dir, ["branch", "--format=%(refname:short)", "--list", "eka/T-01-dirty"])).toBe(
      "eka/T-01-dirty",
    );
    expect(readFileSync(join(dir, "README.md"), "utf8")).toBe("# test\n");

    const forced = await cleanupTaskWorktree({
      db: handle.db,
      project,
      task: started.task,
      force: true,
    });
    expect(forced).toEqual({ removedWorktree: true, deletedBranch: true, warnings: [] });
    expect(existsSync(started.worktree.worktreePath)).toBe(false);
  });

  it("can keep the branch and refuses to delete non-eka branches", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const task = await addTask(handle, "T-01", "Keep branch");
    const started = await startTaskWorktree({ db: handle.db, project, task });
    const kept = await cleanupTaskWorktree({
      db: handle.db,
      project,
      task: started.task,
      deleteBranch: false,
    });
    expect(kept).toEqual({ removedWorktree: true, deletedBranch: false, warnings: [] });
    expect(gitCli(dir, ["branch", "--list", "eka/T-01-keep-branch"])).toBe("eka/T-01-keep-branch");
    expect((await getTaskById(handle.db, "T-01"))?.branch).toBe("eka/T-01-keep-branch");

    const unsafe = { ...started.task, branch: "main", worktreePath: null };
    const result = await cleanupTaskWorktree({ db: handle.db, project, task: unsafe });
    expect(result.deletedBranch).toBe(false);
    expect(result.warnings.join(" ")).toMatch(/refusing/i);
    expect(gitCli(dir, ["branch", "--format=%(refname:short)", "--list", "main"])).toBe("main");
  });

  it("handles an unregistered leftover directory safely", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const task = await addTask(handle, "T-01", "Leftover");
    const orphanPath = join(dir, EKATOOLS_DIR, "worktrees", "T-01");
    mkdirSync(orphanPath, { recursive: true });
    writeFileSync(join(orphanPath, "leftover.txt"), "x");
    const orphan = { ...task, branch: null, worktreePath: orphanPath };

    const refused = await cleanupTaskWorktree({ db: handle.db, project, task: orphan });
    expect(refused.removedWorktree).toBe(false);
    expect(refused.warnings.join(" ")).toMatch(/not a registered git worktree/i);
    expect(existsSync(orphanPath)).toBe(true);

    const forced = await cleanupTaskWorktree({
      db: handle.db,
      project,
      task: orphan,
      force: true,
    });
    expect(forced.removedWorktree).toBe(true);
    expect(existsSync(orphanPath)).toBe(false);
  });
});

describe("cleanMergedWorktrees", () => {
  it("cleans done clean worktrees, skips dirty or active ones and never forces", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const clean = await startTaskWorktree({
      db: handle.db,
      project,
      task: await addTask(handle, "T-01", "Clean done"),
    });
    const dirty = await startTaskWorktree({
      db: handle.db,
      project,
      task: await addTask(handle, "T-02", "Dirty done"),
    });
    const active = await startTaskWorktree({
      db: handle.db,
      project,
      task: await addTask(handle, "T-03", "Still review"),
    });
    await updateTask(handle.db, "T-01", { status: "done" });
    await updateTask(handle.db, "T-02", { status: "done" });
    writeFileSync(join(dirty.worktree.worktreePath, "wip.txt"), "wip\n");

    const result = await cleanMergedWorktrees({ db: handle.db, project });
    expect(result.cleaned).toEqual(["T-01"]);
    expect(result.skipped).toEqual([{ taskId: "T-02", reason: expect.stringMatching(/dirty/i) }]);
    expect(existsSync(clean.worktree.worktreePath)).toBe(false);
    expect(existsSync(dirty.worktree.worktreePath)).toBe(true);
    expect(existsSync(active.worktree.worktreePath)).toBe(true);
    expect((await getTaskById(handle.db, "T-02"))?.status).toBe("done");
  });
});

describe("recoverTaskWorktree", () => {
  it("reattaches an existing branch and audits the recovery", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const task = await addTask(handle, "T-01", "Recover");
    const started = await startTaskWorktree({ db: handle.db, project, task });
    gitCli(dir, ["worktree", "remove", started.worktree.worktreePath]);
    const detached = await requireTask(handle, "T-01");
    expect(detached.worktreePath).toBe(started.worktree.worktreePath);

    const recovered = await recoverTaskWorktree({ db: handle.db, project, task: detached });
    expect(recovered.recovered).toBe(true);
    expect(recovered.worktreePath).toBe(started.worktree.worktreePath);
    expect(existsSync(join(started.worktree.worktreePath, "README.md"))).toBe(true);
    expect(recovered.task.worktreePath).toBe(started.worktree.worktreePath);
    expect(recovered.task.status).toBe("review");

    const types = (await listAuditEvents(handle.db, project.id, "T-01")).map((e) => e.type);
    expect(types).toContain("task.worktree_recovered");

    const again = await recoverTaskWorktree({
      db: handle.db,
      project,
      task: recovered.task,
    });
    expect(again.recovered).toBe(false);
  });

  it("preserves done status and rejects missing branches or conflicting directories", async () => {
    const dir = tempDir();
    makeIgnoredRepo(dir);
    const { handle, project } = await setup(dir);
    const task = await addTask(handle, "T-01", "Recover done");
    const started = await startTaskWorktree({ db: handle.db, project, task });
    gitCli(dir, ["worktree", "remove", started.worktree.worktreePath]);
    await updateTask(handle.db, "T-01", { status: "done" });
    const done = await requireTask(handle, "T-01");
    const recovered = await recoverTaskWorktree({ db: handle.db, project, task: done });
    expect(recovered.recovered).toBe(true);
    expect(recovered.task.status).toBe("done");

    const noBranch = await addTask(handle, "T-02", "No branch");
    await expect(
      recoverTaskWorktree({ db: handle.db, project, task: noBranch }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    const missingBranch = { ...noBranch, id: "T-03", branch: "eka/T-03-missing" };
    await expect(
      recoverTaskWorktree({ db: handle.db, project, task: missingBranch }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    const conflictBranch = "eka/T-04-conflict";
    gitCli(dir, ["branch", conflictBranch]);
    const conflictTask = { ...noBranch, id: "T-04", branch: conflictBranch };
    mkdirSync(join(dir, EKATOOLS_DIR, "worktrees", "T-04"), { recursive: true });
    writeFileSync(join(dir, EKATOOLS_DIR, "worktrees", "T-04", "occupied.txt"), "x");
    await expect(
      recoverTaskWorktree({ db: handle.db, project, task: conflictTask }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });
});
