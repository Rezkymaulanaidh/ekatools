import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import {
  EKATOOLS_DIR,
  EkaError,
  MANAGED_GITIGNORE_BLOCK,
  type TaskDto,
  type TaskStatus,
  type WorkspaceInfo,
} from "@ekatools/shared";
import type { Kysely } from "kysely";
import { recordAuditEvent } from "../db/repositories/audit";
import type { ProjectRow } from "../db/repositories/projects";
import { getTaskById, listTasks, type UpdateTaskPatch, updateTask } from "../db/repositories/tasks";
import type { Database } from "../db/schema";
import { readProjectConfig } from "../projects/config";
import { detectTaskConflictWarnings } from "./execution";
import {
  branchExists,
  findWorktree,
  getGitStatus,
  isGitRepository,
  listWorktrees,
  parsePorcelainFiles,
  resolveBaseRef,
  resolveCommit,
  runGit,
  runGitChecked,
} from "./git";
import { assertSafeTaskId, makeTaskBranchName, makeTaskSlug } from "./slug";

export { makeTaskBranchName, makeTaskSlug };

const WORKSPACE_SUBDIRS = ["worktrees", "runs", "artifacts", "previews", "deployments"] as const;

export interface PrepareWorkspaceInput {
  db: Kysely<Database>;
  project: ProjectRow;
  base?: string;
}

export interface StartTaskWorktreeInput {
  db: Kysely<Database>;
  project: ProjectRow;
  task: TaskDto;
  base?: string;
}

export interface StartTaskWorktreeResult {
  task: TaskDto;
  worktree: {
    taskId: string;
    branch: string;
    worktreePath: string;
    baseSha: string;
    created: boolean;
  };
  warnings: string[];
}

export interface CleanupTaskWorktreeInput {
  db: Kysely<Database>;
  project: ProjectRow;
  task: TaskDto;
  deleteBranch?: boolean;
  force?: boolean;
}

export interface CleanupTaskWorktreeResult {
  removedWorktree: boolean;
  deletedBranch: boolean;
  warnings: string[];
}

export interface CleanTaskWorktreesResult {
  cleaned: string[];
  skipped: Array<{ taskId: string; reason: string }>;
}

export interface RecoverTaskWorktreeResult {
  task: TaskDto;
  recovered: boolean;
  worktreePath: string | null;
}

export function worktreePathForTask(rootPath: string, taskId: string): string {
  assertSafeTaskId(taskId);
  return join(resolve(rootPath), EKATOOLS_DIR, "worktrees", taskId);
}

function isInsidePath(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel.length > 0 && !rel.startsWith("..") && !isAbsolute(rel);
}

function isGitTracked(rootPath: string, relPath: string): boolean {
  return runGit(["ls-files", "--error-unmatch", "--", relPath], { cwd: rootPath }).ok;
}

function ensureWorkspaceDirs(rootPath: string): void {
  for (const subdir of WORKSPACE_SUBDIRS) {
    mkdirSync(join(rootPath, EKATOOLS_DIR, subdir), { recursive: true });
  }
}

function ensureManagedGitignore(rootPath: string): { updated: boolean; warnings: string[] } {
  const gitignorePath = join(rootPath, ".gitignore");
  const existing = existsSync(gitignorePath) ? readFileSync(gitignorePath, "utf8") : null;
  if (existing?.includes(MANAGED_GITIGNORE_BLOCK)) {
    return { updated: false, warnings: [] };
  }
  if (existing !== null && isGitTracked(rootPath, ".gitignore")) {
    return {
      updated: false,
      warnings: [
        `.gitignore is tracked and missing the ekatools managed block; add it manually:\n${MANAGED_GITIGNORE_BLOCK}`,
      ],
    };
  }
  let next = existing ?? "";
  if (next.length > 0 && !next.endsWith("\n")) next += "\n";
  next += `${MANAGED_GITIGNORE_BLOCK}\n`;
  writeFileSync(gitignorePath, next);
  return { updated: true, warnings: [] };
}

export function inspectWorkspace(rootPath: string, opts: { base?: string } = {}): WorkspaceInfo {
  const root = resolve(rootPath);
  if (!isGitRepository(root)) {
    throw new EkaError("VALIDATION_ERROR", `Not a git repository: ${root}`, {
      details: { rootPath: root },
      remediation: `Run \`git init\` in ${root}, create an initial commit, then rerun \`eka workspace prepare\`.`,
    });
  }
  const baseBranch = resolveBaseRef(root, opts.base);
  const baseSha = resolveCommit(root, baseBranch);
  const status = getGitStatus(root);
  const warnings: string[] = [];
  if (status.dirty) {
    warnings.push(
      `Main checkout has uncommitted changes (${status.dirtyFiles.length} files); ekatools will not modify tracked files.`,
    );
  }
  ensureWorkspaceDirs(root);
  const gitignoreResult = ensureManagedGitignore(root);
  warnings.push(...gitignoreResult.warnings);
  return {
    rootPath: root,
    isGitRepo: true,
    baseBranch,
    baseSha,
    headSha: status.headSha ?? baseSha,
    dirty: status.dirty,
    dirtyFiles: status.dirtyFiles,
    warnings,
  };
}

