import {
  type AuditEventDto,
  type CheckpointDto,
  EkaError,
  type RunDto,
  type TaskDto,
} from "@ekatools/shared";
import type { Kysely } from "kysely";
import { findLatestApprovalForTask, listApprovalsForTask } from "../db/repositories/approvals";
import { listAuditEvents, recordAuditEvent } from "../db/repositories/audit";
import {
  getCheckpointById,
  insertCheckpointRecord,
  listCheckpointRecords,
} from "../db/repositories/checkpoints";
import type { ProjectRow } from "../db/repositories/projects";
import { listRunsByTask } from "../db/repositories/runs";
import { getTaskById, updateTask } from "../db/repositories/tasks";
import type { Database } from "../db/schema";
import {
  branchExists,
  getGitStatus,
  isGitRepository,
  listLocalBranches,
  listWorktrees,
  resolveCommit,
  runGit,
  runGitChecked,
} from "./git";

function parseJsonRecord(value: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through
  }
  return {};
}

async function requireTask(
  db: Kysely<Database>,
  project: ProjectRow,
  taskId: string,
): Promise<TaskDto> {
  const task = await getTaskById(db, taskId);
  if (!task || task.projectId !== project.id) {
    throw new EkaError("NOT_FOUND", `Task ${taskId} not found in project ${project.id}`, {
      remediation: "List tasks with `eka task list` and use an existing task id.",
    });
  }
  return task;
}

export interface CreateCheckpointOptions {
  db: Kysely<Database>;
  project: ProjectRow;
  taskId?: string;
  runId?: string;
  label: string;
  kind?: string;
  ref?: string;
}

export async function createCheckpoint(options: CreateCheckpointOptions): Promise<CheckpointDto> {
  const { db, project } = options;
  let location = project.rootPath;
  let task: TaskDto | null = null;
  if (options.taskId !== undefined) {
    task = await requireTask(db, project, options.taskId);
    if (task.worktreePath && isGitRepository(task.worktreePath)) location = task.worktreePath;
  }
  if (!isGitRepository(location)) {
    throw new EkaError("VALIDATION_ERROR", `Not a git repository: ${location}`);
  }
  const requestedRef = options.ref?.trim() || "HEAD";
  const headSha = resolveCommit(location, requestedRef);
  const status = getGitStatus(location);
  const metadata = JSON.stringify({
    branch: status.branch,
    headSha,
    taskStatus: task?.status ?? null,
    taskBranch: task?.branch ?? null,
    worktreePath: task?.worktreePath ?? null,
    dirty: status.dirty,
  });
  const checkpoint = await insertCheckpointRecord(db, {
    projectId: project.id,
    taskId: options.taskId ?? null,
    runId: options.runId ?? null,
    label: options.label.trim() || `checkpoint-${headSha.slice(0, 7)}`,
    kind: options.kind?.trim() || "git-ref",
    ref: headSha,
    metadata,
  });
  await recordAuditEvent(db, {
    projectId: project.id,
    taskId: options.taskId,
    type: "checkpoint.created",
    payload: {
      checkpointId: checkpoint.id,
      label: checkpoint.label,
      ref: checkpoint.ref,
      kind: checkpoint.kind,
    },
  });
  return checkpoint;
}

export async function listCheckpoints(
  db: Kysely<Database>,
  project: ProjectRow,
  taskId?: string,
): Promise<CheckpointDto[]> {
  return listCheckpointRecords(db, project.id, taskId);
}

export interface RestoreCheckpointInput {
  db: Kysely<Database>;
  project: ProjectRow;
  checkpointId: string;
  confirm: boolean;
  force?: boolean;
}

export interface RestoreCheckpointResult {
  checkpoint: CheckpointDto;
  taskId: string | null;
  location: string;
  headSha: string;
}

