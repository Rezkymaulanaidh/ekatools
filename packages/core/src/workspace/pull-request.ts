import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  type CreatePullRequestRequest,
  EkaError,
  type PullRequestDto,
  type TaskDto,
} from "@ekatools/shared";
import type { Kysely } from "kysely";
import { recordAuditEvent } from "../db/repositories/audit";
import type { ProjectRow } from "../db/repositories/projects";
import { getSetting, setSetting } from "../db/repositories/settings";
import { getTaskById } from "../db/repositories/tasks";
import type { Database } from "../db/schema";
import { findOnPath } from "../deploy/providers";
import { branchExists, getGitStatus, runGit } from "./git";

export interface CreateTaskPullRequestInput {
  db: Kysely<Database>;
  project: ProjectRow;
  taskId: string;
  request: CreatePullRequestRequest;
  deps?: PullRequestDependencies;
}

export interface PullRequestDependencies {
  pathEnv?: string;
  env?: Record<string, string | undefined>;
  runGh?: GhRunner;
  clock?: () => number;
}

export interface GhRunInput {
  binary: string;
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
}

export interface GhRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export type GhRunner = (input: GhRunInput) => GhRunResult;

const defaultGhRunner: GhRunner = ({ binary, args, cwd, env }) => {
  try {
    const proc = Bun.spawnSync([binary, ...args], {
      cwd,
      env: { ...process.env, ...env },
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
    });
    const exitCode = proc.exitCode ?? (proc.success ? 0 : -1);
    return {
      exitCode,
      stdout: proc.stdout.toString(),
      stderr: proc.stderr.toString(),
    };
  } catch (error) {
    return {
      exitCode: -1,
      stdout: "",
      stderr: error instanceof Error ? error.message : String(error),
    };
  }
};

function pullRequestSettingKey(projectId: string, taskId: string): string {
  return `pull_request:${projectId}:${taskId}`;
}

function redactSensitiveText(value: string): string {
  return value
    .replace(/https?:\/\/[^@\s/]+@/g, "https://")
    .replace(/\bgh[pousr]_[A-Za-z0-9]+\b/g, "[redacted]")
    .replace(/\bgithub_pat_[A-Za-z0-9_]+\b/g, "[redacted]")
    .trim();
}

function safeOutput(result: GhRunResult, fallback: string): string {
  const output = redactSensitiveText(result.stderr.trim() || result.stdout.trim());
  return output.length > 0 ? output.slice(0, 300) : fallback;
}

function isAuthFailure(output: string): boolean {
  return /gh auth login|not logged into|authentication required|requires authentication|bad credentials|http 401/i.test(
    output,
  );
}

export interface GitHubRemote {
  owner: string;
  repo: string;
  fullName: string;
}

/** Parse a GitHub remote URL (HTTPS, SSH, or git://) without echoing credentials. */
export function parseGitHubRemote(remoteUrl: string): GitHubRemote | null {
  const raw = remoteUrl.trim();
  if (raw.length === 0) return null;
  let pathPart: string | null = null;
  if (/^https?:\/\//i.test(raw) || /^ssh:\/\//i.test(raw) || /^git:\/\//i.test(raw)) {
    try {
      const url = new URL(raw);
      const host = url.hostname.toLowerCase();
      if (host !== "github.com" && host !== "www.github.com") return null;
      pathPart = url.pathname;
    } catch {
      return null;
    }
  } else {
    const scp = /^(?:[^@\s]+@)?github\.com:(.+)$/i.exec(raw);
    if (!scp?.[1]) return null;
    pathPart = scp[1];
  }
  const segments = pathPart
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .split("/")
    .filter((segment) => segment.length > 0);
  if (segments.length !== 2) return null;
  const owner = segments[0] ?? "";
  const repo = (segments[1] ?? "").replace(/\.git$/i, "");
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) return null;
  if (owner === "." || owner === ".." || repo === "." || repo === "..") return null;
  return { owner, repo, fullName: `${owner}/${repo}` };
}

