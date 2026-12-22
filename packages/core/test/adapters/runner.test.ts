import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RunEvent, TaskDto } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { runAdapter } from "../../src/adapters/runner";
import type { AdapterRunResult, AgentAdapter } from "../../src/adapters/types";
import { createDb, type DbHandle } from "../../src/db/client";
import { runMigrations } from "../../src/db/migrations";
import { insertProject, type ProjectRow } from "../../src/db/repositories/projects";
import { listRunEvents } from "../../src/db/repositories/runs";
import { createTask } from "../../src/db/repositories/tasks";
import { getGitStatus } from "../../src/workspace/git";
import { makeGitRepo, removeDir, runGit } from "../helpers";

const dirs: string[] = [];
const handles: DbHandle[] = [];

function tempDir(prefix = "ekatools-adapter-runner-"): string {
  const dir = `/tmp/opencode/${prefix}${Date.now()}-${Math.random().toString(36).slice(2)}`;
  mkdirSync(dir, { recursive: true });
  dirs.push(dir);
  return dir;
}

interface ScriptedAdapter extends AgentAdapter {
  script: (input: {
    worktree: string;
    logDir: string;
    onEvent: (event: RunEvent) => void;
  }) => Promise<AdapterRunResult>;
  received: {
    taskId?: string;
    runId?: string;
    worktree?: string;
    prompt?: string;
    logDir?: string;
  };
}

function stubAdapter(script: ScriptedAdapter["script"]): ScriptedAdapter {
  const received: ScriptedAdapter["received"] = {};
  return {
    id: "opencode",
    binary: "opencode",
    script,
    received,
    detect: async () => ({
      id: "opencode",
      binary: "opencode",
      available: true,
      version: "stub 1.0.0",
      flags: [],
      installHint: "npm i -g opencode-ai",
    }),
    run: (input) => {
      const record: ScriptedAdapter["received"] = {
        taskId: input.taskId,
        runId: input.runId,
        worktree: input.worktree,
        prompt: input.prompt,
        logDir: input.logDir,
      };
      Object.assign(received, record);
      return script(input);
    },
  };
}

interface Setup {
  handle: DbHandle;
  project: ProjectRow;
  task: TaskDto;
  worktree: string;
}

async function setup(): Promise<Setup> {
  const repo = tempDir();
  makeGitRepo(repo);
  writeFileSync(join(repo, ".gitignore"), ".ekatools/\n");
  runGit(repo, ["add", ".gitignore"]);
  runGit(repo, ["-c", "commit.gpgsign=false", "commit", "-m", "chore: ignore"]);
  const handle = createDb(join(tempDir("ekatools-adapter-runner-db-"), "state.db"));
  runMigrations(handle.raw);
  handles.push(handle);
  const project = await insertProject(handle.db, {
    id: "prj_1",
    name: "Demo",
    rootPath: repo,
    baseBranch: "main",
    outputLanguage: "en",
    agentDefault: "builtin",
    modelDefault: null,
    budgetTokens: 200000,
    autoApprove: false,
  });
  const task = await createTask(handle.db, "prj_1", {
    id: "T-01",
    title: "Add a file",
    description: "Create a.txt with content.",
    acceptance: ["a.txt exists"],
    priority: 2,
    estimateRuns: 1,
    requirementIds: [],
    filesHint: [],
    dependsOn: [],
  });
  const worktree = tempDir("ekatools-adapter-runner-wt-");
  mkdirSync(worktree, { recursive: true });
  runGit(repo, ["worktree", "add", worktree, "-b", "eka/T-01-add-a-file", "main"]);
  return { handle, project, task, worktree };
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of dirs.splice(0)) removeDir(dir);
});