export async function restoreCheckpoint(
  input: RestoreCheckpointInput,
): Promise<RestoreCheckpointResult> {
  if (input.confirm !== true) {
    throw new EkaError("CONFIRMATION_REQUIRED", "Restoring a checkpoint is destructive.", {
      remediation: "Re-run with --confirm to reset the worktree to the checkpoint ref.",
    });
  }
  const checkpoint = await getCheckpointById(input.db, input.checkpointId);
  if (!checkpoint || checkpoint.projectId !== input.project.id) {
    throw new EkaError("NOT_FOUND", `Checkpoint ${input.checkpointId} was not found.`);
  }
  let location = input.project.rootPath;
  if (checkpoint.taskId !== null) {
    const task = await getTaskById(input.db, checkpoint.taskId);
    if (task?.worktreePath && isGitRepository(task.worktreePath)) location = task.worktreePath;
  }
  if (!isGitRepository(location)) {
    throw new EkaError("VALIDATION_ERROR", `Not a git repository: ${location}`);
  }
  const status = getGitStatus(location);
  if (status.dirty && input.force !== true) {
    throw new EkaError(
      "CONFLICT_WORKTREE_DIRTY",
      `Cannot restore checkpoint while ${location} has uncommitted changes.`,
      {
        remediation: "Commit or stash changes first, or pass --force to discard local changes.",
      },
    );
  }
  const target = resolveCommit(location, checkpoint.ref);
  runGitChecked(["reset", "--hard", target], { cwd: location });
  await recordAuditEvent(input.db, {
    projectId: input.project.id,
    taskId: checkpoint.taskId ?? undefined,
    type: "checkpoint.restored",
    payload: { checkpointId: checkpoint.id, ref: target, location, forced: input.force === true },
  });
  return {
    checkpoint,
    taskId: checkpoint.taskId,
    location,
    headSha: target,
  };
}

export interface CleanupBranchesResult {
  deleted: string[];
  skipped: Array<{ taskId: string; branch: string; reason: string }>;
}

export async function cleanupMergedBranches(
  db: Kysely<Database>,
  project: ProjectRow,
): Promise<CleanupBranchesResult> {
  const tasks = await db
    .selectFrom("tasks")
    .selectAll()
    .where("projectId", "=", project.id)
    .orderBy("id", "asc")
    .execute();
  const worktrees = listWorktrees(project.rootPath);
  const checkedOut = new Set(
    worktrees
      .map((entry) => entry.branch)
      .filter((branch): branch is string => branch !== null && branch.length > 0),
  );
  const baseRef = branchExists(project.rootPath, project.baseBranch) ? project.baseBranch : null;
  const deleted: string[] = [];
  const skipped: CleanupBranchesResult["skipped"] = [];
  for (const row of tasks) {
    const branch = row.branch;
    if (!branch?.startsWith("eka/")) continue;
    const taskId = row.id;
    if (row.status !== "done") {
      skipped.push({ taskId, branch, reason: "task_not_done" });
      continue;
    }
    if (!branchExists(project.rootPath, branch)) continue;
    if (checkedOut.has(branch)) {
      skipped.push({ taskId, branch, reason: "branch_checked_out" });
      continue;
    }
    if (baseRef !== null) {
      const merged = runGit(["merge-base", "--is-ancestor", branch, baseRef], {
        cwd: project.rootPath,
        allowFailure: true,
      });
      if (!merged.ok) {
        skipped.push({ taskId, branch, reason: "branch_not_merged" });
        continue;
      }
    }
    const removed = runGit(["branch", "-d", branch], { cwd: project.rootPath, allowFailure: true });
    if (!removed.ok) {
      skipped.push({ taskId, branch, reason: removed.stderr.trim() || "delete_failed" });
      continue;
    }
    deleted.push(branch);
    await recordAuditEvent(db, {
      projectId: project.id,
      taskId,
      type: "git.branch_cleaned",
      payload: { branch, taskId },
    });
  }
  return { deleted, skipped };
}

export interface RevertTaskInput {
  db: Kysely<Database>;
  project: ProjectRow;
  taskId: string;
  confirm: boolean;
}