function isValidPullRequestDto(value: unknown): value is PullRequestDto {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.taskId === "string" &&
    record.provider === "github" &&
    typeof record.owner === "string" &&
    typeof record.repo === "string" &&
    typeof record.number === "number" &&
    Number.isInteger(record.number) &&
    record.number > 0 &&
    typeof record.url === "string" &&
    record.url.startsWith("https://") &&
    typeof record.title === "string" &&
    typeof record.baseBranch === "string" &&
    typeof record.headBranch === "string" &&
    typeof record.draft === "boolean" &&
    typeof record.alreadyExisted === "boolean" &&
    typeof record.createdAt === "string"
  );
}

export async function getTaskPullRequest(
  db: Kysely<Database>,
  projectId: string,
  taskId: string,
): Promise<PullRequestDto | null> {
  const raw = await getSetting(db, pullRequestSettingKey(projectId, taskId));
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isValidPullRequestDto(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parseExistingPullRequest(
  stdout: string,
  taskId: string,
  owner: string,
  repo: string,
  fallbackBase: string,
  fallbackHead: string,
): PullRequestDto | null {
  const trimmed = stdout.trim();
  if (trimmed.length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return null;
  const item = parsed[0];
  if (typeof item !== "object" || item === null || Array.isArray(item)) return null;
  const record = item as Record<string, unknown>;
  const number = typeof record.number === "number" ? record.number : Number(record.number);
  const url = record.url;
  if (
    !Number.isInteger(number) ||
    number <= 0 ||
    typeof url !== "string" ||
    !/^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+$/.test(url)
  ) {
    return null;
  }
  return {
    taskId,
    provider: "github",
    owner,
    repo,
    number,
    url,
    title: typeof record.title === "string" ? record.title : `PR #${number}`,
    baseBranch:
      typeof record.baseRefName === "string" && record.baseRefName.length > 0
        ? record.baseRefName
        : fallbackBase,
    headBranch:
      typeof record.headRefName === "string" && record.headRefName.length > 0
        ? record.headRefName
        : fallbackHead,
    draft: record.isDraft === true,
    alreadyExisted: true,
    createdAt:
      typeof record.createdAt === "string" && record.createdAt.length > 0
        ? record.createdAt
        : new Date(0).toISOString(),
  };
}

function prFailure(
  code: string,
  message: string,
  details: Record<string, unknown>,
  remediation: string,
  httpStatus: number,
): EkaError {
  return new EkaError(code, message, { details, remediation, httpStatus });
}

function authRemediation(): string {
  return "Install the GitHub CLI (`gh`), then run `gh auth login` (or set GH_TOKEN) and retry.";
}

interface PullRequestContext {
  task: TaskDto;
  root: string;
  remote: GitHubRemote;
  branch: string;
  base: string;
  title: string;
  body: string;
  draft: boolean;
}

function defaultTitle(task: TaskDto): string {
  return `${task.id}: ${task.title}`.trim();
}

function defaultBody(task: TaskDto): string {
  const lines = [`Task ${task.id}: ${task.title}`, ""];
  if (task.description.trim().length > 0) {
    lines.push(task.description.trim(), "");
  }
  if (task.acceptance.length > 0) {
    lines.push("Acceptance criteria:");
    for (const item of task.acceptance) lines.push(`- ${item}`);
  }
  lines.push("", "Created with ekatools.");
  return lines.join("\n");
}

function normalizeTitle(request: CreatePullRequestRequest, task: TaskDto): string {
  const title = request.title?.trim();
  const value = title && title.length > 0 ? title : defaultTitle(task);
  return value.slice(0, 256);
}

function normalizeBody(request: CreatePullRequestRequest, task: TaskDto): string {
  if (request.body === undefined) return defaultBody(task);
  return request.body.slice(0, 20000);
}

function validateTaskAndRefs(
  task: TaskDto | undefined,
  project: ProjectRow,
  taskId: string,
): TaskDto {
  if (!task || task.projectId !== project.id) {
    throw new EkaError("NOT_FOUND", `Task ${taskId} not found in project ${project.id}`, {
      details: { taskId, projectId: project.id },
      remediation: "List tasks with `eka task list` and use an existing task id.",
    });
  }
  if (task.status === "running") {
    throw prFailure(
      "CONFLICT_TASK_RUNNING",
      `Task ${task.id} is still running`,
      { taskId: task.id, status: task.status },
      "Wait for the run to finish before creating a pull request.",
      409,
    );
  }
  if (task.status === "cancelled") {
    throw prFailure(
      "CONFLICT_TASK_NOT_REVIEWABLE",
      `Task ${task.id} is cancelled and cannot open a pull request`,
      { taskId: task.id, status: task.status },
      "Start a new task for this change.",
      409,
    );
  }
  if (!task.branch) {
    throw prFailure(
      "PR_BRANCH_MISSING",
      `Task ${task.id} has no task branch`,
      { taskId: task.id },
      "Start the task with `eka task start <id>` and commit changes before creating a pull request.",
      422,
    );
  }
  return task;
}

function validateTaskBranch(ctx: PullRequestContext, project: ProjectRow, task: TaskDto): void {
  if (!branchExists(ctx.root, ctx.branch)) {
    throw prFailure(
      "PR_BRANCH_MISSING",
      `Task branch ${ctx.branch} no longer exists locally`,
      { taskId: task.id, branch: ctx.branch },
      "Keep the task branch after approval (`deleteBranch: false` or `eka review --keep-branch`) or create the pull request during approval.",
      422,
    );
  }
  if (task.worktreePath) {
    const worktree = resolve(ctx.root, task.worktreePath);
    if (existsSync(worktree)) {
      const status = getGitStatus(worktree);
      if (status.dirty) {
        throw prFailure(
          "PR_WORKTREE_DIRTY",
          `Task ${task.id} worktree has uncommitted changes`,
          { taskId: task.id, worktreePath: task.worktreePath, dirtyFiles: status.dirtyFiles },
          "Commit or discard changes in the task worktree before creating a pull request.",
          409,
        );
      }
    }
  }
  const baseCheck = runGit(["rev-parse", "--verify", "--quiet", `${ctx.base}^{commit}`], {
    cwd: ctx.root,
  });
  if (!baseCheck.ok) {
    throw prFailure(
      "PR_BASE_INVALID",
      `Base branch ${ctx.base} does not exist locally`,
      { taskId: task.id, base: ctx.base },
      `Check out or create ${ctx.base}, or pass an existing base branch with the request.`,
      422,
    );
  }
  const countResult = runGit(["rev-list", "--count", `${ctx.base}..${ctx.branch}`], {
    cwd: ctx.root,
  });
  const count = Number.parseInt(countResult.stdout.trim(), 10);
  if (!countResult.ok || !Number.isFinite(count) || count < 1) {
    throw prFailure(
      "PR_NO_COMMITS",
      `Task branch ${ctx.branch} has no commits ahead of ${ctx.base}`,
      { taskId: task.id, branch: ctx.branch, base: ctx.base },
      "Commit task changes in its worktree (or open the pull request during approval before the branch is merged).",
      422,
    );
  }
  void project;
}

export async function createTaskPullRequest(
  input: CreateTaskPullRequestInput,
): Promise<PullRequestDto> {
  const { db, project, taskId, request } = input;
  const deps = input.deps ?? {};
  if (request.confirm !== true) {
    throw new EkaError(
      "CONFIRMATION_REQUIRED",
      "Creating a pull request pushes the task branch and requires explicit confirmation",
      {
        details: { taskId },
        remediation:
          "Confirm after reviewing the branch and target repository, then retry with confirm: true.",
        httpStatus: 409,
      },
    );
  }
  const task = validateTaskAndRefs(await getTaskById(db, taskId), project, taskId);
  const branch = task.branch as string;
  const root = resolve(project.rootPath);

  const remoteResult = runGit(["remote", "get-url", "origin"], { cwd: root });
  if (!remoteResult.ok) {
    throw prFailure(
      "PR_REMOTE_NOT_FOUND",
      "Git remote origin is not configured",
      { taskId: task.id },
      "Add a GitHub remote with `git remote add origin git@github.com:<owner>/<repo>.git` and retry.",
      422,
    );
  }
  const remote = parseGitHubRemote(remoteResult.stdout);
  if (remote === null) {
    throw prFailure(
      "PR_REMOTE_INVALID",
      "Git remote origin is not a supported GitHub URL",
      { taskId: task.id, remote: "origin" },
      "Point origin at a GitHub repository (HTTPS, SSH, or git:// URL) and retry.",
      422,
    );
  }

  const ctx: PullRequestContext = {
    task,
    root,
    remote,
    branch,
    base: request.base?.trim() || project.baseBranch,
    title: normalizeTitle(request, task),
    body: normalizeBody(request, task),
    draft: request.draft === true,
  };
  validateTaskBranch(ctx, project, task);

  const pathEnv = deps.pathEnv ?? deps.env?.PATH ?? process.env.PATH ?? "";
  const binary = findOnPath("gh", pathEnv);
  if (binary === null) {
    throw prFailure(
      "PR_GH_MISSING",
      "GitHub CLI (`gh`) was not found on PATH",
      { taskId: task.id },
      authRemediation(),
      422,
    );
  }
  const ghEnv = deps.env ?? {};
  const runGh: GhRunner =
    deps.runGh ??
    ((argsInput) => defaultGhRunner({ ...argsInput, env: { ...ghEnv, PATH: pathEnv } }));
  const runGhArgs = (args: string[]): GhRunResult =>
    runGh({ binary, args, cwd: root, env: { ...ghEnv, PATH: pathEnv } });
  const clock = deps.clock ?? Date.now;

  const push = runGit(["push", "-u", "origin", branch], { cwd: root });
  if (!push.ok) {
    const output = redactSensitiveText(push.stderr.trim() || push.stdout.trim()).slice(0, 300);
    throw prFailure(
      "PR_PUSH_FAILED",
      `Failed to push task branch ${branch} to ${remote.fullName}`,
      { taskId: task.id, branch, repository: remote.fullName, ...(output ? { output } : {}) },
      "Authenticate git with GitHub (`gh auth setup-git` or SSH), confirm you can push to the repository, and retry.",
      502,
    );
  }

  const listResult = runGhArgs([
    "pr",
    "list",
    `--repo=${remote.fullName}`,
    `--head=${branch}`,
    `--base=${ctx.base}`,
    "--state=open",
    "--limit=1",
    "--json=number,url,title,baseRefName,headRefName,isDraft,createdAt",
  ]);
  const listOutput = `${listResult.stdout}\n${listResult.stderr}`.trim();
  if (listResult.exitCode !== 0) {
    if (isAuthFailure(listOutput)) {
      throw prFailure(
        "PR_AUTH_REQUIRED",
        "GitHub CLI is not authenticated",
        { taskId: task.id, repository: remote.fullName },
        authRemediation(),
        422,
      );
    }
    throw prFailure(
      "PR_CREATE_FAILED",
      "Could not query existing pull requests with gh",
      {
        taskId: task.id,
        repository: remote.fullName,
        output: safeOutput(listResult, `exit code ${listResult.exitCode}`),
      },
      "Check network connectivity and run `gh auth status`, then retry.",
      502,
    );
  }
  const listStdout = listResult.stdout.trim();
  if (listStdout.length > 0) {
    try {
      const parsedList: unknown = JSON.parse(listStdout);
      if (!Array.isArray(parsedList)) {
        throw new Error("expected array");
      }
    } catch {
      throw prFailure(
        "PR_CREATE_FAILED",
        "GitHub CLI returned an unreadable pull request list",
        {
          taskId: task.id,
          repository: remote.fullName,
          output: safeOutput(listResult, "invalid JSON output"),
        },
        "Update the GitHub CLI (`gh`), run `gh auth status`, and retry.",
        502,
      );
    }
  }
  let pullRequest = parseExistingPullRequest(
    listResult.stdout,
    task.id,
    remote.owner,
    remote.repo,
    ctx.base,
    branch,
  );
  if (pullRequest === null) {
    const createArgs = [
      "pr",
      "create",
      `--repo=${remote.fullName}`,
      `--base=${ctx.base}`,
      `--head=${branch}`,
      `--title=${ctx.title}`,
      `--body=${ctx.body}`,
    ];
    if (ctx.draft) createArgs.push("--draft");
    const createResult = runGhArgs(createArgs);
    const createOutput = `${createResult.stdout}\n${createResult.stderr}`.trim();
    const urlMatch = /https:\/\/github\.com\/[^\s/]+\/[^\s/]+\/pull\/(\d+)/.exec(createOutput);
    if (createResult.exitCode !== 0 && isAuthFailure(createOutput)) {
      throw prFailure(
        "PR_AUTH_REQUIRED",
        "GitHub CLI is not authenticated",
        { taskId: task.id, repository: remote.fullName },
        authRemediation(),
        422,
      );
    }
    if (createResult.exitCode !== 0 && urlMatch) {
      pullRequest = parseExistingPullRequest(
        JSON.stringify([
          {
            number: Number(urlMatch[1]),
            url: urlMatch[0],
            title: ctx.title,
            baseRefName: ctx.base,
            headRefName: branch,
            isDraft: ctx.draft,
            createdAt: new Date(clock()).toISOString(),
          },
        ]),
        task.id,
        remote.owner,
        remote.repo,
        ctx.base,
        branch,
      );
    }
    if (createResult.exitCode !== 0 && pullRequest === null) {
      throw prFailure(
        "PR_CREATE_FAILED",
        "GitHub CLI failed to create the pull request",
        {
          taskId: task.id,
          repository: remote.fullName,
          output: safeOutput(createResult, `exit code ${createResult.exitCode}`),
        },
        "Check the repository permissions, branch protection rules, and `gh auth status`, then retry.",
        502,
      );
    }
    if (pullRequest === null) {
      if (!urlMatch?.[1]) {
        throw prFailure(
          "PR_CREATE_FAILED",
          "GitHub CLI did not return a pull request URL",
          {
            taskId: task.id,
            repository: remote.fullName,
            output: safeOutput(createResult, "missing pull request URL"),
          },
          "Check `gh auth status` and the repository settings, then retry.",
          502,
        );
      }
      pullRequest = {
        taskId: task.id,
        provider: "github",
        owner: remote.owner,
        repo: remote.repo,
        number: Number(urlMatch[1]),
        url: urlMatch[0],
        title: ctx.title,
        baseBranch: ctx.base,
        headBranch: branch,
        draft: ctx.draft,
        alreadyExisted: false,
        createdAt: new Date(clock()).toISOString(),
      };
    }
  }

  const createdAt = pullRequest.createdAt;
  const result: PullRequestDto = { ...pullRequest, createdAt };
  await setSetting(db, pullRequestSettingKey(project.id, task.id), JSON.stringify(result));
  await recordAuditEvent(db, {
    projectId: project.id,
    taskId: task.id,
    type: "pull_request.created",
    payload: {
      taskId: task.id,
      provider: "github",
      owner: remote.owner,
      repo: remote.repo,
      number: result.number,
      url: result.url,
      baseBranch: result.baseBranch,
      headBranch: result.headBranch,
      draft: result.draft,
      alreadyExisted: result.alreadyExisted,
      actor: "local-user",
    },
  });
  return result;
}