export async function prepareWorkspace(input: PrepareWorkspaceInput): Promise<WorkspaceInfo> {
  const workspace = inspectWorkspace(input.project.rootPath, {
    base: input.base ?? input.project.baseBranch,
  });
  await recordAuditEvent(input.db, {
    projectId: input.project.id,
    type: "workspace.prepared",
    payload: {
      rootPath: workspace.rootPath,
      baseBranch: workspace.baseBranch,
      baseSha: workspace.baseSha,
      headSha: workspace.headSha,
      dirty: workspace.dirty,
      dirtyFiles: workspace.dirtyFiles,
      warnings: workspace.warnings,
    },
  });
  return workspace;
}

async function findBlockingDependencies(
  db: Kysely<Database>,
  projectId: string,
  task: TaskDto,
): Promise<Array<{ id: string; title: string; status: TaskStatus }>> {
  if (task.dependsOn.length === 0) return [];
  const all = await listTasks(db, projectId);
  const byId = new Map(all.map((item) => [item.id, item]));
  const blocking: Array<{ id: string; title: string; status: TaskStatus }> = [];
  for (const dependencyId of task.dependsOn) {
    const dependency = byId.get(dependencyId);
    if (!dependency) {
      blocking.push({ id: dependencyId, title: dependencyId, status: "blocked" });
    } else if (dependency.status !== "done") {
      blocking.push({ id: dependency.id, title: dependency.title, status: dependency.status });
    }
  }
  return blocking;
}

function assertNotReviewable(task: TaskDto, action: string): void {
  if (task.status === "done" || task.status === "cancelled") {
    throw new EkaError(
      "CONFLICT_TASK_NOT_REVIEWABLE",
      `Task ${task.id} cannot ${action} while its status is ${task.status}`,
      {
        details: { taskId: task.id, status: task.status },
        remediation:
          "Only tasks in an active review state can be started, approved, rejected or changed.",
      },
    );
  }
}