describe("runAdapter", () => {
  it("succeeds with diff: run succeeded, commit exists, events persisted", async () => {
    const parts = await setup();
    const fanOut: RunEvent[] = [];
    const adapter = stubAdapter(async ({ worktree, onEvent }) => {
      onEvent({ type: "agent.message", text: "thinking" } as RunEvent);
      writeFileSync(join(worktree, "a.txt"), "hello");
      onEvent({ type: "command.output", stream: "stdout", chunk: "done" } as RunEvent);
      return { status: "succeeded", exitCode: 0, durationMs: 10 };
    });
    const result = await runAdapter({
      db: parts.handle.db,
      project: parts.project,
      task: parts.task,
      runId: "run_1",
      adapter,
      worktree: parts.worktree,
      signal: new AbortController().signal,
      onEvent: (event) => fanOut.push(event),
    });
    expect(result.status).toBe("succeeded");
    expect(result.exitCode).toBe(0);
    expect(result.diffStat.files).toBeGreaterThan(0);

    const run = await parts.handle.db
      .selectFrom("runs")
      .selectAll()
      .where("id", "=", "run_1")
      .executeTakeFirstOrThrow();
    expect(run.agent).toBe("opencode");
    expect(run.status).toBe("succeeded");
    expect(run.exitCode).toBe(0);

    const log = runGit(parts.worktree, ["log", "--oneline", "-1"]);
    expect(log).toContain("feat: T-01 Add a file");

    const persisted = await listRunEvents(parts.handle.db, "run_1");
    expect(persisted.map((row) => row.type)).toEqual([
      "run.started",
      "agent.message",
      "command.output",
      "run.finished",
    ]);
    expect(fanOut.map((event) => event.type)).toEqual(persisted.map((row) => row.type));
    const seqs = persisted.map((row) => row.seq);
    expect([...seqs].sort((a, b) => a - b)).toEqual(seqs);
  });

  it("fails with no_changes when the adapter exits 0 without a diff", async () => {
    const parts = await setup();
    const adapter = stubAdapter(async () => ({
      status: "succeeded",
      exitCode: 0,
      durationMs: 5,
    }));
    const result = await runAdapter({
      db: parts.handle.db,
      project: parts.project,
      task: parts.task,
      runId: "run_2",
      adapter,
      worktree: parts.worktree,
    });
    expect(result.status).toBe("failed");
    expect(result.reason).toBe("no_changes");
    const run = await parts.handle.db
      .selectFrom("runs")
      .selectAll()
      .where("id", "=", "run_2")
      .executeTakeFirstOrThrow();
    expect(run.status).toBe("failed");
    expect(run.error).toBe("no_changes");
    const log = runGit(parts.worktree, ["log", "--oneline", "-1"]);
    expect(log).not.toContain("feat: T-01");
    const persisted = await listRunEvents(parts.handle.db, "run_2");
    expect(persisted.at(-1)?.type).toBe("run.failed");
  });

  it("marks the run cancelled when the adapter reports cancellation", async () => {
    const parts = await setup();
    const adapter = stubAdapter(async () => ({
      status: "cancelled",
      exitCode: 143,
      durationMs: 3,
    }));
    const result = await runAdapter({
      db: parts.handle.db,
      project: parts.project,
      task: parts.task,
      runId: "run_3",
      adapter,
      worktree: parts.worktree,
    });
    expect(result.status).toBe("cancelled");
    const run = await parts.handle.db
      .selectFrom("runs")
      .selectAll()
      .where("id", "=", "run_3")
      .executeTakeFirstOrThrow();
    expect(run.status).toBe("cancelled");
    const persisted = await listRunEvents(parts.handle.db, "run_3");
    expect(persisted.at(-1)?.type).toBe("run.cancelled");
  });

  it("marks the run failed when the adapter reports failure", async () => {
    const parts = await setup();
    const adapter = stubAdapter(async () => ({
      status: "failed",
      exitCode: 1,
      durationMs: 4,
    }));
    const result = await runAdapter({
      db: parts.handle.db,
      project: parts.project,
      task: parts.task,
      runId: "run_4",
      adapter,
      worktree: parts.worktree,
    });
    expect(result.status).toBe("failed");
    const run = await parts.handle.db
      .selectFrom("runs")
      .selectAll()
      .where("id", "=", "run_4")
      .executeTakeFirstOrThrow();
    expect(run.status).toBe("failed");
    expect(run.exitCode).toBe(1);
    const persisted = await listRunEvents(parts.handle.db, "run_4");
    expect(persisted.at(-1)?.type).toBe("run.failed");
  });

  it("passes the assembled prompt and log dir to the adapter", async () => {
    const parts = await setup();
    const adapter = stubAdapter(async ({ worktree }) => {
      writeFileSync(join(worktree, "a.txt"), "x");
      return { status: "succeeded", exitCode: 0, durationMs: 1 };
    });
    await runAdapter({
      db: parts.handle.db,
      project: parts.project,
      task: parts.task,
      runId: "run_5",
      adapter,
      worktree: parts.worktree,
    });
    expect(adapter.received.taskId).toBe("T-01");
    expect(adapter.received.runId).toBe("run_5");
    expect(adapter.received.worktree).toBe(parts.worktree);
    expect(adapter.received.prompt).toContain("## Task T-01: Add a file");
    expect(adapter.received.prompt).toContain("Create a.txt with content.");
    expect(adapter.received.prompt).toContain("- a.txt exists");
    expect(adapter.received.logDir).toBe(join(parts.worktree, ".ekatools", "runs", "run_5"));
    expect(existsSync(join(parts.worktree, ".ekatools", "runs", "run_5"))).toBe(true);
  });

  it("fan-out receives all events and git status stays clean after commit", async () => {
    const parts = await setup();
    const fanOut: RunEvent[] = [];
    const adapter = stubAdapter(async ({ worktree, onEvent }) => {
      for (let index = 0; index < 5; index += 1) {
        onEvent({ type: "agent.message", text: `msg ${index}` } as RunEvent);
      }
      writeFileSync(join(worktree, "a.txt"), "content");
      return { status: "succeeded", exitCode: 0, durationMs: 2 };
    });
    await runAdapter({
      db: parts.handle.db,
      project: parts.project,
      task: parts.task,
      runId: "run_6",
      adapter,
      worktree: parts.worktree,
      onEvent: (event) => fanOut.push(event),
    });
    expect(fanOut.length).toBe(7);
    expect(fanOut[0]?.type).toBe("run.started");
    expect(fanOut.at(-1)?.type).toBe("run.finished");
    expect(getGitStatus(parts.worktree).dirtyFiles.length).toBe(0);
  });
});
