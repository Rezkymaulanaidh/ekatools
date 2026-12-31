import {
  type CreatePullRequestRequest,
  EkaError,
  type GithubConfig,
  type TaskDto,
} from "@ekatools/shared";
import type { Kysely } from "kysely";
import { recordAuditEvent } from "../db/repositories/audit";
import type { ProjectRow } from "../db/repositories/projects";
import { createTask } from "../db/repositories/tasks";
import type { Database } from "../db/schema";
import { findOnPath } from "../deploy/providers";
import { runGit } from "../workspace/git";

export interface GitHubRepoRef {
  owner: string;
  repo: string;
  fullName: string;
}

export interface GitHubGhRunInput {
  binary: string;
  args: string[];
  cwd: string;
  env?: Record<string, string | undefined>;
}

export interface GitHubGhRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export type GitHubGhRunner = (input: GitHubGhRunInput) => GitHubGhRunResult;

export interface GitHubDependencies {
  pathEnv?: string;
  env?: Record<string, string | undefined>;
  runGh?: GitHubGhRunner;
  cwd?: string;
}

export interface GitHubIssue {
  repository: string;
  number: number;
  title: string;
  body: string;
  url: string;
  labels: string[];
}

export interface ImportedGitHubIssue {
  issue: GitHubIssue;
  task: TaskDto;
}

function parseGitHubRemoteUrl(remoteUrl: string): GitHubRepoRef | null {
  const trimmed = remoteUrl.trim();
  if (trimmed.length === 0) return null;
  const match =
    /^(?:https?:\/\/|ssh:\/\/)?(?:[^@/]+@)?(?:www\.)?github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(
      trimmed,
    );
  if (match?.[1] && match[2]) {
    return { owner: match[1], repo: match[2], fullName: `${match[1]}/${match[2]}` };
  }
  const scp = /^(?:[^@/]+@)?github\.com:([^/]+)\/([^/]+?)(?:\.git)?$/.exec(trimmed);
  if (scp?.[1] && scp[2]) {
    return { owner: scp[1], repo: scp[2], fullName: `${scp[1]}/${scp[2]}` };
  }
  return null;
}

export function parseGitHubRepository(value: string): GitHubRepoRef | null {
  const trimmed = value.trim();
  const match = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(trimmed);
  if (!match?.[1] || !match[2]) return null;
  return { owner: match[1], repo: match[2], fullName: `${match[1]}/${match[2]}` };
}

export interface IssueReference {
  repository: string | null;
  number: number;
}

export function parseIssueReference(
  input: string,
  defaultRepository?: string | null,
): IssueReference {
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    throw new EkaError("VALIDATION_ERROR", "Issue reference is required.");
  }
  const url =
    /^https?:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/issues\/(\d+)(?:[/?#].*)?$/i.exec(
      trimmed,
    );
  if (url?.[1] && url[2]) {
    return { repository: url[1], number: Number.parseInt(url[2], 10) };
  }
  const full = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(\d+)$/.exec(trimmed);
  if (full?.[1] && full[2]) {
    return { repository: full[1], number: Number.parseInt(full[2], 10) };
  }
  const local = /^#?(\d+)$/.exec(trimmed);
  if (local?.[1]) {
    const repository = defaultRepository?.trim() || null;
    if (!repository) {
      throw new EkaError(
        "VALIDATION_ERROR",
        "Issue reference must include a repository (owner/repo#123 or URL) when github.repository is not configured.",
      );
    }
    return { repository, number: Number.parseInt(local[1], 10) };
  }
  throw new EkaError("VALIDATION_ERROR", `Invalid GitHub issue reference: ${input}`, {
    remediation: "Use owner/repo#123, an issue URL, or --repo owner/repo with an issue number.",
  });
}

function defaultGhRunner(input: GitHubGhRunInput): GitHubGhRunResult {
  try {
    const result = Bun.spawnSync([input.binary, ...input.args], {
      cwd: input.cwd,
      env:
        input.env !== undefined
          ? ({ ...process.env, ...input.env } as Record<string, string>)
          : process.env,
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
    });
    return {
      exitCode: result.exitCode ?? 1,
      stdout: new TextDecoder().decode(result.stdout),
      stderr: new TextDecoder().decode(result.stderr),
    };
  } catch (error) {
    return {
      exitCode: 1,
      stdout: "",
      stderr: error instanceof Error ? error.message : "failed to run gh",
    };
  }
}

