import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ProjectRow } from "@ekatools/core";
import {
  createDb,
  createTask,
  type DbHandle,
  initProject,
  insertApproval,
  updateTask,
} from "@ekatools/core";
import { MANAGED_GITIGNORE_BLOCK } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupDirs, parseErrorOutput, parseJsonOutput, runEka, tempDir } from "./helpers";

const handles: DbHandle[] = [];

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  cleanupDirs();
});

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

function makeIgnoredRepo(dir: string): void {
  mkdirSync(dir, { recursive: true });
  gitIn(dir, ["init", "-b", "main"]);
  gitIn(dir, ["config", "user.email", "test@example.com"]);
  gitIn(dir, ["config", "user.name", "Test User"]);
  writeFileSync(join(dir, "README.md"), "# test\n");
  writeFileSync(join(dir, ".gitignore"), `${MANAGED_GITIGNORE_BLOCK}\n`);
  gitIn(dir, ["add", "."]);
  gitIn(dir, ["-c", "commit.gpgsign=false", "commit", "-m", "initial"]);
}

function writeRel(base: string, rel: string, content: string): void {
  const target = join(base, rel);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

function commitAll(dir: string, message: string): string {
  gitIn(dir, ["add", "-A"]);
  gitIn(dir, ["-c", "commit.gpgsign=false", "commit", "-m", message]);
  return gitIn(dir, ["rev-parse", "HEAD"]);
}

interface Seed {
  dir: string;
  homeDir: string;
  handle: DbHandle;
  project: ProjectRow;
}

async function seedRepo(): Promise<Seed> {
  const dir = tempDir("ekatools-cli-safety-repo-");
  const homeDir = tempDir("ekatools-cli-safety-home-");
  makeIgnoredRepo(dir);
  const init = await initProject({
    rootPath: dir,
    name: "Safety CLI",
    outputLanguage: "en",
    baseBranch: "main",
  });
  const handle = createDb(join(dir, ".ekatools", "state.db"));
  handles.push(handle);
  return { dir, homeDir, handle, project: init.project };
}

async function addTask(
  seed: Seed,
  id: string,
  patch: Parameters<typeof updateTask>[2] = {},
): Promise<void> {
  await createTask(seed.handle.db, seed.project.id, {
    id,
    title: `Task ${id}`,
    description: "Do work",
    acceptance: ["Works"],
    priority: 2,
    estimateRuns: 1,
    requirementIds: [],
    filesHint: [],
    dependsOn: [],
    risk: null,
    complexity: null,
  });
  if (Object.keys(patch).length > 0) await updateTask(seed.handle.db, id, patch);
}

describe("cli checkpoint", () => {
  it("creates, lists, and restores checkpoints with confirmation", async () => {
    const seed = await seedRepo();
    const baseline = parseJsonOutput<{
      id: string;
      label: string;
      ref: string;
      taskId: string | null;
    }>(
      (
        await runEka(["checkpoint", "create", "--label", "baseline", "--ref", "HEAD", "--json"], {
          cwd: seed.dir,
          homeDir: seed.homeDir,
          env: {},
        })
      ).stdout,
    );
    expect(baseline.id).toMatch(/^chp_/);
    expect(baseline.label).toBe("baseline");
    expect(baseline.ref).toMatch(/^[0-9a-f]{40}$/);
    expect(baseline.taskId).toBeNull();

    const listed = await runEka(["checkpoint", "list", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(listed.code).toBe(0);
    const listBody = parseJsonOutput<{ checkpoints: Array<{ id: string }> }>(listed.stdout);
    expect(listBody.checkpoints.map((item) => item.id)).toContain(baseline.id);

    writeFileSync(join(seed.dir, "README.md"), "# changed\n");
    commitAll(seed.dir, "change readme");

    const unconfirmed = await runEka(["checkpoint", "restore", baseline.id, "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(unconfirmed.code).toBe(1);
    expect(parseErrorOutput(unconfirmed.stderr).error.code).toBe("CONFIRMATION_REQUIRED");

    const restored = await runEka(
      ["checkpoint", "restore", baseline.id, "--confirm", "--force", "--json"],
      { cwd: seed.dir, homeDir: seed.homeDir, env: {} },
    );
    expect(restored.code).toBe(0);
    expect(restored.stderr).toBe("");
    const restoreBody = parseJsonOutput<{ headSha: string; taskId: string | null }>(
      restored.stdout,
    );
    expect(restoreBody.headSha).toBe(baseline.ref);
    expect(restoreBody.taskId).toBeNull();
    expect(readFileSync(join(seed.dir, "README.md"), "utf8")).toBe("# test\n");
  });

  it("records task-scoped checkpoints", async () => {
    const seed = await seedRepo();
    await addTask(seed, "T-01");
    const created = await runEka(
      ["checkpoint", "create", "--label", "task point", "--task", "T-01", "--json"],
      { cwd: seed.dir, homeDir: seed.homeDir, env: {} },
    );
    expect(created.code).toBe(0);
    const body = parseJsonOutput<{ taskId: string | null; label: string }>(created.stdout);
    expect(body.taskId).toBe("T-01");
    expect(body.label).toBe("task point");
  });
});

describe("cli task git safety", () => {
  it("reports task history and compares the task branch with base", async () => {
    const seed = await seedRepo();
    gitIn(seed.dir, ["checkout", "-b", "eka/T-01"]);
    writeRel(seed.dir, "src/a.ts", "one\ntwo\n");
    const commitSha = commitAll(seed.dir, "feat: add a");
    gitIn(seed.dir, ["checkout", "main"]);
    await addTask(seed, "T-01", { status: "review", branch: "eka/T-01" });

    const history = await runEka(["task", "history", "T-01", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(history.code).toBe(0);
    const historyBody = parseJsonOutput<{
      task: { id: string };
      commits: Array<{ sha: string; subject: string }>;
      runs: unknown[];
      approvals: unknown[];
    }>(history.stdout);
    expect(historyBody.task.id).toBe("T-01");
    expect(historyBody.commits).toEqual([{ sha: commitSha, subject: "feat: add a" }]);
    expect(historyBody.runs).toEqual([]);
    expect(historyBody.approvals).toEqual([]);

    const comparison = await runEka(["task", "compare", "T-01", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(comparison.code).toBe(0);
    const compareBody = parseJsonOutput<{
      branch: string;
      base: string;
      ahead: number;
      changedFiles: string[];
      additions: number;
    }>(comparison.stdout);
    expect(compareBody).toMatchObject({
      branch: "eka/T-01",
      base: "main",
      ahead: 1,
      changedFiles: ["src/a.ts"],
      additions: 2,
    });
  });

  it("cleans merged task branches and skips unmerged or active tasks", async () => {
    const seed = await seedRepo();
    const baseSha = gitIn(seed.dir, ["rev-parse", "main"]);
    gitIn(seed.dir, ["checkout", "-b", "eka/T-01"]);
    writeRel(seed.dir, "feature.txt", "feature\n");
    commitAll(seed.dir, "feat: T-01");
    gitIn(seed.dir, ["checkout", "main"]);
    gitIn(seed.dir, ["merge", "--no-ff", "eka/T-01", "-m", "merge T-01"]);
    await addTask(seed, "T-01", { status: "done", branch: "eka/T-01" });

    gitIn(seed.dir, ["checkout", "-b", "eka/T-02", baseSha]);
    writeRel(seed.dir, "pending.txt", "pending\n");
    commitAll(seed.dir, "feat: T-02");
    gitIn(seed.dir, ["checkout", "main"]);
    await addTask(seed, "T-02", { status: "done", branch: "eka/T-02" });
    gitIn(seed.dir, ["branch", "eka/T-03"]);
    await addTask(seed, "T-03", { status: "ready", branch: "eka/T-03" });

    const result = await runEka(["task", "clean-branches", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(result.code).toBe(0);
    const body = parseJsonOutput<{
      deleted: string[];
      skipped: Array<{ taskId: string; reason: string }>;
    }>(result.stdout);
    expect(body.deleted).toEqual(["eka/T-01"]);
    expect(body.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ taskId: "T-02", reason: "branch_not_merged" }),
        expect.objectContaining({ taskId: "T-03", reason: "task_not_done" }),
      ]),
    );
    expect(gitIn(seed.dir, ["branch", "--format=%(refname:short)"])).not.toContain("eka/T-01");
  });

  it("reverts an approved merge commit only with --confirm", async () => {
    const seed = await seedRepo();
    gitIn(seed.dir, ["checkout", "-b", "eka/T-04"]);
    writeRel(seed.dir, "feature.txt", "feature\n");
    commitAll(seed.dir, "feat: T-04");
    gitIn(seed.dir, ["checkout", "main"]);
    gitIn(seed.dir, ["merge", "--no-ff", "eka/T-04", "-m", "merge T-04"]);
    const mergeSha = gitIn(seed.dir, ["rev-parse", "HEAD"]);
    await addTask(seed, "T-04", { status: "done", branch: "eka/T-04", baseSha: mergeSha });
    await insertApproval(seed.handle.db, {
      taskId: "T-04",
      decision: "approved",
      scope: JSON.stringify({ strategy: "merge", targetBranch: "main" }),
      mergeSha,
    });

    const denied = await runEka(["task", "revert", "T-04", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(denied.code).toBe(1);
    expect(parseErrorOutput(denied.stderr).error.code).toBe("CONFIRMATION_REQUIRED");

    const reverted = await runEka(["task", "revert", "T-04", "--confirm", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(reverted.code).toBe(0);
    const body = parseJsonOutput<{
      revertedCommit: string;
      revertCommit: string;
      branch: string;
      task: { id: string; status: string; stale: boolean };
    }>(reverted.stdout);
    expect(body.revertedCommit).toBe(mergeSha);
    expect(body.revertCommit).not.toBe(mergeSha);
    expect(body.branch).toBe("main");
    expect(body.task).toMatchObject({ id: "T-04", status: "backlog", stale: true });
    expect(existsSync(join(seed.dir, "feature.txt"))).toBe(false);
  });
});