export async function startTaskWorktree(
  input: StartTaskWorktreeInput,
): Promise<StartTaskWorktreeResult> {
  const { db, project } = input;
  const root = resolve(project.rootPath);
  if (!isGitRepository(root)) {
    throw new EkaError("VALIDATION_ERROR", `Not a git repository: ${root}`, {
      details: { rootPath: root },
      remediation:
        "Run `git init` in the project root, create an initial commit, then retry `eka task start`.",
    });
  }
  const current = await getTaskById(db, input.task.id);
  if (!current || current.projectId !== project.id) {
    throw new EkaError("NOT_FOUND", `Task ${input.task.id} not found in project ${project.id}`, {
      remediation: "List tasks and use an existing task id.",
    });
  }
  assertNotReviewable(current, "start a worktree");

  const blocking = await findBlockingDependencies(db, project.id, current);
  if (blocking.length > 0) {
    const names = blocking.map((item) => `${item.id} (${item.title})`).join(", ");
    throw new EkaError("VALIDATION_ERROR", `Task ${current.id} is blocked by ${names}`, {
      details: { blocking },
      remediation: `Complete the blocking dependencies first: ${names}.`,
    });
  }

  const workspace = await prepareWorkspace({ db, project, base: input.base });
  const baseSha = workspace.baseSha;
  const warnings = [...workspace.warnings];
  try {
    let config: ReturnType<typeof readProjectConfig> | undefined;
    try {
      config = readProjectConfig(root);
    } catch {
      config = undefined;
    }
    warnings.push(
      ...(await detectTaskConflictWarnings({
        db,
        project,
        task: current,
        ...(config !== undefined ? { config } : {}),
      })),
    );
  } catch {
    // Conflict warnings are advisory; do not block worktree creation.
  }
  const canonical = worktreePathForTask(root, current.id);
  const registered = findWorktree(root, canonical);

  const recordedMatches =
    current.worktreePath !== null && resolve(root, current.worktreePath) === canonical;
  if (registered && existsSync(canonical) && current.branch && recordedMatches) {
    return {
      task: current,
      worktree: {
        taskId: current.id,
        branch: current.branch,
        worktreePath: canonical,
        baseSha: current.baseSha ?? baseSha,
        created: false,
      },
      warnings,
    };
  }

  if (registered && !existsSync(canonical)) {
    runGit(["worktree", "prune"], { cwd: root, allowFailure: true });
  }

  if (existsSync(canonical)) {
    const stillRegistered = findWorktree(root, canonical);
    if (stillRegistered) {
      throw new EkaError(
        "VALIDATION_ERROR",
        `Worktree path ${canonical} is already registered on branch ${stillRegistered.branch ?? "(detached)"}`,
        {
          details: { worktreePath: canonical, branch: stillRegistered.branch },
          remediation:
            "Remove the conflicting worktree with `git worktree remove` or pick another task id.",
        },
      );
    }
    if (readdirSync(canonical).length > 0) {
      throw new EkaError("VALIDATION_ERROR", `Worktree path already exists: ${canonical}`, {
        details: { worktreePath: canonical },
        remediation: "Move or remove the conflicting directory, then retry.",
      });
    }
    rmdirSync(canonical);
  }

  if (current.branch && branchExists(root, current.branch)) {
    const other = listWorktrees(root).find(
      (entry) => entry.branch === current.branch && entry.path !== canonical,
    );
    if (other) {
      throw new EkaError(
        "VALIDATION_ERROR",
        `Branch ${current.branch} is already checked out at ${other.path}`,
        {
          details: { branch: current.branch, worktreePath: other.path },
          remediation: "Remove the other worktree that has this branch checked out, then retry.",
        },
      );
    }
    mkdirSync(join(root, EKATOOLS_DIR, "worktrees"), { recursive: true });
    runGitChecked(["worktree", "add", canonical, current.branch], { cwd: root });
    warnings.push(`Recovered existing branch ${current.branch} at ${canonical}.`);
    const nextStatus: TaskStatus = current.status === "changes" ? "changes" : "review";
    const recoveredBase = current.baseSha ?? baseSha;
    const updated = await updateTask(db, current.id, {
      worktreePath: canonical,
      baseSha: recoveredBase,
      status: nextStatus,
    });
    if (!updated) {
      throw new EkaError("INTERNAL_ERROR", `Failed to update task ${current.id}`, {});
    }
    await recordAuditEvent(db, {
      projectId: project.id,
      taskId: current.id,
      type: "task.worktree_created",
      payload: {
        taskId: current.id,
        branch: current.branch,
        worktreePath: canonical,
        baseSha: recoveredBase,
        recovered: true,
      },
    });
    if (nextStatus !== current.status) {
      await recordAuditEvent(db, {
        projectId: project.id,
        taskId: current.id,
        type: "task.status_changed",
        payload: { taskId: current.id, from: current.status, to: nextStatus },
      });
    }
    return {
      task: updated,
      worktree: {
        taskId: current.id,
        branch: current.branch,
        worktreePath: canonical,
        baseSha: recoveredBase,
        created: true,
      },
      warnings,
    };
  }

  const branch = await makeTaskBranchName(db, project.id, current.id, current.title, root);
  mkdirSync(join(root, EKATOOLS_DIR, "worktrees"), { recursive: true });
  runGitChecked(["worktree", "add", canonical, "-b", branch, baseSha], { cwd: root });
  const updated = await updateTask(db, current.id, {
    branch,
    worktreePath: canonical,
    baseSha,
    status: "review",
  });
  if (!updated) {
    throw new EkaError("INTERNAL_ERROR", `Failed to update task ${current.id}`, {});
  }
  await recordAuditEvent(db, {
    projectId: project.id,
    taskId: current.id,
    type: "task.worktree_created",
    payload: { taskId: current.id, branch, worktreePath: canonical, baseSha, created: true },
  });
  await recordAuditEvent(db, {
    projectId: project.id,
    taskId: current.id,
    type: "task.branch_created",
    payload: { taskId: current.id, branch, baseSha },
  });
  await recordAuditEvent(db, {
    projectId: project.id,
    taskId: current.id,
    type: "task.status_changed",
    payload: { taskId: current.id, from: current.status, to: "review" },
  });
  return {
    task: updated,
    worktree: { taskId: current.id, branch, worktreePath: canonical, baseSha, created: true },
    warnings,
  };
}

