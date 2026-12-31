import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  type ApprovalDecision,
  type ApproveTaskRequest,
  type ApproveTaskResponse,
  EKATOOLS_DIR,
  EkaError,
  type MergeStrategy,
  type RejectTaskRequest,
  type RejectTaskResponse,
  type RequestChangesRequest,
  type RequestChangesResponse,
  type TaskDto,
} from "@ekatools/shared";
import type { Kysely } from "kysely";
import { findLatestApprovalForTask, insertApproval } from "../db/repositories/approvals";
import { recordAuditEvent } from "../db/repositories/audit";
import type { ProjectRow } from "../db/repositories/projects";
import { getSetting, setSetting } from "../db/repositories/settings";
import { getTaskById, updateTask } from "../db/repositories/tasks";
import type { Database } from "../db/schema";
import { readProjectConfig } from "../projects/config";
import { promoteReadyTasks } from "./board";
import { type ApprovedPatchResult, buildApprovedPatch, computeTaskDiff } from "./diff";
import { getGitStatus, isGitRepository, resolveCommit, runGit, runGitChecked } from "./git";
import { cleanupTaskWorktree } from "./manager";
import {
  createTaskPullRequest,
  getTaskPullRequest,
  type PullRequestDependencies,
} from "./pull-request";
import { assertSafeTaskId } from "./slug";

export interface ApproveTaskInput {
  db: Kysely<Database>;
  project: ProjectRow;
  taskId: string;
  request?: ApproveTaskRequest;
  pullRequestDeps?: PullRequestDependencies;
}

export interface RejectTaskInput {
  db: Kysely<Database>;
  project: ProjectRow;
  taskId: string;
  request?: RejectTaskRequest;
}

export interface RequestChangesInput {
  db: Kysely<Database>;
  project: ProjectRow;
  taskId: string;
  request: RequestChangesRequest;
}

export interface ReviewNotesEntry {
  iteration: number;
  notes: string[];
  createdAt: string;
}

interface ApprovalScope {
  strategy: MergeStrategy;
  decisions: ApprovalDecision[] | null;
  approvedFiles: string[];
  rejected: string[];
  approvedHunks: Record<string, string[] | "all">;
  baseSha: string;
  targetBranch: string;
  targetSha: string | null;
  mergeSha: string | null;
  branchDeleted: boolean;
  worktreeRemoved: boolean;
  patchPath?: string;
}

const MERGE_STRATEGIES: readonly MergeStrategy[] = ["squash", "merge", "rebase", "patch-only"];

function notFound(project: ProjectRow, taskId: string): EkaError {
  return new EkaError("NOT_FOUND", `Task ${taskId} not found in project ${project.id}`, {
    details: { taskId, projectId: project.id },
    remediation: "List tasks with `eka task list` and use an existing task id.",
  });
}

async function loadTask(
  db: Kysely<Database>,
  project: ProjectRow,
  taskId: string,
): Promise<TaskDto> {
  const task = await getTaskById(db, taskId);
  if (!task || task.projectId !== project.id) throw notFound(project, taskId);
  return task;
}

function conflictNotReviewable(task: TaskDto, action: string, remediation: string): EkaError {
  return new EkaError(
    "CONFLICT_TASK_NOT_REVIEWABLE",
    `Task ${task.id} cannot ${action} while its status is ${task.status}`,
    {
      details: { taskId: task.id, status: task.status },
      remediation,
    },
  );
}

function parseScope(raw: string): Partial<ApprovalScope> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Partial<ApprovalScope>;
    }
    return null;
  } catch {
    return null;
  }
}

function hasPartialHunkSelection(
  diff: { files: DiffFileLike[] },
  built: ApprovedPatchResult,
): boolean {
  for (const file of diff.files) {
    const selected = built.approvedHunks[file.path];
    if (Array.isArray(selected) && selected.length > 0 && selected.length < file.hunks.length) {
      return true;
    }
  }
  return false;
}

interface DiffFileLike {
  path: string;
  oldPath: string | null;
  hunks: unknown[];
}

interface ApprovalContext {
  db: Kysely<Database>;
  project: ProjectRow;
  task: TaskDto;
  request: ApproveTaskRequest;
  strategy: MergeStrategy;
  diff: Awaited<ReturnType<typeof computeTaskDiff>>;
  built: ApprovedPatchResult;
  isPartial: boolean;
}