function resolveRepository(
  projectRoot: string,
  config: GithubConfig,
  explicit?: string | null,
): GitHubRepoRef {
  const candidate = explicit ?? config.repository;
  if (candidate && candidate.trim().length > 0) {
    const parsed = parseGitHubRepository(candidate);
    if (!parsed) {
      throw new EkaError("VALIDATION_ERROR", `Invalid GitHub repository: ${candidate}`, {
        remediation: "Use owner/repo in github.repository.",
      });
    }
    return parsed;
  }
  const remote = runGit(["remote", "get-url", "origin"], { cwd: projectRoot, allowFailure: true });
  const parsed = remote.ok ? parseGitHubRemoteUrl(remote.stdout) : null;
  if (parsed) return parsed;
  throw new EkaError(
    "VALIDATION_ERROR",
    "No GitHub repository configured and no GitHub origin remote found.",
    {
      remediation: "Pass --repo owner/repo or set github.repository in .ekatools/project.json.",
    },
  );
}

export async function fetchGitHubIssue(
  projectRoot: string,
  reference: string,
  config: GithubConfig,
  options: { repository?: string | null } = {},
  deps: GitHubDependencies = {},
): Promise<GitHubIssue> {
  let parsedRef: IssueReference;
  try {
    parsedRef = parseIssueReference(reference, null);
  } catch (error) {
    if (!(error instanceof EkaError) || error.code !== "VALIDATION_ERROR") throw error;
    const repo = resolveRepository(
      projectRoot,
      options.repository ? { ...config, repository: options.repository } : config,
    );
    parsedRef = parseIssueReference(reference, repo.fullName);
  }
  const issueRepo = parsedRef.repository ?? "";
  if (issueRepo.length === 0) {
    throw new EkaError("VALIDATION_ERROR", "Issue reference did not include a repository.");
  }
  const gh = findOnPath("gh", deps.pathEnv ?? deps.env?.PATH ?? process.env.PATH ?? "");
  if (!gh) {
    throw new EkaError("GITHUB_GH_MISSING", "GitHub CLI (`gh`) is not installed or not on PATH.", {
      remediation: "Install gh from https://cli.github.com and run `gh auth login`.",
    });
  }
  const runner = deps.runGh ?? defaultGhRunner;
  const result = runner({
    binary: gh,
    args: [
      "issue",
      "view",
      parsedRef.number > 0 ? String(parsedRef.number) : reference,
      "--repo",
      issueRepo,
      "--json",
      "number,title,body,url,labels",
    ],
    cwd: deps.cwd ?? projectRoot,
    ...(deps.env !== undefined ? { env: deps.env } : {}),
  });
  if (result.exitCode !== 0) {
    throw new EkaError(
      "GITHUB_CLI_FAILED",
      `Could not fetch GitHub issue ${parsedRef.number}: ${result.stderr.trim() || "gh exited with an error"}`,
      { details: { repository: issueRepo, number: parsedRef.number } },
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    throw new EkaError("GITHUB_CLI_FAILED", "GitHub CLI returned invalid issue JSON.");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new EkaError("GITHUB_CLI_FAILED", "GitHub CLI returned an unexpected issue payload.");
  }
  const record = parsed as Record<string, unknown>;
  const labels = Array.isArray(record.labels)
    ? record.labels
        .map((label) =>
          label !== null &&
          typeof label === "object" &&
          typeof (label as { name?: unknown }).name === "string"
            ? (label as { name: string }).name
            : typeof label === "string"
              ? label
              : null,
        )
        .filter((label): label is string => label !== null)
    : [];
  const number = typeof record.number === "number" ? record.number : Math.max(parsedRef.number, 0);
  const title = typeof record.title === "string" ? record.title.trim() : "";
  if (number <= 0 || title.length === 0) {
    throw new EkaError("GITHUB_CLI_FAILED", "GitHub issue is missing a number or title.");
  }
  return {
    repository: issueRepo,
    number,
    title,
    body: typeof record.body === "string" ? record.body : "",
    url:
      typeof record.url === "string"
        ? record.url
        : `https://github.com/${issueRepo}/issues/${number}`,
    labels,
  };
}

export interface ImportGitHubIssueInput {
  db: Kysely<Database>;
  project: ProjectRow;
  config: GithubConfig;
  reference: string;
  repository?: string | null;
  deps?: GitHubDependencies;
}

export async function importGitHubIssue(
  input: ImportGitHubIssueInput,
): Promise<ImportedGitHubIssue> {
  if (!input.config.issueImport) {
    throw new EkaError("VALIDATION_ERROR", "GitHub issue import is disabled in project config.", {
      remediation: "Set github.issueImport to true in .ekatools/project.json.",
    });
  }
  const issue = await fetchGitHubIssue(
    input.project.rootPath,
    input.reference,
    input.config,
    input.repository !== undefined ? { repository: input.repository } : {},
    input.deps ?? {},
  );
  const descriptionLines = [issue.body.trim(), "", `Source: ${issue.url}`].filter(
    (line, index, lines) => line.length > 0 || index < lines.length - 1,
  );
  if (issue.labels.length > 0) descriptionLines.push(`Labels: ${issue.labels.join(", ")}`);
  const task = await createTask(input.db, input.project.id, {
    title: `#${issue.number} ${issue.title}`.trim(),
    description: descriptionLines.join("\n").trim(),
    acceptance: [`Resolves GitHub issue #${issue.number}: ${issue.title}`],
    priority: 2,
    estimateRuns: 1,
    requirementIds: [],
    filesHint: [],
    dependsOn: [],
    risk: null,
    complexity: null,
  });
  await recordAuditEvent(input.db, {
    projectId: input.project.id,
    taskId: task.id,
    type: "github.issue_imported",
    payload: {
      repository: issue.repository,
      number: issue.number,
      url: issue.url,
      taskId: task.id,
    },
  });
  return { issue, task };
}

export interface PullRequestDescriptionOptions {
  verification?: { status: string; checks?: string } | null;
  relatedIssues?: string[];
}

export function buildPullRequestDescription(
  task: TaskDto,
  options: PullRequestDescriptionOptions = {},
): string {
  const lines = [`Task ${task.id}: ${task.title}`, ""];
  if (task.description.trim().length > 0) lines.push(task.description.trim(), "");
  if (task.requirementIds.length > 0) {
    lines.push(`Requirements: ${task.requirementIds.join(", ")}`, "");
  }
  if (task.acceptance.length > 0) {
    lines.push("Acceptance criteria:");
    for (const item of task.acceptance) lines.push(`- [ ] ${item}`);
    lines.push("");
  }
  if (options.verification) {
    const checks = options.verification.checks ? ` (${options.verification.checks})` : "";
    lines.push(`Verification: ${options.verification.status}${checks}`, "");
  }
  if (options.relatedIssues && options.relatedIssues.length > 0) {
    lines.push(`Closes ${options.relatedIssues.join(", ")}`, "");
  }
  lines.push("Created with ekatools.");
  return lines.join("\n");
}

export interface GitHubSyncDefinitions {
  repository: string | null;
  autoPullRequest: boolean;
  issueImport: boolean;
  checks: {
    enabled: boolean;
    provider: "github-checks" | "none";
    context: string;
  };
  reviews: {
    enabled: boolean;
    provider: "github-review-comments" | "none";
    source: string;
  };
  pullRequest: {
    title: string;
    body: string;
    draft: boolean;
  } | null;
}

export function buildGitHubSyncDefinitions(
  config: GithubConfig,
  task?: Pick<TaskDto, "id" | "title" | "description" | "acceptance" | "requirementIds">,
  overrides: Partial<CreatePullRequestRequest> = {},
): GitHubSyncDefinitions {
  const pullRequest = task
    ? {
        title: overrides.title?.trim() || `${task.id}: ${task.title}`.trim(),
        body: overrides.body ?? buildPullRequestDescription(task as TaskDto),
        draft: overrides.draft === true,
      }
    : null;
  return {
    repository: config.repository,
    autoPullRequest: config.autoPullRequest,
    issueImport: config.issueImport,
    checks: {
      enabled: config.syncChecks,
      provider: config.syncChecks ? "github-checks" : "none",
      context: "ekatools/verification",
    },
    reviews: {
      enabled: config.syncReviewComments,
      provider: config.syncReviewComments ? "github-review-comments" : "none",
      source: "ekatools/review-comments",
    },
    pullRequest,
  };
}
