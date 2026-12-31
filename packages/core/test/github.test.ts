import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { GithubConfig, TaskDto } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../src/db/client";
import { runMigrations } from "../src/db/migrations";
import { listAuditEvents } from "../src/db/repositories/audit";
import { insertProject, type ProjectRow } from "../src/db/repositories/projects";
import { listTasks } from "../src/db/repositories/tasks";
import {
  buildGitHubSyncDefinitions,
  buildPullRequestDescription,
  type GitHubGhRunner,
  importGitHubIssue,
  parseGitHubRepository,
  parseIssueReference,
} from "../src/github";
import { makeTempDir, removeDir } from "./helpers";

const dirs: string[] = [];
const handles: DbHandle[] = [];

function tempDir(prefix = "ekatools-gh-"): string {
  const dir = makeTempDir(prefix);
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of dirs.splice(0)) removeDir(dir);
});

function fakeBinDir(): string {
  const binDir = tempDir("gh-bin-");
  const gh = join(binDir, "gh");
  writeFileSync(gh, "#!/bin/sh\nexit 1\n");
  chmodSync(gh, 0o755);
  return binDir;
}

const baseConfig: GithubConfig = {
  repository: "acme/demo",
  autoPullRequest: false,
  syncChecks: true,
  syncReviewComments: true,
  issueImport: true,
};

async function seedProject(): Promise<{ handle: DbHandle; project: ProjectRow; root: string }> {
  const root = tempDir("gh-repo-");
  mkdirSync(join(root, "src"), { recursive: true });
  const handle = createDb(join(tempDir("gh-db-"), "state.db"));
  handles.push(handle);
  runMigrations(handle.raw);
  const project = await insertProject(handle.db, {
    id: "prj_gh",
    name: "Demo",
    rootPath: root,
    baseBranch: "main",
    outputLanguage: "en",
    agentDefault: "builtin",
    modelDefault: null,
    budgetTokens: 1000,
    autoApprove: false,
  });
  return { handle, project, root };
}

const task: Pick<TaskDto, "id" | "title" | "description" | "acceptance" | "requirementIds"> &
  TaskDto = {
  id: "T-01",
  projectId: "prj_gh",
  title: "Add issue import",
  description: "Import GitHub issues into the backlog.",
  acceptance: ["Issues become tasks", "Audit is recorded"],
  status: "backlog",
  priority: 2,
  estimateRuns: 1,
  requirementIds: ["R-01"],
  filesHint: [],
  dependsOn: [],
  branch: null,
  worktreePath: null,
  baseSha: null,
  stale: false,
  risk: null,
  complexity: null,
  createdAt: "2026-12-31T00:00:00.000Z",
  updatedAt: "2026-12-31T00:00:00.000Z",
};