async function recordConflict(
  ctx: ApprovalContext,
  payload: Record<string, unknown>,
): Promise<void> {
  const files = Array.isArray(payload.conflictingFiles)
    ? (payload.conflictingFiles as string[])
    : [];
  const reason = typeof payload.reason === "string" ? payload.reason : "unknown";
  const conflictSummary =
    files.length > 0
      ? `${reason}: ${files.join(", ")}`
      : `${reason}: target branch ${ctx.project.baseBranch} was left unchanged`;
  await recordAuditEvent(ctx.db, {
    projectId: ctx.project.id,
    taskId: ctx.task.id,
    type: "approval.conflict",
    payload: {
      taskId: ctx.task.id,
      strategy: ctx.strategy,
      baseSha: ctx.diff.baseSha,
      targetBranch: ctx.project.baseBranch,
      conflictSummary,
      recoveryGuidance:
        "The target branch was left unchanged. Resolve conflicts or update the task branch, then retry approval; inspect `git status` and run `git merge --abort` or `git rebase --abort` only if a manual merge left state behind.",
      ...payload,
    },
  });
}

function extractConflictFiles(output: string, fallback: string[]): string[] {
  const files = new Set<string>();
  for (const rawLine of output.split("\n")) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const applied = /^Applied patch to '(.+)' with conflicts\.?$/.exec(line);
    if (applied?.[1]) files.add(applied[1]);
    const failed = /^error: patch failed: (.+?):\d+$/.exec(line);
    if (failed?.[1]) files.add(failed[1]);
    const prefixed =
      /^error: (.+?): (?:does not match index|patch does not apply|already exists(?: in working directory)?|No such file or directory|does not exist in index)$/.exec(
        line,
      );
    if (prefixed?.[1]) files.add(prefixed[1]);
  }
  if (files.size === 0) {
    for (const file of fallback) files.add(file);
  }
  return [...files];
}

