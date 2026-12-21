import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createFakeLlmClient, type FakeLlmClient } from "@ekatools/core";
import type { RunEvent, TaskDto } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { runAgentLoop } from "../../src/agent/loop";
import { createPolicy } from "../../src/agent/policy";
import { createAgentTools } from "../../src/agent/tools";
import { createDb, type DbHandle } from "../../src/db/client";
import { runMigrations } from "../../src/db/migrations";
import { insertProject, type ProjectRow } from "../../src/db/repositories/projects";
import {
  appendRunEvent,
  createRun,
  getRunById,
  listRunEvents,
  listRuns,
  updateRunStatus,
} from "../../src/db/repositories/runs";
import { createTask } from "../../src/db/repositories/tasks";
import { makeGitRepo, makeTempDir, removeDir, runGit } from "../helpers";

const dirs: string[] = [];
const handles: DbHandle[] = [];

function tempDir(prefix = "ekatools-integration-"): string {
  const dir = makeTempDir(prefix);
  dirs.push(dir);
  return dir;
}

function toolCall(name: string, input: unknown): string {
  return JSON.stringify({ tool: name, input });
}

interface Setup {
  handle: DbHandle;
  project: ProjectRow;
  task: TaskDto;
  worktree: string;
  events: RunEvent[];
}

async function setup(): Promise<Setup> {
  const repo = tempDir();
  makeGitRepo(repo);
  writeFileSync(join(repo, ".gitignore"), ".ekatools/\n");
  runGit(repo, ["add", ".gitignore"]);
  runGit(repo, ["-c", "commit.gpgsign=false", "commit", "-m", "chore: ignore"]);

  const handle = createDb(join(tempDir("ekatools-integration-db-"), "state.db"));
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
  const worktree = tempDir("ekatools-integration-wt-");
  mkdirSync(worktree, { recursive: true });
  runGit(repo, ["worktree", "add", worktree, "-b", "eka/T-01-add-a-file", "main"]);
  return { handle, project, task, worktree, events: [] };
}

function runLoop(parts: Setup, llm: FakeLlmClient, runId: string) {
  const policy = createPolicy({
    policy: {
      allow: ["bun test", "npm test"],
      deny: ["sudo", "rm -rf /"],
      requireConfirmation: [],
    },
    mode: "standard",
  });
  const tools = createAgentTools({ worktree: parts.worktree });
  return runAgentLoop({
    db: parts.handle.db,
    project: parts.project,
    task: parts.task,
    runId,
    worktree: parts.worktree,
    llm,
    policy,
    tools,
    budget: { tokens: 200000, steps: 40 },
    onEvent: (event) => {
      parts.events.push(event);
      void appendRunEvent(parts.handle.db, runId, event).catch(() => {});
    },
  });
}

describe("agent loop + runs repository integration", () => {
  afterEach(() => {
    for (const handle of handles.splice(0)) handle.close();
    for (const dir of dirs.splice(0)) removeDir(dir);
  });

  it("persists a run and its events end-to-end via the repository API", async () => {
    const parts = await setup();
    const created = await createRun(parts.handle.db, {
      taskId: parts.task.id,
      agent: "builtin",
    });
    expect(created.status).toBe("queued");
    const running = await updateRunStatus(parts.handle.db, created.id, {
      status: "running",
    });
    expect(running?.status).toBe("running");
    expect(running?.startedAt).toBeTruthy();

    const llm = createFakeLlmClient([
      toolCall("write_file", { path: "a.txt", content: "hello\n" }),
      toolCall("finish", { summary: "created a.txt", testsRun: false, risks: [] }),
    ]);
    const result = await runLoop(parts, llm, created.id);
    expect(result.status).toBe("succeeded");

    const stored = await getRunById(parts.handle.db, created.id);
    expect(stored?.status).toBe("succeeded");
    expect(stored?.steps).toBe(2);
    expect(stored?.finishedAt).toBeTruthy();
    expect(stored?.startedAt).toBeTruthy();

    const allRuns = await listRuns(parts.handle.db, { taskId: parts.task.id });
    expect(allRuns.map((run) => run.id)).toContain(created.id);

    const events = await listRunEvents(parts.handle.db, created.id);
    expect(events.length).toBeGreaterThan(0);
    expect(events[0]?.seq).toBe(1);
    expect(events[0]?.type).toBe("run.started");
    const last = events.at(-1);
    expect(last?.type).toBe("run.finished");
    const seqs = events.map((record) => record.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
    for (const record of events) {
      expect(record.event.runId).toBe(created.id);
    }
    const terminal = events.find((record) => record.type === "run.finished");
    expect(terminal).toBeDefined();
    const finishedEvent = terminal?.event;
    if (finishedEvent?.type === "run.finished") {
      expect(finishedEvent.status).toBe("done");
      expect(finishedEvent.diffStat.files).toBeGreaterThanOrEqual(1);
    }
  });

  it("stores a failed run with terminal timestamps and emits run.failed", async () => {
    const parts = await setup();
    const created = await createRun(parts.handle.db, {
      taskId: parts.task.id,
      agent: "builtin",
    });
    const llm = createFakeLlmClient([
      toolCall("finish", { summary: "nothing to do", testsRun: false, risks: [] }),
    ]);
    const result = await runLoop(parts, llm, created.id);
    expect(result.status).toBe("failed");
    expect(result.reason).toBe("no_changes");

    const stored = await getRunById(parts.handle.db, created.id);
    expect(stored?.status).toBe("failed");
    expect(stored?.error).toBe("no_changes");
    expect(stored?.finishedAt).toBeTruthy();
    const events = await listRunEvents(parts.handle.db, created.id);
    expect(events.at(-1)?.type).toBe("run.failed");
  });

  it("keeps appendRunEvent sequences unique per run across concurrent runs", async () => {
    const parts = await setup();
    const first = await createRun(parts.handle.db, {
      taskId: parts.task.id,
      agent: "builtin",
    });
    const second = await createRun(parts.handle.db, {
      taskId: parts.task.id,
      agent: "builtin",
    });
    await appendRunEvent(parts.handle.db, first.id, {
      runId: first.id,
      seq: 1,
      at: new Date().toISOString(),
      type: "run.started",
      agent: "builtin",
    });
    await appendRunEvent(parts.handle.db, first.id, {
      runId: first.id,
      seq: 2,
      at: new Date().toISOString(),
      type: "agent.message",
      text: "working",
    });
    await appendRunEvent(parts.handle.db, second.id, {
      runId: second.id,
      seq: 1,
      at: new Date().toISOString(),
      type: "run.started",
      agent: "builtin",
    });
    const firstEvents = await listRunEvents(parts.handle.db, first.id);
    const secondEvents = await listRunEvents(parts.handle.db, second.id);
    expect(firstEvents.map((record) => record.seq)).toEqual([1, 2]);
    expect(secondEvents.map((record) => record.seq)).toEqual([1]);
  });
});