export async function cleanupTaskWorktree(
  input: CleanupTaskWorktreeInput,
): Promise<CleanupTaskWorktreeResult> {
  const { db, project, task } = input;
  const root = resolve(project.rootPath);
  const force = input.force === true;
  const warnings: string[] = [];

  if (!isGitRepository(root)) {
    if (!task.worktreePath && !task.branch) {
      return { removedWorktree: false, deletedBranch: false, warnings };
    }
    throw new EkaError("VALIDATION_ERROR", `Not a git repository: ${root}`, {
      details: { rootPath: root },
      remediation: "Restore the git repository at the project root, then retry cleanup.",
    });
  }

  const worktreesDir = join(root, EKATOOLS_DIR, "worktrees");
  const canonical = worktreePathForTask(root, task.id);
  let targetPath: string | null = null;
  if (task.worktreePath) {
    const candidate = resolve(root, task.worktreePath);
    if (isInsidePath(worktreesDir, candidate)) {
      targetPath = candidate;
    } else {
      warnings.push(`Refusing to clean worktree outside ${worktreesDir}: ${task.worktreePath}`);
    }
  } else if (existsSync(canonical) || findWorktree(root, canonical)) {
    targetPath = canonical;
  }

  let removedWorktree = false;
  let deletedBranch = false;

  if (targetPath) {
    const registered = findWorktree(root, targetPath);
    if (registered) {
      if (!existsSync(targetPath)) {
        runGit(["worktree", "prune"], { cwd: root, allowFailure: true });
      } else {
        const status = runGit(["status", "--porcelain=v1"], { cwd: targetPath });
        const dirtyFiles = status.ok ? parsePorcelainFiles(status.stdout) : [];
        if (dirtyFiles.length > 0 && !force) {
          throw new EkaError(
            "CONFLICT_WORKTREE_DIRTY",
            `Task worktree ${task.id} has uncommitted changes`,
            {
              details: { taskId: task.id, worktreePath: targetPath, dirtyFiles },
              remediation:
                "Commit, stash, or discard the changes in the task worktree, or retry cleanup with force=true.",
            },
          );
        }
        const args = ["worktree", "remove"];
        if (force || dirtyFiles.length > 0) args.push("--force");
        args.push(targetPath);
        runGitChecked(args, { cwd: root });
        removedWorktree = true;
        runGit(["worktree", "prune"], { cwd: root, allowFailure: true });
      }
    } else if (existsSync(targetPath)) {
      if (!force) {
        warnings.push(
          `Directory ${targetPath} is not a registered git worktree; refusing to remove without force.`,
        );
      } else {
        rmSync(targetPath, { recursive: true, force: true });
        removedWorktree = true;
        runGit(["worktree", "prune"], { cwd: root, allowFailure: true });
      }
    }
  }

  let removedBranchName: string | null = null;
  if (task.branch && input.deleteBranch !== false) {
    if (!task.branch.startsWith("eka/") || task.branch.length <= 4) {
      warnings.push(`Refusing to delete non-ekatools branch ${task.branch}.`);
    } else if (branchExists(root, task.branch)) {
      const result = runGit(["branch", "-D", task.branch], { cwd: root });
      if (result.ok) {
        deletedBranch = true;
        removedBranchName = task.branch;
      } else {
        warnings.push(`Could not delete branch ${task.branch}: ${result.stderr.trim()}`);
      }
    }
  }

  const patch: UpdateTaskPatch = {};
  if (task.worktreePath !== null) patch.worktreePath = null;
  if (deletedBranch && task.branch !== null) patch.branch = null;
  if (Object.keys(patch).length > 0) {
    await updateTask(db, task.id, patch);
  }

  if (removedWorktree && targetPath) {
    await recordAuditEvent(db, {
      projectId: project.id,
      taskId: task.id,
      type: "task.worktree_removed",
      payload: { taskId: task.id, worktreePath: targetPath, forced: force },
    });
  }
  if (removedBranchName) {
    await recordAuditEvent(db, {
      projectId: project.id,
      taskId: task.id,
      type: "task.branch_deleted",
      payload: { taskId: task.id, branch: removedBranchName },
    });
  }

  return { removedWorktree, deletedBranch, warnings };
}