function gitUnmergedFiles(cwd: string): string[] {
  const result = runGit(["diff", "--name-only", "--diff-filter=U"], { cwd });
  if (!result.ok) return [];
  return result.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function isTrackedOrPresent(root: string, relPath: string): boolean {
  if (existsSync(join(root, relPath))) return true;
  return runGit(["ls-files", "--error-unmatch", "--", relPath], { cwd: root }).ok;
}

function collectApprovedPaths(
  diff: Awaited<ReturnType<typeof computeTaskDiff>>,
  approvedFiles: string[],
): string[] {
  const approved = new Set(approvedFiles);
  const paths: string[] = [];
  const seen = new Set<string>();
  for (const file of diff.files) {
    if (!approved.has(file.path)) continue;
    const candidates = file.oldPath ? [file.path, file.oldPath] : [file.path];
    for (const candidate of candidates) {
      if (!seen.has(candidate)) {
        seen.add(candidate);
        paths.push(candidate);
      }
    }
  }
  return paths;
}

function resolveCommitMessage(message: string | undefined, task: TaskDto): string {
  const trimmed = message?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : `feat: ${task.id} ${task.title}`;
}

async function resolveTargetCheckout(
  ctx: ApprovalContext,
): Promise<{ root: string; targetShaBefore: string }> {
  const root = resolve(ctx.project.rootPath);
  if (!isGitRepository(root)) {
    throw new EkaError("VALIDATION_ERROR", `Project root is not a git repository: ${root}`, {
      details: { rootPath: root, taskId: ctx.task.id },
      remediation: "Initialize the repository with `git init` and retry approval.",
    });
  }
  const status = getGitStatus(root);
  if (status.branch !== ctx.project.baseBranch) {
    const targetSha = status.headSha ?? ctx.diff.targetSha;
    const details = {
      reason: "target_branch_not_checked_out",
      expected: ctx.project.baseBranch,
      actual: status.branch,
      taskId: ctx.task.id,
      targetBranch: ctx.project.baseBranch,
      targetSha,
      baseSha: ctx.diff.baseSha,
      rejected: ctx.built.rejectedFiles,
    };
    await recordConflict(ctx, details);
    throw new EkaError(
      "CONFLICT_APPROVAL_CONFLICT",
      `Target branch ${ctx.project.baseBranch} is not checked out (current: ${status.branch ?? "detached HEAD"})`,
      {
        details,
        remediation: `Run \`git switch ${ctx.project.baseBranch}\` in ${root} and retry approval.`,
      },
    );
  }
  return { root, targetShaBefore: resolveCommit(root, ctx.project.baseBranch) };
}

function assertTargetClean(ctx: ApprovalContext, root: string, targetShaBefore: string): void {
  const status = getGitStatus(root);
  if (!status.dirty) return;
  throw new EkaError(
    "VALIDATION_ERROR",
    `Target checkout ${ctx.project.baseBranch} has uncommitted changes`,
    {
      details: {
        taskId: ctx.task.id,
        reason: "target_not_clean",
        targetBranch: ctx.project.baseBranch,
        targetSha: targetShaBefore,
        dirtyFiles: status.dirtyFiles,
        strategy: ctx.strategy,
      },
      remediation:
        "Commit, stash, or discard changes in the target checkout before using merge/rebase, or use the squash strategy.",
    },
  );
}

function assertCommittedWorktree(ctx: ApprovalContext, worktree: string): void {
  const status = getGitStatus(worktree);
  if (status.dirty) {
    throw new EkaError("VALIDATION_ERROR", `Task ${ctx.task.id} worktree has uncommitted changes`, {
      details: {
        taskId: ctx.task.id,
        reason: "worktree_dirty",
        dirtyFiles: status.dirtyFiles,
        strategy: ctx.strategy,
      },
      remediation:
        "Commit or discard changes in the task worktree before using merge/rebase, or use the squash strategy.",
    });
  }
  const countResult = runGit(["rev-list", "--count", `${ctx.diff.baseSha}..HEAD`], {
    cwd: worktree,
  });
  const count = Number.parseInt(countResult.stdout.trim(), 10);
  if (!countResult.ok || !Number.isFinite(count) || count < 1) {
    throw new EkaError(
      "VALIDATION_ERROR",
      `Task ${ctx.task.id} branch has no commits beyond base ${ctx.diff.baseSha}`,
      {
        details: {
          taskId: ctx.task.id,
          reason: "no_commits",
          baseSha: ctx.diff.baseSha,
          strategy: ctx.strategy,
        },
        remediation:
          "Commit changes in the task worktree before using merge/rebase, or use the squash strategy to apply working tree changes directly.",
      },
    );
  }
}

async function applySquash(
  ctx: ApprovalContext,
  root: string,
  targetShaBefore: string,
  worktree: string,
): Promise<string> {
  const tmpDir = join(root, EKATOOLS_DIR, "tmp");
  mkdirSync(tmpDir, { recursive: true });
  const patchFile = join(
    tmpDir,
    `approval-${ctx.task.id}-${Date.now()}-${Math.random().toString(16).slice(2)}.patch`,
  );
  writeFileSync(patchFile, ctx.built.patch);
  try {
    const check = runGit(["apply", "--check", "--3way", patchFile], { cwd: root });
    const checkOutput = `${check.stdout}\n${check.stderr}`;
    if (!check.ok || /with conflicts/i.test(checkOutput)) {
      const stderr = check.stderr.trim() || check.stdout.trim();
      const conflictingFiles = extractConflictFiles(checkOutput, ctx.built.approvedFiles);
      const details = {
        reason: "patch_check_failed",
        conflictingFiles,
        stderr,
        rejected: ctx.built.rejectedFiles,
        taskId: ctx.task.id,
        targetBranch: ctx.project.baseBranch,
        targetSha: targetShaBefore,
        baseSha: ctx.diff.baseSha,
      };
      await recordConflict(ctx, details);
      throw new EkaError(
        "CONFLICT_APPROVAL_CONFLICT",
        `Approved patch for task ${ctx.task.id} conflicts with ${ctx.project.baseBranch}`,
        {
          details,
          remediation: `Resolve the conflicting files on ${ctx.project.baseBranch} (for example by reverting or updating the conflicting target change) and retry approval. The target branch was not modified.`,
        },
      );
    }

    const apply = runGit(["apply", "--3way", patchFile], { cwd: root });
    if (!apply.ok) {
      const combined = `${apply.stdout}\n${apply.stderr}`;
      const conflictingFiles = [
        ...new Set([...extractConflictFiles(combined, []), ...gitUnmergedFiles(root)]),
      ];
      const stderr = apply.stderr.trim() || apply.stdout.trim();
      const details = {
        reason: "patch_apply_failed",
        conflictingFiles:
          conflictingFiles.length > 0 ? conflictingFiles : [...ctx.built.approvedFiles],
        stderr,
        rejected: ctx.built.rejectedFiles,
        taskId: ctx.task.id,
        targetBranch: ctx.project.baseBranch,
        targetSha: targetShaBefore,
        baseSha: ctx.diff.baseSha,
      };
      await recordConflict(ctx, details);
      throw new EkaError(
        "CONFLICT_APPROVAL_CONFLICT",
        `Approved patch for task ${ctx.task.id} failed to apply cleanly to ${ctx.project.baseBranch}`,
        {
          details,
          remediation: `Clean up the conflicting changes and retry approval. The target branch commit was not changed.`,
        },
      );
    }

    const paths = collectApprovedPaths(ctx.diff, ctx.built.approvedFiles);
    const stageable = paths.filter((path) => isTrackedOrPresent(root, path));
    runGitChecked(["add", "-A", "--", ...stageable], { cwd: root });
    const message = resolveCommitMessage(ctx.request.message, ctx.task);
    const commit = runGit(["commit", "--only", "-m", message, "--", ...paths], {
      cwd: root,
    });
    if (!commit.ok) {
      throw new EkaError(
        "INTERNAL_ERROR",
        `Failed to commit approved changes for task ${ctx.task.id}`,
        {
          details: {
            taskId: ctx.task.id,
            paths,
            stderr: commit.stderr.trim() || commit.stdout.trim(),
          },
          remediation:
            "Inspect `git status` in the project root, resolve the issue, and retry approval.",
        },
      );
    }
    return runGitChecked(["rev-parse", "HEAD"], { cwd: root }).stdout.trim();
  } finally {
    rmSync(patchFile, { force: true });
    // worktree is only used by callers for merge/rebase; keep parameter referenced.
    void worktree;
  }
}

async function executeMerge(
  ctx: ApprovalContext,
  root: string,
  branch: string,
  targetShaBefore: string,
  message: string,
): Promise<string> {
  const merge = runGit(["merge", "--no-ff", branch, "-m", message], { cwd: root });
  if (merge.ok) {
    return runGitChecked(["rev-parse", "HEAD"], { cwd: root }).stdout.trim();
  }
  const conflicted = gitUnmergedFiles(root);
  const mergeInProgress = runGit(["rev-parse", "--verify", "--quiet", "MERGE_HEAD"], {
    cwd: root,
  }).ok;
  if (mergeInProgress) {
    runGit(["merge", "--abort"], { cwd: root, allowFailure: true });
  }
  const stderr = merge.stderr.trim() || merge.stdout.trim();
  const details = {
    reason: "merge_conflict",
    conflictingFiles: conflicted,
    stderr,
    rejected: ctx.built.rejectedFiles,
    taskId: ctx.task.id,
    targetBranch: ctx.project.baseBranch,
    targetSha: targetShaBefore,
    baseSha: ctx.diff.baseSha,
  };
  await recordConflict(ctx, details);
  throw new EkaError(
    "CONFLICT_APPROVAL_CONFLICT",
    `Merging task ${ctx.task.id} into ${ctx.project.baseBranch} conflicted`,
    {
      details,
      remediation:
        "Resolve the conflicting files in the task worktree or update the task branch, then retry approval. The target branch was left unchanged.",
    },
  );
}

async function executeRebase(
  ctx: ApprovalContext,
  root: string,
  worktree: string,
  branch: string,
  targetShaBefore: string,
): Promise<string> {
  const rebase = runGit(["rebase", targetShaBefore], { cwd: worktree });
  if (!rebase.ok) {
    const conflicted = gitUnmergedFiles(worktree);
    runGit(["rebase", "--abort"], { cwd: worktree, allowFailure: true });
    const stderr = rebase.stderr.trim() || rebase.stdout.trim();
    const details = {
      reason: "rebase_conflict",
      conflictingFiles: conflicted,
      stderr,
      rejected: ctx.built.rejectedFiles,
      taskId: ctx.task.id,
      targetBranch: ctx.project.baseBranch,
      targetSha: targetShaBefore,
      baseSha: ctx.diff.baseSha,
    };
    await recordConflict(ctx, details);
    throw new EkaError(
      "CONFLICT_APPROVAL_CONFLICT",
      `Rebasing task ${ctx.task.id} onto ${ctx.project.baseBranch} conflicted`,
      {
        details,
        remediation:
          "Resolve the conflicting files in the task worktree or update the task branch, then retry approval. The target branch was left unchanged.",
      },
    );
  }
  const fastForward = runGit(["merge", "--ff-only", branch], { cwd: root });
  if (!fastForward.ok) {
    const stderr = fastForward.stderr.trim() || fastForward.stdout.trim();
    const details = {
      reason: "fast_forward_failed",
      conflictingFiles: [] as string[],
      stderr,
      rejected: ctx.built.rejectedFiles,
      taskId: ctx.task.id,
      targetBranch: ctx.project.baseBranch,
      targetSha: targetShaBefore,
      baseSha: ctx.diff.baseSha,
    };
    await recordConflict(ctx, details);
    throw new EkaError(
      "CONFLICT_APPROVAL_CONFLICT",
      `Fast-forwarding ${ctx.project.baseBranch} to task ${ctx.task.id} failed`,
      {
        details,
        remediation:
          "Make sure the target checkout is clean and retry approval. The target branch commit was not changed.",
      },
    );
  }
  return runGitChecked(["rev-parse", "HEAD"], { cwd: root }).stdout.trim();
}

async function finalizeApproval(
  ctx: ApprovalContext,
  targetShaBefore: string,
  mergeSha: string,
): Promise<ApproveTaskResponse> {
  const { db, project, task, request, strategy, built, diff, isPartial } = ctx;
  const updated = await updateTask(db, task.id, { status: "done" });
  if (!updated) {
    throw new EkaError("INTERNAL_ERROR", `Failed to update task ${task.id}`, {
      details: { taskId: task.id },
      remediation: "Inspect the task row and retry.",
    });
  }
  await recordAuditEvent(db, {
    projectId: project.id,
    taskId: task.id,
    type: "task.status_changed",
    payload: { taskId: task.id, from: task.status, to: "done" },
  });

  let branchDeleted = false;
  let worktreeRemoved = false;
  if (request.deleteWorktree !== false) {
    const cleanup = await cleanupTaskWorktree({
      db,
      project,
      task: updated,
      deleteBranch: request.deleteBranch !== false,
      force: true,
    });
    branchDeleted = cleanup.deletedBranch;
    worktreeRemoved = cleanup.removedWorktree;
  }

  const decision = isPartial || built.rejectedFiles.length > 0 ? "partial" : "approved";
  const scope: ApprovalScope = {
    strategy,
    decisions: request.decisions ?? null,
    approvedFiles: built.approvedFiles,
    rejected: built.rejectedFiles,
    approvedHunks: built.approvedHunks,
    baseSha: diff.baseSha,
    targetBranch: project.baseBranch,
    targetSha: targetShaBefore,
    mergeSha,
    branchDeleted,
    worktreeRemoved,
  };
  const approval = await insertApproval(db, {
    taskId: task.id,
    runId: null,
    scope: JSON.stringify(scope),
    decision,
    notes: null,
    mergeSha,
  });
  await recordAuditEvent(db, {
    projectId: project.id,
    taskId: task.id,
    type: "approval.recorded",
    payload: {
      taskId: task.id,
      strategy,
      decision,
      mergeSha,
      approvedFiles: built.approvedFiles,
      rejected: built.rejectedFiles,
      branchDeleted,
      worktreeRemoved,
      baseSha: diff.baseSha,
      targetBranch: project.baseBranch,
      targetSha: targetShaBefore,
      approvalId: approval.id,
    },
  });
  await promoteReadyTasks(db, project.id);
  return {
    taskId: task.id,
    status: "done",
    mergeSha,
    rejected: built.rejectedFiles,
    strategy,
    branchDeleted,
    worktreeRemoved,
  };
}

function wantsPullRequestFor(request: ApproveTaskRequest, autoPullRequest: boolean): boolean {
  if (request.createPullRequest === false) return false;
  if (request.createPullRequest === true) return true;
  if (request.pullRequest !== undefined) return true;
  return autoPullRequest;
}

function projectAutoPullRequest(rootPath: string): boolean {
  try {
    return readProjectConfig(rootPath).github.autoPullRequest;
  } catch {
    return false;
  }
}

export async function approveTaskChanges(input: ApproveTaskInput): Promise<ApproveTaskResponse> {
  const { db, project, taskId, pullRequestDeps } = input;
  const request = input.request ?? {};
  const task = await loadTask(db, project, taskId);
  const autoPullRequest = projectAutoPullRequest(project.rootPath);

  if (task.status === "done") {
    const latest = await findLatestApprovalForTask(db, task.id);
    const scope = latest ? parseScope(latest.scope) : null;
    if (latest && latest.mergeSha !== null && scope) {
      const replay: ApproveTaskResponse = {
        taskId: task.id,
        status: "done",
        mergeSha: latest.mergeSha,
        rejected: scope.rejected ?? [],
        strategy: scope.strategy ?? "squash",
        branchDeleted: scope.branchDeleted ?? false,
        worktreeRemoved: scope.worktreeRemoved ?? false,
        alreadyApproved: true,
      };
      if (scope.patchPath) replay.patchPath = scope.patchPath;
      const storedPullRequest = await getTaskPullRequest(db, project.id, task.id);
      if (storedPullRequest) {
        replay.pullRequest = storedPullRequest;
      } else if (wantsPullRequestFor(request, autoPullRequest)) {
        replay.pullRequest = await createTaskPullRequest({
          db,
          project,
          taskId: task.id,
          request: {
            confirm: true,
            ...(request.pullRequest ?? {}),
          },
          ...(pullRequestDeps !== undefined ? { deps: pullRequestDeps } : {}),
        });
      }
      return replay;
    }
    throw conflictNotReviewable(
      task,
      "approve",
      "Only tasks awaiting review can be approved; completed tasks without a recorded approval cannot be re-approved.",
    );
  }
  if (task.status === "cancelled") {
    throw conflictNotReviewable(
      task,
      "approve",
      "Cancelled tasks cannot be approved; start a new task instead.",
    );
  }

  const strategy = request.mergeStrategy ?? "squash";
  if (!MERGE_STRATEGIES.includes(strategy)) {
    throw new EkaError("VALIDATION_ERROR", `Unknown merge strategy "${String(strategy)}"`, {
      details: { taskId: task.id, mergeStrategy: strategy },
      remediation: `Use one of: ${MERGE_STRATEGIES.join(", ")}.`,
    });
  }

  const diff = await computeTaskDiff({ db, project, task });
  if (diff.files.length === 0) {
    throw new EkaError("VALIDATION_ERROR", `Task ${task.id} has no changes to review`, {
      details: { taskId: task.id },
      remediation:
        "Edit or commit files in the task worktree before approving, or reject the task.",
    });
  }
  const built = buildApprovedPatch(diff, request.decisions);
  if (built.approvedFiles.length === 0) {
    await recordAuditEvent(db, {
      projectId: project.id,
      taskId: task.id,
      type: "approval.rejected_all",
      payload: {
        taskId: task.id,
        strategy,
        decisions: request.decisions ?? null,
        rejected: built.rejectedFiles,
        baseSha: diff.baseSha,
      },
    });
    return {
      taskId: task.id,
      status: task.status,
      mergeSha: null,
      rejected: built.rejectedFiles,
      strategy,
      branchDeleted: false,
      worktreeRemoved: false,
    };
  }

  const partialHunks = hasPartialHunkSelection(diff, built);
  const isPartial = partialHunks || built.rejectedFiles.length > 0;
  if (isPartial && (strategy === "merge" || strategy === "rebase")) {
    throw new EkaError(
      "VALIDATION_ERROR",
      `Partial approval is not supported with the ${strategy} strategy`,
      {
        details: {
          taskId: task.id,
          strategy,
          rejected: built.rejectedFiles,
        },
        remediation:
          "Use the squash or patch-only strategy for partial approval, or approve all files and hunks for merge/rebase.",
      },
    );
  }

  const worktreePath = task.worktreePath;
  if (!worktreePath || !task.branch) {
    throw new EkaError("VALIDATION_ERROR", `Task ${task.id} has no worktree or branch`, {
      details: { taskId: task.id },
      remediation: "Start the task with `eka task start <id>` before approving.",
    });
  }
  const worktree = resolve(project.rootPath, worktreePath);
  const wantsPullRequest = wantsPullRequestFor(request, autoPullRequest);
  if (wantsPullRequest && strategy === "patch-only") {
    throw new EkaError(
      "VALIDATION_ERROR",
      "Creating a pull request is not supported with the patch-only strategy",
      {
        details: { taskId: task.id, strategy },
        remediation:
          "Use squash, merge, or rebase with full approval to open a pull request, or apply the patch manually.",
      },
    );
  }
  if (wantsPullRequest && isPartial) {
    throw new EkaError(
      "VALIDATION_ERROR",
      "Creating a pull request requires approving all files and hunks",
      {
        details: {
          taskId: task.id,
          strategy,
          rejected: built.rejectedFiles,
        },
        remediation:
          "Approve every file and hunk to open a pull request, or create the PR from a manually committed branch.",
      },
    );
  }

  if (strategy === "patch-only") {
    assertSafeTaskId(task.id);
    const root = resolve(project.rootPath);
    const patchDir = join(root, EKATOOLS_DIR, "patches");
    mkdirSync(patchDir, { recursive: true });
    const patchPath = join(patchDir, `${task.id}.patch`);
    writeFileSync(patchPath, built.patch);
    const decision = isPartial ? "partial" : "approved";
    const scope: ApprovalScope = {
      strategy,
      decisions: request.decisions ?? null,
      approvedFiles: built.approvedFiles,
      rejected: built.rejectedFiles,
      approvedHunks: built.approvedHunks,
      baseSha: diff.baseSha,
      targetBranch: project.baseBranch,
      targetSha: diff.targetSha,
      mergeSha: null,
      branchDeleted: false,
      worktreeRemoved: false,
      patchPath,
    };
    const approval = await insertApproval(db, {
      taskId: task.id,
      runId: null,
      scope: JSON.stringify(scope),
      decision,
      notes: null,
      mergeSha: null,
    });
    await recordAuditEvent(db, {
      projectId: project.id,
      taskId: task.id,
      type: "approval.patch_written",
      payload: {
        taskId: task.id,
        strategy,
        patchPath,
        approvedFiles: built.approvedFiles,
        rejected: built.rejectedFiles,
        decision,
      },
    });
    await recordAuditEvent(db, {
      projectId: project.id,
      taskId: task.id,
      type: "approval.recorded",
      payload: {
        taskId: task.id,
        strategy,
        decision,
        mergeSha: null,
        patchPath,
        approvedFiles: built.approvedFiles,
        rejected: built.rejectedFiles,
        baseSha: diff.baseSha,
        targetBranch: project.baseBranch,
        approvalId: approval.id,
      },
    });
    return {
      taskId: task.id,
      status: task.status,
      mergeSha: null,
      rejected: built.rejectedFiles,
      strategy,
      branchDeleted: false,
      worktreeRemoved: false,
      patchPath,
    };
  }

  const ctx: ApprovalContext = {
    db,
    project,
    task,
    request,
    strategy,
    diff,
    built,
    isPartial,
  };
  const { root, targetShaBefore } = await resolveTargetCheckout(ctx);
  const message = resolveCommitMessage(request.message, task);

  if (strategy === "merge" || strategy === "rebase") {
    assertCommittedWorktree(ctx, worktree);
    assertTargetClean(ctx, root, targetShaBefore);
  }

  const pullRequest = wantsPullRequest
    ? await createTaskPullRequest({
        db,
        project,
        taskId: task.id,
        request: {
          confirm: true,
          ...(request.pullRequest ?? {}),
        },
        ...(pullRequestDeps !== undefined ? { deps: pullRequestDeps } : {}),
      })
    : undefined;

  let response: ApproveTaskResponse;
  if (strategy === "squash") {
    response = await finalizeApproval(
      ctx,
      targetShaBefore,
      await applySquash(ctx, root, targetShaBefore, worktree),
    );
  } else if (strategy === "merge") {
    const mergeSha = await executeMerge(ctx, root, task.branch, targetShaBefore, message);
    response = await finalizeApproval(ctx, targetShaBefore, mergeSha);
  } else {
    const rebaseSha = await executeRebase(ctx, root, worktree, task.branch, targetShaBefore);
    response = await finalizeApproval(ctx, targetShaBefore, rebaseSha);
  }
  return pullRequest ? { ...response, pullRequest } : response;
}

function reviewNotesKey(projectId: string, taskId: string): string {
  return `review_notes:${projectId}:${taskId}`;
}

function parseReviewHistory(raw: string | undefined): ReviewNotesEntry[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const entries: ReviewNotesEntry[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const record = item as Record<string, unknown>;
      if (
        typeof record.iteration === "number" &&
        Array.isArray(record.notes) &&
        record.notes.every((note) => typeof note === "string") &&
        typeof record.createdAt === "string"
      ) {
        entries.push({
          iteration: record.iteration,
          notes: record.notes as string[],
          createdAt: record.createdAt,
        });
      }
    }
    return entries;
  } catch {
    return [];
  }
}

