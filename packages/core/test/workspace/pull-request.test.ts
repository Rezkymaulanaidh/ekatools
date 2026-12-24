import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { EkaError, MANAGED_GITIGNORE_BLOCK, type TaskDto } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../../src/db/client";
import { runMigrations } from "../../src/db/migrations";
import { listAuditEvents } from "../../src/db/repositories/audit";
import { insertProject, type ProjectRow } from "../../src/db/repositories/projects";
import { createTask } from "../../src/db/repositories/tasks";
import { approveTaskChanges } from "../../src/workspace/approval";
import { startTaskWorktree } from "../../src/workspace/manager";
import {
  createTaskPullRequest,
  type GhRunner,
  type GhRunResult,
  getTaskPullRequest,
  parseGitHubRemote,
} from "../../src/workspace/pull-request";
import { makeGitRepo, makeTempDir, removeDir, runGit } from "../helpers";

const dirs: string[] = [];
const handles: DbHandle[] = [];

function tempDir(prefix = "ekatools-pr-"): string {
  const dir = makeTempDir(prefix);
  dirs.push(dir);
  return dir;
}

function openDb(dir: string): DbHandle {
  const handle = createDb(join(dir, "state.db"));
  handles.push(handle);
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

function refsIn(dir: string): string {
  const proc = Bun.spawnSync(["git", "-C", dir, "show-ref"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  return proc.stdout.toString().trim();
}

function commitAll(dir: string, message: string): void {
  runGit(dir, ["add", "-A"]);
  runGit(dir, ["-c", "commit.gpgsign=false", "commit", "-m", message]);
}

function makeIgnoredRepo(dir: string): void {
  makeGitRepo(dir);
  writeFileSync(join(dir, ".gitignore"), `${MANAGED_GITIGNORE_BLOCK}\n`);
  commitAll(dir, "chore: ignore ekatools");
}

interface Fixture {
  handle: DbHandle;
  project: ProjectRow;
  root: string;
  bare: string;
  binDir: string;
  task: TaskDto;
  worktree: string;
  branch: string;
}

async function setupFixture(): Promise<Fixture> {
  const root = tempDir("pr-repo-");
  makeIgnoredRepo(root);
  const bare = tempDir("pr-bare-");
  runGit(bare, ["init", "--bare"]);
  runGit(root, ["remote", "add", "origin", "https://github.com/acme/demo.git"]);
  runGit(root, ["remote", "set-url", "--push", "origin", bare]);
  const binDir = tempDir("pr-bin-");
  writeFileSync(join(binDir, "gh"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });

  const handle = openDb(tempDir("pr-db-"));
  runMigrations(handle.raw);
  const project = await insertProject(handle.db, {
    id: "prj_1",
    name: "Demo",
    rootPath: root,
    baseBranch: "main",
    outputLanguage: "en",
    agentDefault: "builtin",
    modelDefault: null,
    budgetTokens: 200000,
    autoApprove: false,
  });
  const created = await createTask(handle.db, project.id, {
    id: "T-01",
    title: "Build feature",
    description: "Add the feature",
    acceptance: ["Works"],
    priority: 2,
    estimateRuns: 1,
    requirementIds: [],
    filesHint: [],
    dependsOn: [],
  });
  const started = await startTaskWorktree({ db: handle.db, project, task: created });
  writeRel(started.worktree.worktreePath, "feature.txt", "hello\n");
  commitAll(started.worktree.worktreePath, "feat: add feature");
  return {
    handle,
    project,
    root,
    bare,
    binDir,
    task: started.task,
    worktree: started.worktree.worktreePath,
    branch: started.worktree.branch,
  };
}

function fakeGh(handler: (args: string[]) => GhRunResult): {
  runGh: GhRunner;
  calls: string[][];
  binaries: string[];
} {
  const calls: string[][] = [];
  const binaries: string[] = [];
  const runGh: GhRunner = ({ binary, args }) => {
    binaries.push(binary);
    calls.push(args);
    return handler(args);
  };
  return { runGh, calls, binaries };
}

function listArgs(args: string[]): boolean {
  return args[0] === "pr" && args[1] === "list";
}

async function expectEkaError(promise: Promise<unknown>, code: string): Promise<EkaError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(EkaError);
    const eka = error as EkaError;
    expect(eka.code).toBe(code);
    return eka;
  }
  throw new Error(`Expected EkaError with code ${code}`);
}

describe("parseGitHubRemote", () => {
  it("parses HTTPS, SSH and git URL remotes", () => {
    expect(parseGitHubRemote("https://github.com/acme/demo.git")).toEqual({
      owner: "acme",
      repo: "demo",
      fullName: "acme/demo",
    });
    expect(parseGitHubRemote("git@github.com:acme/demo.git")).toEqual({
      owner: "acme",
      repo: "demo",
      fullName: "acme/demo",
    });
    expect(parseGitHubRemote("ssh://git@github.com/acme/demo")).toEqual({
      owner: "acme",
      repo: "demo",
      fullName: "acme/demo",
    });
    expect(parseGitHubRemote("https://token@github.com/acme/demo.git")).toEqual({
      owner: "acme",
      repo: "demo",
      fullName: "acme/demo",
    });
  });

  it("rejects non-GitHub URLs and extra path segments", () => {
    expect(parseGitHubRemote("https://gitlab.com/acme/demo.git")).toBeNull();
    expect(parseGitHubRemote("git@github.com:acme/demo/extra.git")).toBeNull();
    expect(parseGitHubRemote("not a url")).toBeNull();
  });
});

describe("createTaskPullRequest", () => {
  it("pushes the task branch and creates a GitHub pull request, recording metadata", async () => {
    const fixture = await setupFixture();
    const gh = fakeGh((args) => {
      if (listArgs(args)) return { exitCode: 0, stdout: "[]", stderr: "" };
      return {
        exitCode: 0,
        stdout: "https://github.com/acme/demo/pull/42\n",
        stderr: "",
      };
    });
    const pr = await createTaskPullRequest({
      db: fixture.handle.db,
      project: fixture.project,
      taskId: "T-01",
      request: { confirm: true, title: "Add feature PR", body: "PR body", draft: true },
      deps: {
        pathEnv: fixture.binDir,
        runGh: gh.runGh,
        clock: () => Date.parse("2026-12-24T10:00:00.000Z"),
      },
    });
    expect(pr).toEqual({
      taskId: "T-01",
      provider: "github",
      owner: "acme",
      repo: "demo",
      number: 42,
      url: "https://github.com/acme/demo/pull/42",
      title: "Add feature PR",
      baseBranch: "main",
      headBranch: fixture.branch,
      draft: true,
      alreadyExisted: false,
      createdAt: "2026-12-24T10:00:00.000Z",
    });
    expect(gh.calls).toHaveLength(2);
    expect(gh.calls[0]).toEqual([
      "pr",
      "list",
      "--repo=acme/demo",
      `--head=${fixture.branch}`,
      "--base=main",
      "--state=open",
      "--limit=1",
      "--json=number,url,title,baseRefName,headRefName,isDraft,createdAt",
    ]);
    expect(gh.calls[1]).toEqual([
      "pr",
      "create",
      "--repo=acme/demo",
      "--base=main",
      `--head=${fixture.branch}`,
      "--title=Add feature PR",
      "--body=PR body",
      "--draft",
    ]);
    expect(gh.binaries[0]).toBe(join(fixture.binDir, "gh"));
    expect(runGit(fixture.bare, ["rev-parse", "--verify", `refs/heads/${fixture.branch}`])).toMatch(
      /^[0-9a-f]{40}$/,
    );
    expect(await getTaskPullRequest(fixture.handle.db, "prj_1", "T-01")).toEqual(pr);
    const events = await listAuditEvents(fixture.handle.db, "prj_1", "T-01");
    const created = events.find((event) => event.type === "pull_request.created");
    expect(created?.payload).toMatchObject({
      taskId: "T-01",
      number: 42,
      url: pr.url,
      alreadyExisted: false,
      actor: "local-user",
    });
  });

  it("reuses an existing open pull request without creating another", async () => {
    const fixture = await setupFixture();
    const gh = fakeGh((args) => {
      if (listArgs(args)) {
        return {
          exitCode: 0,
          stdout: JSON.stringify([
            {
              number: 7,
              url: "https://github.com/acme/demo/pull/7",
              title: "Existing PR",
              baseRefName: "main",
              headRefName: fixture.branch,
              isDraft: false,
              createdAt: "2026-12-24T09:00:00.000Z",
            },
          ]),
          stderr: "",
        };
      }
      throw new Error("create should not be called when an open PR exists");
    });
    const pr = await createTaskPullRequest({
      db: fixture.handle.db,
      project: fixture.project,
      taskId: "T-01",
      request: { confirm: true },
      deps: { pathEnv: fixture.binDir, runGh: gh.runGh },
    });
    expect(gh.calls).toHaveLength(1);
    expect(pr).toMatchObject({
      number: 7,
      url: "https://github.com/acme/demo/pull/7",
      title: "Existing PR",
      alreadyExisted: true,
      draft: false,
    });
  });

  it("requires confirmation before any remote action", async () => {
    const fixture = await setupFixture();
    const gh = fakeGh(() => ({ exitCode: 0, stdout: "[]", stderr: "" }));
    await expectEkaError(
      createTaskPullRequest({
        db: fixture.handle.db,
        project: fixture.project,
        taskId: "T-01",
        request: { confirm: false },
        deps: { pathEnv: fixture.binDir, runGh: gh.runGh },
      }),
      "CONFIRMATION_REQUIRED",
    );
    expect(gh.calls).toHaveLength(0);
  });

  it("rejects dirty worktrees before pushing or calling gh", async () => {
    const fixture = await setupFixture();
    writeFileSync(join(fixture.worktree, "uncommitted.txt"), "dirty\n");
    const gh = fakeGh(() => ({ exitCode: 0, stdout: "[]", stderr: "" }));
    const error = await expectEkaError(
      createTaskPullRequest({
        db: fixture.handle.db,
        project: fixture.project,
        taskId: "T-01",
        request: { confirm: true },
        deps: { pathEnv: fixture.binDir, runGh: gh.runGh },
      }),
      "PR_WORKTREE_DIRTY",
    );
    expect(error.httpStatus).toBe(409);
    expect(error.details).toMatchObject({ dirtyFiles: ["uncommitted.txt"] });
    expect(gh.calls).toHaveLength(0);
    expect(refsIn(fixture.bare)).toBe("");
  });

  it("reports missing gh and invalid remotes with actionable errors", async () => {
    const fixture = await setupFixture();
    await expectEkaError(
      createTaskPullRequest({
        db: fixture.handle.db,
        project: fixture.project,
        taskId: "T-01",
        request: { confirm: true },
        deps: { pathEnv: tempDir("empty-bin-") },
      }),
      "PR_GH_MISSING",
    );
    runGit(fixture.root, ["remote", "set-url", "origin", "https://gitlab.com/acme/demo.git"]);
    const invalid = await expectEkaError(
      createTaskPullRequest({
        db: fixture.handle.db,
        project: fixture.project,
        taskId: "T-01",
        request: { confirm: true },
        deps: { pathEnv: fixture.binDir },
      }),
      "PR_REMOTE_INVALID",
    );
    expect(invalid.httpStatus).toBe(422);
  });

  it("propagates gh auth and creation failures without recording a PR", async () => {
    const fixture = await setupFixture();
    const authGh = fakeGh(() => ({
      exitCode: 1,
      stdout: "",
      stderr: "You are not logged into any GitHub hosts. Run gh auth login.",
    }));
    await expectEkaError(
      createTaskPullRequest({
        db: fixture.handle.db,
        project: fixture.project,
        taskId: "T-01",
        request: { confirm: true },
        deps: { pathEnv: fixture.binDir, runGh: authGh.runGh },
      }),
      "PR_AUTH_REQUIRED",
    );

    const failingGh = fakeGh((args) =>
      listArgs(args)
        ? { exitCode: 0, stdout: "[]", stderr: "" }
        : { exitCode: 1, stdout: "", stderr: "repository not found token ghp_secret123" },
    );
    const failed = await expectEkaError(
      createTaskPullRequest({
        db: fixture.handle.db,
        project: fixture.project,
        taskId: "T-01",
        request: { confirm: true },
        deps: { pathEnv: fixture.binDir, runGh: failingGh.runGh },
      }),
      "PR_CREATE_FAILED",
    );
    expect(failed.httpStatus).toBe(502);
    expect(JSON.stringify(failed.details)).not.toContain("ghp_secret123");
    expect(await getTaskPullRequest(fixture.handle.db, "prj_1", "T-01")).toBeNull();
    const events = await listAuditEvents(fixture.handle.db, "prj_1", "T-01");
    expect(events.some((event) => event.type === "pull_request.created")).toBe(false);
  });
});

describe("approval with pull request creation", () => {
  it("opens the pull request during full approval and preserves it on replay", async () => {
    const fixture = await setupFixture();
    const gh = fakeGh((args) =>
      listArgs(args)
        ? { exitCode: 0, stdout: "[]", stderr: "" }
        : { exitCode: 0, stdout: "https://github.com/acme/demo/pull/55", stderr: "" },
    );
    const response = await approveTaskChanges({
      db: fixture.handle.db,
      project: fixture.project,
      taskId: "T-01",
      request: { createPullRequest: true, pullRequest: { title: "Approved PR" } },
      pullRequestDeps: { pathEnv: fixture.binDir, runGh: gh.runGh },
    });
    expect(response.status).toBe("done");
    expect(response.pullRequest).toMatchObject({
      number: 55,
      url: "https://github.com/acme/demo/pull/55",
      title: "Approved PR",
      alreadyExisted: false,
    });
    expect(gh.calls).toHaveLength(2);
    expect(existsSync(join(fixture.root, "feature.txt"))).toBe(true);
    expect(runGit(fixture.bare, ["rev-parse", "--verify", `refs/heads/${fixture.branch}`])).toMatch(
      /^[0-9a-f]{40}$/,
    );

    const replay = await approveTaskChanges({
      db: fixture.handle.db,
      project: fixture.project,
      taskId: "T-01",
      request: { createPullRequest: true },
      pullRequestDeps: { pathEnv: fixture.binDir, runGh: gh.runGh },
    });
    expect(replay.alreadyApproved).toBe(true);
    expect(replay.pullRequest).toEqual(response.pullRequest);
    expect(gh.calls).toHaveLength(2);
  });

  it("rejects pull requests for partial approvals and patch-only", async () => {
    const fixture = await setupFixture();
    writeRel(fixture.worktree, "other.txt", "other\n");
    commitAll(fixture.worktree, "feat: add other");
    const gh = fakeGh(() => ({ exitCode: 0, stdout: "[]", stderr: "" }));
    await expectEkaError(
      approveTaskChanges({
        db: fixture.handle.db,
        project: fixture.project,
        taskId: "T-01",
        request: {
          createPullRequest: true,
          decisions: [
            { path: "feature.txt", hunks: "all" },
            { path: "other.txt", hunks: [] },
          ],
        },
        pullRequestDeps: { pathEnv: fixture.binDir, runGh: gh.runGh },
      }),
      "VALIDATION_ERROR",
    );
    await expectEkaError(
      approveTaskChanges({
        db: fixture.handle.db,
        project: fixture.project,
        taskId: "T-01",
        request: { createPullRequest: true, mergeStrategy: "patch-only" },
        pullRequestDeps: { pathEnv: fixture.binDir, runGh: gh.runGh },
      }),
      "VALIDATION_ERROR",
    );
    expect(gh.calls).toHaveLength(0);
  });
});