export async function cleanMergedWorktrees(input: {
  db: Kysely<Database>;
  project: ProjectRow;
}): Promise<CleanTaskWorktreesResult> {
  const tasks = await listTasks(input.db, input.project.id);
  const cleaned: string[] = [];
  const skipped: Array<{ taskId: string; reason: string }> = [];

  for (const task of tasks) {
    if (task.status !== "done") continue;
    if (!task.worktreePath && !task.branch) continue;
    if (task.branch && !task.branch.startsWith("eka/")) {
      skipped.push({ taskId: task.id, reason: `non-ekatools branch ${task.branch}` });
      continue;
    }
    try {
      const result = await cleanupTaskWorktree({
        db: input.db,
        project: input.project,
        task,
        deleteBranch: true,
        force: false,
      });
      if (result.removedWorktree || result.deletedBranch) {
        cleaned.push(task.id);
      } else if (result.warnings.length > 0) {
        skipped.push({ taskId: task.id, reason: result.warnings.join("; ") });
      } else {
        skipped.push({ taskId: task.id, reason: "nothing to clean" });
      }
    } catch (error) {
      if (error instanceof EkaError && error.code === "CONFLICT_WORKTREE_DIRTY") {
        skipped.push({ taskId: task.id, reason: "dirty worktree" });
      } else {
        skipped.push({
          taskId: task.id,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  return { cleaned, skipped };
}

export async function recoverTaskWorktree(input: {
  db: Kysely<Database>;
  project: ProjectRow;
  task: TaskDto;
}): Promise<RecoverTaskWorktreeResult> {
  const { db, project } = input;
  const root = resolve(project.rootPath);
  if (!isGitRepository(root)) {
    throw new EkaError("VALIDATION_ERROR", `Not a git repository: ${root}`, {
      details: { rootPath: root },
      remediation: "Run `git init` in the project root, create an initial commit, then retry.",
    });
  }
  const current = (await getTaskById(db, input.task.id)) ?? input.task;
  if (current.projectId !== project.id) {
    throw new EkaError("NOT_FOUND", `Task ${current.id} not found in project ${project.id}`, {
      remediation: "List tasks and use an existing task id.",
    });
  }
  if (current.status === "cancelled") {
    throw new EkaError("CONFLICT_TASK_NOT_REVIEWABLE", `Task ${current.id} was cancelled`, {
      details: { taskId: current.id, status: current.status },
      remediation: "Start a new task instead of recovering a cancelled one.",
    });
  }
  if (!current.branch) {
    throw new EkaError("VALIDATION_ERROR", `Task ${current.id} has no branch to recover`, {
      details: { taskId: current.id },
      remediation: `Start the task first with \`eka task start ${current.id}\`.`,
    });
  }
  if (!branchExists(root, current.branch)) {
    throw new EkaError("VALIDATION_ERROR", `Branch ${current.branch} no longer exists`, {
      details: { taskId: current.id, branch: current.branch },
      remediation: `Start the task again to create a fresh branch: \`eka task start ${current.id}\`.`,
    });
  }

  const path = worktreePathForTask(root, current.id);
  const registered = findWorktree(root, path);
  if (registered && existsSync(path)) {
    if (current.worktreePath === path) {
      return { task: current, recovered: false, worktreePath: path };
    }
    const updated = await updateTask(db, current.id, { worktreePath: path });
    return { task: updated ?? current, recovered: false, worktreePath: path };
  }

  if (existsSync(path)) {
    if (readdirSync(path).length > 0) {
      throw new EkaError(
        "VALIDATION_ERROR",
        `Worktree path already exists and is not registered: ${path}`,
        {
          details: { taskId: current.id, worktreePath: path },
          remediation: "Move or remove the conflicting directory, then retry recovery.",
        },
      );
    }
    rmdirSync(path);
  }

  const other = listWorktrees(root).find(
    (entry) => entry.branch === current.branch && entry.path !== path,
  );
  if (other) {
    throw new EkaError(
      "VALIDATION_ERROR",
      `Branch ${current.branch} is already checked out at ${other.path}`,
      {
        details: { taskId: current.id, branch: current.branch, worktreePath: other.path },
        remediation:
          "Remove the other worktree that has this branch checked out, then retry recovery.",
      },
    );
  }

  mkdirSync(join(root, EKATOOLS_DIR, "worktrees"), { recursive: true });
  runGitChecked(["worktree", "add", path, current.branch], { cwd: root });
  const baseSha = current.baseSha ?? resolveCommit(root, project.baseBranch);
  const nextStatus: TaskStatus = current.status === "done" ? "done" : "review";
  const updated = await updateTask(db, current.id, {
    worktreePath: path,
    baseSha,
    status: nextStatus,
  });
  if (!updated) {
    throw new EkaError("INTERNAL_ERROR", `Failed to update task ${current.id}`, {});
  }
  await recordAuditEvent(db, {
    projectId: project.id,
    taskId: current.id,
    type: "task.worktree_recovered",
    payload: { taskId: current.id, branch: current.branch, worktreePath: path, baseSha },
  });
  if (nextStatus !== current.status) {
    await recordAuditEvent(db, {
      projectId: project.id,
      taskId: current.id,
      type: "task.status_changed",
      payload: { taskId: current.id, from: current.status, to: nextStatus },
    });
  }
  return { task: updated, recovered: true, worktreePath: path };
}