export async function getReviewNotes(
  db: Kysely<Database>,
  projectId: string,
  taskId: string,
): Promise<string[]> {
  const history = parseReviewHistory(await getSetting(db, reviewNotesKey(projectId, taskId)));
  return history.flatMap((entry) => entry.notes);
}

export async function requestTaskChanges(
  input: RequestChangesInput,
): Promise<RequestChangesResponse> {
  const { db, project, taskId, request } = input;
  const task = await loadTask(db, project, taskId);
  if (task.status === "done" || task.status === "cancelled") {
    throw conflictNotReviewable(
      task,
      "request changes",
      "Only active tasks awaiting review can receive change requests.",
    );
  }
  const rawNotes: unknown = request?.notes;
  if (!Array.isArray(rawNotes) || rawNotes.length === 0) {
    throw new EkaError("VALIDATION_ERROR", "At least one review note is required", {
      details: { field: "notes", taskId: task.id },
      remediation: "Provide one or more non-empty notes describing the requested changes.",
    });
  }
  const notes: string[] = [];
  for (const rawNote of rawNotes) {
    const trimmed = typeof rawNote === "string" ? rawNote.trim() : "";
    if (trimmed.length === 0) {
      throw new EkaError("VALIDATION_ERROR", "Review notes must be non-empty", {
        details: { field: "notes", taskId: task.id },
        remediation: "Provide one or more non-empty notes describing the requested changes.",
      });
    }
    notes.push(trimmed);
  }

  const key = reviewNotesKey(project.id, task.id);
  const history = parseReviewHistory(await getSetting(db, key));
  const entry: ReviewNotesEntry = {
    iteration: history.length + 1,
    notes,
    createdAt: new Date().toISOString(),
  };
  history.push(entry);
  await setSetting(db, key, JSON.stringify(history));

  const updated = await updateTask(db, task.id, { status: "changes" });
  if (!updated) {
    throw new EkaError("INTERNAL_ERROR", `Failed to update task ${task.id}`, {
      details: { taskId: task.id },
      remediation: "Inspect the task row and retry.",
    });
  }
  await recordAuditEvent(db, {
    projectId: project.id,
    taskId: task.id,
    type: "task.changes_requested",
    payload: { taskId: task.id, iteration: entry.iteration, notes },
  });
  if (task.status !== "changes") {
    await recordAuditEvent(db, {
      projectId: project.id,
      taskId: task.id,
      type: "task.status_changed",
      payload: { taskId: task.id, from: task.status, to: "changes" },
    });
  }
  return {
    taskId: task.id,
    status: "changes",
    notes,
    iteration: entry.iteration,
  };
}