describe("github helpers", () => {
  it("parses repositories and issue references", () => {
    expect(parseGitHubRepository(" acme/demo ")).toEqual({
      owner: "acme",
      repo: "demo",
      fullName: "acme/demo",
    });
    expect(parseGitHubRepository("not a repo")).toBeNull();
    expect(parseIssueReference("acme/demo#12")).toEqual({ repository: "acme/demo", number: 12 });
    expect(parseIssueReference("https://github.com/acme/demo/issues/7")).toEqual({
      repository: "acme/demo",
      number: 7,
    });
    expect(parseIssueReference("#9", "acme/demo")).toEqual({ repository: "acme/demo", number: 9 });
    expect(parseIssueReference("42", "acme/demo")).toEqual({ repository: "acme/demo", number: 42 });
    expect(() => parseIssueReference("#9")).toThrowError(/repository/i);
    expect(() => parseIssueReference("not-an-issue")).toThrowError(/Invalid GitHub issue/i);
  });

  it("builds PR descriptions and sync definitions", () => {
    const body = buildPullRequestDescription(task, {
      verification: { status: "passed", checks: "test, lint" },
      relatedIssues: ["#12"],
    });
    expect(body).toContain("Task T-01: Add issue import");
    expect(body).toContain("Requirements: R-01");
    expect(body).toContain(
      "Acceptance criteria:\n- [ ] Issues become tasks\n- [ ] Audit is recorded",
    );
    expect(body).toContain("Verification: passed (test, lint)");
    expect(body).toContain("Closes #12");
    expect(body).toContain("Created with ekatools.");

    const definitions = buildGitHubSyncDefinitions(
      { ...baseConfig, autoPullRequest: true, syncChecks: false },
      task,
      { draft: true, title: "Custom title" },
    );
    expect(definitions).toMatchObject({
      repository: "acme/demo",
      autoPullRequest: true,
      issueImport: true,
      checks: { enabled: false, provider: "none", context: "ekatools/verification" },
      reviews: { enabled: true, provider: "github-review-comments" },
      pullRequest: { title: "Custom title", draft: true },
    });
    expect(definitions.pullRequest?.body).toContain("Add issue import");
    expect(buildGitHubSyncDefinitions(baseConfig).pullRequest).toBeNull();
  });

  it("imports a GitHub issue into a task and records an audit event", async () => {
    const { handle, project } = await seedProject();
    const calls: string[][] = [];
    const runGh: GitHubGhRunner = ({ args }) => {
      calls.push(args);
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          number: 12,
          title: "Support labels",
          body: "Tasks should keep issue labels.",
          url: "https://github.com/acme/demo/issues/12",
          labels: [{ name: "enhancement" }, "triage"],
        }),
        stderr: "",
      };
    };
    const imported = await importGitHubIssue({
      db: handle.db,
      project,
      config: baseConfig,
      reference: "#12",
      deps: { pathEnv: fakeBinDir(), runGh },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual([
      "issue",
      "view",
      "12",
      "--repo",
      "acme/demo",
      "--json",
      "number,title,body,url,labels",
    ]);
    expect(imported.issue).toEqual({
      repository: "acme/demo",
      number: 12,
      title: "Support labels",
      body: "Tasks should keep issue labels.",
      url: "https://github.com/acme/demo/issues/12",
      labels: ["enhancement", "triage"],
    });
    expect(imported.task).toMatchObject({
      projectId: "prj_gh",
      title: "#12 Support labels",
      status: "backlog",
      priority: 2,
      estimateRuns: 1,
      risk: null,
      complexity: null,
    });
    expect(imported.task.description).toContain("Source: https://github.com/acme/demo/issues/12");
    expect(imported.task.description).toContain("Labels: enhancement, triage");
    expect(imported.task.acceptance).toEqual(["Resolves GitHub issue #12: Support labels"]);
    const tasks = await listTasks(handle.db, "prj_gh");
    expect(tasks.map((entry) => entry.id)).toEqual([imported.task.id]);
    const events = await listAuditEvents(handle.db, "prj_gh", imported.task.id);
    expect(events.find((event) => event.type === "github.issue_imported")?.payload).toMatchObject({
      repository: "acme/demo",
      number: 12,
      taskId: imported.task.id,
    });
  });

  it("rejects disabled issue import, missing gh, and CLI failures", async () => {
    const { handle, project } = await seedProject();
    const runGh: GitHubGhRunner = () => ({ exitCode: 1, stdout: "", stderr: "boom" });
    await expect(
      importGitHubIssue({
        db: handle.db,
        project,
        config: { ...baseConfig, issueImport: false },
        reference: "#1",
        deps: { pathEnv: fakeBinDir(), runGh },
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    await expect(
      importGitHubIssue({
        db: handle.db,
        project,
        config: baseConfig,
        reference: "#1",
        deps: { pathEnv: tempDir("empty-bin-"), runGh },
      }),
    ).rejects.toMatchObject({ code: "GITHUB_GH_MISSING" });

    await expect(
      importGitHubIssue({
        db: handle.db,
        project,
        config: baseConfig,
        reference: "#1",
        deps: { pathEnv: fakeBinDir(), runGh },
      }),
    ).rejects.toMatchObject({ code: "GITHUB_CLI_FAILED" });
  });
});