export interface RevertTaskResult {
  task: TaskDto;
  revertedCommit: string;
  revertCommit: string;
  branch: string;
}

export async function revertTask(input: RevertTaskInput): Promise<RevertTaskResult> {
  if (input.confirm !== true) {
    throw new EkaError(
      "CONFIRMATION_REQUIRED",
      "Reverting a task rewrites the target branch history.",
      {
        remediation: "Re-run with --confirm to revert the approved task commit.",
      },
    );
  }
  const { db, project } = input;
  const task = await requireTask(db, project, input.taskId);
  if (task.status !== "done") {
    throw new EkaError(
      "CONFLICT_TASK_NOT_REVERTIBLE",
      `Task ${task.id} is not done and cannot be reverted.`,
      {
        remediation: "Only completed tasks with an approved merge commit can be reverted.",
      },
    );
  }
  const approval = await findLatestApprovalForTask(db, task.id);
  const scope = approval ? parseJsonRecord(approval.scope) : {};
  const mergeSha =
    approval?.mergeSha ?? (typeof scope.mergeSha === "string" ? scope.mergeSha : null);
  if (!approval || !mergeSha) {
    throw new EkaError(
      "VALIDATION_ERROR",
      `Task ${task.id} has no approved merge commit to revert.`,
      {
        remediation: "Revert manually using the task branch and patch.",
      },
    );
  }
  if (!isGitRepository(project.rootPath)) {
    throw new EkaError(
      "VALIDATION_ERROR",
      `Project root is not a git repository: ${project.rootPath}`,
    );
  }
  const baseBranch =
    typeof scope.targetBranch === "string" && scope.targetBranch.length > 0
      ? scope.targetBranch
      : project.baseBranch;
  const status = getGitStatus(project.rootPath);
  if (status.branch !== baseBranch && branchExists(project.rootPath, baseBranch)) {
    throw new EkaError(
      "CONFLICT_WRONG_BRANCH",
      `Revert must run on ${baseBranch}, current branch is ${status.branch}.`,
      {
        remediation: `Switch to ${baseBranch} and rerun the revert.`,
      },
    );
  }
  if (status.dirty) {
    throw new EkaError(
      "CONFLICT_WORKTREE_DIRTY",
      "Cannot revert a task while the repository has uncommitted changes.",
      {
        remediation: "Commit or stash changes before reverting.",
      },
    );
  }
  const resolvedMerge = resolveCommit(project.rootPath, mergeSha);
  const parents = runGitChecked(["rev-list", "--parents", "-n", "1", resolvedMerge], {
    cwd: project.rootPath,
  })
    .stdout.trim()
    .split(/\s+/);
  const isMergeCommit = parents.length > 2;
  const args = isMergeCommit
    ? ["revert", "--no-edit", "--mainline", "1", resolvedMerge]
    : ["revert", "--no-edit", resolvedMerge];
  const revertRun = runGit(args, { cwd: project.rootPath, allowFailure: true });
  if (!revertRun.ok) {
    runGit(["revert", "--abort"], { cwd: project.rootPath, allowFailure: true });
    throw new EkaError(
      "VALIDATION_ERROR",
      `Could not revert ${resolvedMerge}: ${revertRun.stderr.trim()}`,
    );
  }
  const revertCommit = resolveCommit(project.rootPath, "HEAD");
  const updated = await updateTask(db, task.id, { status: "backlog", stale: true });
  await recordAuditEvent(db, {
    projectId: project.id,
    taskId: task.id,
    type: "task.reverted",
    payload: {
      revertedCommit: resolvedMerge,
      revertCommit,
      branch: baseBranch,
      approvalId: approval.id,
    },
  });
  return {
    task: updated ?? { ...task, status: "backlog", stale: true },
    revertedCommit: resolvedMerge,
    revertCommit,
    branch: baseBranch,
  };
}

export interface TaskCommitSummary {
  sha: string;
  subject: string;
}