export async function rejectTaskChanges(input: RejectTaskInput): Promise<RejectTaskResponse> {
  const { db, project, taskId } = input;
  const request = input.request ?? {};
  const task = await loadTask(db, project, taskId);
  if (task.status === "done") {
    throw conflictNotReviewable(task, "reject", "Completed tasks cannot be rejected.");
  }
  if (task.status === "cancelled" && !task.worktreePath && !task.branch) {
    return {
      taskId: task.id,
      status: "cancelled",
      branchDeleted: false,
      worktreeRemoved: false,
    };
  }
  if (
    !task.worktreePath &&
    !task.branch &&
    task.status !== "review" &&
    task.status !== "changes" &&
    task.status !== "running"
  ) {
    throw new EkaError("VALIDATION_ERROR", `Task ${task.id} has no worktree or branch to reject`, {
      details: { taskId: task.id, status: task.status },
      remediation:
        "Start the task first with `eka task start <id>`, or update its status directly.",
    });
  }

  const cleanup = await cleanupTaskWorktree({
    db,
    project,
    task,
    deleteBranch: request.deleteBranch !== false,
    force: true,
  });
  const oldStatus = task.status;
  if (oldStatus !== "cancelled") {
    const updated = await updateTask(db, task.id, { status: "cancelled" });
    if (!updated) {
      throw new EkaError("INTERNAL_ERROR", `Failed to update task ${task.id}`, {
        details: { taskId: task.id },
        remediation: "Inspect the task row and retry.",
      });
    }
  }
  await recordAuditEvent(db, {
    projectId: project.id,
    taskId: task.id,
    type: "approval.rejected",
    payload: {
      taskId: task.id,
      note: request.note ?? null,
      branchDeleted: cleanup.deletedBranch,
      worktreeRemoved: cleanup.removedWorktree,
      deleteBranch: request.deleteBranch !== false,
    },
  });
  if (oldStatus !== "cancelled") {
    await recordAuditEvent(db, {
      projectId: project.id,
      taskId: task.id,
      type: "task.status_changed",
      payload: { taskId: task.id, from: oldStatus, to: "cancelled" },
    });
  }
  return {
    taskId: task.id,
    status: "cancelled",
    branchDeleted: cleanup.deletedBranch,
    worktreeRemoved: cleanup.removedWorktree,
  };
}