export interface TaskHistoryResult {
  task: TaskDto;
  runs: RunDto[];
  approvals: Awaited<ReturnType<typeof listApprovalsForTask>>;
  audit: AuditEventDto[];
  commits: TaskCommitSummary[];
}

export async function getTaskHistory(
  db: Kysely<Database>,
  project: ProjectRow,
  taskId: string,
): Promise<TaskHistoryResult> {
  const task = await requireTask(db, project, taskId);
  const runs = await listRunsByTask(db, taskId);
  const approvals = await listApprovalsForTask(db, taskId);
  const audit = (await listAuditEvents(db, project.id, taskId)) as AuditEventDto[];
  const commits: TaskCommitSummary[] = [];
  const branch = task.branch;
  if (branch && branchExists(project.rootPath, branch)) {
    const base = task.baseSha ?? project.baseBranch;
    const log = runGit(["log", "--format=%H%x00%s", `${base}..${branch}`], {
      cwd: project.rootPath,
      allowFailure: true,
    });
    if (log.ok) {
      for (const line of log.stdout.split("\n")) {
        if (line.trim().length === 0) continue;
        const [sha, subject = ""] = line.split("\0");
        if (sha) commits.push({ sha, subject });
      }
    }
  }
  return { task, runs, approvals, audit, commits };
}

export interface TaskBranchComparison {
  taskId: string;
  branch: string;
  base: string;
  ahead: number;
  behind: number;
  commits: TaskCommitSummary[];
  changedFiles: string[];
  additions: number;
  deletions: number;
}

export async function compareTaskBranches(
  db: Kysely<Database>,
  project: ProjectRow,
  taskId: string,
  baseOverride?: string,
): Promise<TaskBranchComparison> {
  const task = await requireTask(db, project, taskId);
  if (!task.branch || !branchExists(project.rootPath, task.branch)) {
    throw new EkaError("VALIDATION_ERROR", `Task ${task.id} has no local branch to compare.`, {
      remediation: "Start the task or check the branch still exists.",
    });
  }
  const base = baseOverride?.trim() || task.baseSha || project.baseBranch;
  resolveCommit(project.rootPath, base);
  const counts = runGitChecked(
    ["rev-list", "--left-right", "--count", `${base}...${task.branch}`],
    {
      cwd: project.rootPath,
    },
  )
    .stdout.trim()
    .split(/\s+/)
    .map((value: string) => Number.parseInt(value, 10));
  const behind = counts[0] ?? 0;
  const ahead = counts[1] ?? 0;
  const commits: TaskCommitSummary[] = [];
  const log = runGit(["log", "--format=%H%x00%s", `${base}..${task.branch}`], {
    cwd: project.rootPath,
    allowFailure: true,
  });
  if (log.ok) {
    for (const line of log.stdout.split("\n")) {
      if (line.trim().length === 0) continue;
      const [sha, subject = ""] = line.split("\0");
      if (sha) commits.push({ sha, subject });
    }
  }
  const changedFiles = runGitChecked(["diff", "--name-only", `${base}...${task.branch}`], {
    cwd: project.rootPath,
  })
    .stdout.split("\n")
    .map((line: string) => line.trim())
    .filter((line: string) => line.length > 0);
  let additions = 0;
  let deletions = 0;
  const numstat = runGitChecked(["diff", "--numstat", `${base}...${task.branch}`], {
    cwd: project.rootPath,
  });
  for (const line of numstat.stdout.split("\n")) {
    const [added, deleted] = line.split("\t");
    if (added && added !== "-") additions += Number.parseInt(added, 10) || 0;
    if (deleted && deleted !== "-") deletions += Number.parseInt(deleted, 10) || 0;
  }
  return {
    taskId: task.id,
    branch: task.branch,
    base,
    ahead,
    behind,
    commits,
    changedFiles,
    additions,
    deletions,
  };
}

export function listProjectLocalBranches(project: ProjectRow): string[] {
  return listLocalBranches(project.rootPath);
}
