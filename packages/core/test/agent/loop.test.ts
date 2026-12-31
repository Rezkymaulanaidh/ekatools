import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createFakeLlmClient, type FakeLlmClient } from "@ekatools/core";
import { defaultProjectConfig, type RunEvent, type TaskDto } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { runAgentLoop } from "../../src/agent/loop";
import { createPolicy } from "../../src/agent/policy";
import { createAgentTools } from "../../src/agent/tools";
import { createDb, type DbHandle } from "../../src/db/client";
import { runMigrations } from "../../src/db/migrations";
import { insertProject, type ProjectRow } from "../../src/db/repositories/projects";
import { createTask } from "../../src/db/repositories/tasks";
import { makeGitRepo, makeTempDir, removeDir, runGit } from "../helpers";

const dirs: string[] = [];
const handles: DbHandle[] = [];
const events: RunEvent[] = [];

function tempDir(prefix = "ekatools-loop-"): string {
  const dir = makeTempDir(prefix);
  dirs.push(dir);
  return dir;
}

function toolCall(name: string, input: unknown): string {
  return JSON.stringify({ tool: name, input });
}

interface SetupOpts {
  budgetTokens?: number;
  maxSteps?: number;
  contextWindowChars?: number;
  verificationCommand?: string;
  acceptance?: string[];
  signal?: AbortSignal;
  knownSecrets?: string[];
}

async function setup(opts: SetupOpts = {}): Promise<{
  handle: DbHandle;
  project: ProjectRow;
  task: TaskDto;
  worktree: string;
  events: RunEvent[];
}> {
  const repo = tempDir();
  makeGitRepo(repo);
  writeFileSync(join(repo, ".gitignore"), ".ekatools/\n");
  runGit(repo, ["add", ".gitignore"]);
  runGit(repo, ["-c", "commit.gpgsign=false", "commit", "-m", "chore: ignore"]);

  const handle = createDb(join(tempDir("ekatools-loop-db-"), "state.db"));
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
    acceptance: opts.acceptance ?? ["a.txt exists"],
    priority: 2,
    estimateRuns: 1,
    requirementIds: [],
    filesHint: [],
    dependsOn: [],
  });
  const worktree = tempDir("ekatools-loop-wt-");
  mkdirSync(worktree, { recursive: true });
  runGit(repo, ["worktree", "add", worktree, "-b", "eka/T-01-add-a-file", "main"]);
  events.length = 0;
  return { handle, project, task, worktree, events };
}

function runLoop(
  parts: Awaited<ReturnType<typeof setup>>,
  llm: FakeLlmClient,
  opts: SetupOpts = {},
) {
  const policy = createPolicy({
    policy: {
      allow: ["bun install", "bun test", "bun run build", "npm test"],
      deny: ["sudo", "rm -rf /", "git push --force", "curl * | sh"],
      requireConfirmation: ["rm -rf node_modules", "git reset --hard"],
    },
    mode: "standard",
    knownSecrets: opts.knownSecrets ?? [],
  });
  const tools = createAgentTools({ worktree: parts.worktree });
  return runAgentLoop({
    db: parts.handle.db,
    project: parts.project,
    task: parts.task,
    runId: "run_1",
    worktree: parts.worktree,
    llm,
    policy,
    tools,
    budget: { tokens: opts.budgetTokens ?? 200000, steps: opts.maxSteps ?? 40 },
    contextWindowChars: opts.contextWindowChars,
    verificationCommand: opts.verificationCommand,
    ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
    onEvent: (event) => parts.events.push(event),
  });
}

describe("runAgentLoop", () => {
  afterEach(() => {
    for (const handle of handles.splice(0)) handle.close();
    for (const dir of dirs.splice(0)) removeDir(dir);
  });

  it("runs a happy path: tool call, finish, commit and success event", async () => {
    const parts = await setup();
    const llm = createFakeLlmClient([
      toolCall("write_file", { path: "a.txt", content: "hello\n" }),
      toolCall("finish", { summary: "created a.txt", testsRun: false, risks: [] }),
    ]);
    const result = await runLoop(parts, llm);
    expect(result.status).toBe("succeeded");
    expect(result.reason).toBeUndefined();
    expect(result.diffStat.files).toBeGreaterThanOrEqual(1);
    expect(result.steps).toBe(2);
    const commit = runGit(parts.worktree, ["rev-parse", "HEAD"]);
    expect(commit).toBeTruthy();
    expect(runGit(parts.worktree, ["show", "--name-only", "--format=", "HEAD"])).toContain("a.txt");
    const types = parts.events.map((event) => event.type);
    expect(types).toContain("run.started");
    expect(types).toContain("tool.call");
    expect(types).toContain("tool.result");
    expect(types).toContain("run.finished");
    const seqs = parts.events.map((event) => event.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(seqs[0]).toBe(1);
    const runRow = await parts.handle.db
      .selectFrom("runs")
      .selectAll()
      .where("id", "=", "run_1")
      .executeTakeFirst();
    expect(runRow?.status).toBe("succeeded");
    expect(runRow?.steps).toBe(2);
    const toolCallRows = await parts.handle.db.selectFrom("toolCalls").selectAll().execute();
    expect(toolCallRows.length).toBe(2);
  });

  it("fails with no_changes when finish is called without worktree changes", async () => {
    const parts = await setup();
    const llm = createFakeLlmClient([
      toolCall("finish", { summary: "nothing to do", testsRun: false, risks: [] }),
    ]);
    const result = await runLoop(parts, llm);
    expect(result.status).toBe("failed");
    expect(result.reason).toBe("no_changes");
    const runRow = await parts.handle.db
      .selectFrom("runs")
      .selectAll()
      .where("id", "=", "run_1")
      .executeTakeFirst();
    expect(runRow?.status).toBe("failed");
  });

  it("asks once for a final summary when the agent stops without finish", async () => {
    const parts = await setup();
    const llm = createFakeLlmClient(["I think I am done.", "still nothing"]);
    const result = await runLoop(parts, llm);
    expect(result.status).toBe("failed");
    expect(result.reason).toBe("no_completion_signal");
    expect(llm.requests.length).toBe(2);
  });

  it("halts on budget exhaustion", async () => {
    const parts = await setup();
    const llm = createFakeLlmClient([
      toolCall("read_file", { path: "README.md" }),
      toolCall("read_file", { path: "README.md" }),
    ]);
    const result = await runLoop(parts, llm, { budgetTokens: 15 });
    expect(result.status).toBe("failed");
    expect(result.reason).toBe("budget");
    expect(parts.events.some((event) => event.type === "budget.warning")).toBe(true);
  });

  it("halts at maxSteps", async () => {
    const parts = await setup();
    const llm = createFakeLlmClient([
      toolCall("git_status", {}),
      toolCall("git_status", {}),
      toolCall("git_status", {}),
    ]);
    const result = await runLoop(parts, llm, { maxSteps: 2 });
    expect(result.status).toBe("failed");
    expect(result.reason).toBe("max_steps");
    expect(result.steps).toBe(2);
  });

  it("aborts a stuck loop after three identical calls and results", async () => {
    const parts = await setup();
    const llm = createFakeLlmClient([
      toolCall("git_status", {}),
      toolCall("git_status", {}),
      toolCall("git_status", {}),
      toolCall("git_status", {}),
    ]);
    const result = await runLoop(parts, llm, { maxSteps: 40 });
    expect(result.status).toBe("failed");
    expect(result.reason).toBe("stuck_loop");
  });

  it("logs denied commands and does not execute them", async () => {
    const parts = await setup();
    const llm = createFakeLlmClient([
      toolCall("run_command", { command: "rm -rf /" }),
      toolCall("write_file", { path: "a.txt", content: "x" }),
      toolCall("finish", { summary: "done", testsRun: false, risks: [] }),
    ]);
    const result = await runLoop(parts, llm);
    expect(result.status).toBe("succeeded");
    const denied = parts.events.find((event) => event.type === "tool.denied");
    expect(denied).toBeDefined();
    if (denied?.type === "tool.denied") {
      expect(denied.tool).toBe("run_command");
    }
    const deniedRow = await parts.handle.db
      .selectFrom("toolCalls")
      .selectAll()
      .where("decision", "=", "deny")
      .execute();
    expect(deniedRow.length).toBe(1);
    expect(existsSync(join(parts.worktree, "a.txt"))).toBe(true);
  });

  it("compacts old observations but never trims acceptance criteria", async () => {
    const parts = await setup();
    const llm = createFakeLlmClient([
      toolCall("write_file", { path: "f1.txt", content: "1" }),
      toolCall("write_file", { path: "f2.txt", content: "2" }),
      toolCall("write_file", { path: "f3.txt", content: "3" }),
      toolCall("write_file", { path: "f4.txt", content: "4" }),
      toolCall("write_file", { path: "f5.txt", content: "5" }),
      toolCall("write_file", { path: "f6.txt", content: "6" }),
      toolCall("write_file", { path: "f7.txt", content: "7" }),
      toolCall("finish", { summary: "done", testsRun: false, risks: [] }),
    ]);
    const result = await runLoop(parts, llm, { contextWindowChars: 2000 });
    expect(result.status).toBe("succeeded");
    const lastPrompt = llm.requests.at(-1)?.prompt ?? "";
    expect(lastPrompt).toContain("a.txt exists");
    expect(lastPrompt).toContain("Add a file");
  });

  it("cancels via AbortSignal and records a cancelled run", async () => {
    const parts = await setup();
    const controller = new AbortController();
    const llm = createFakeLlmClient([
      toolCall("run_command", { command: "sleep 5", timeout: 10 }),
      toolCall("finish", { summary: "done", testsRun: false, risks: [] }),
    ]);
    setTimeout(() => controller.abort(), 300);
    const result = await runLoop(parts, llm, { signal: controller.signal });
    expect(result.status).toBe("cancelled");
    const runRow = await parts.handle.db
      .selectFrom("runs")
      .selectAll()
      .where("id", "=", "run_1")
      .executeTakeFirst();
    expect(runRow?.status).toBe("cancelled");
  });

  it("fails with verification_failed when the verification command exits non-zero", async () => {
    const parts = await setup();
    const llm = createFakeLlmClient([
      toolCall("write_file", { path: "a.txt", content: "x" }),
      toolCall("finish", { summary: "done", testsRun: false, risks: [] }),
    ]);
    const result = await runLoop(parts, llm, { verificationCommand: "exit 1" });
    expect(result.status).toBe("failed");
    expect(result.reason).toBe("verification_failed");
    const runRow = await parts.handle.db
      .selectFrom("runs")
      .selectAll()
      .where("id", "=", "run_1")
      .executeTakeFirst();
    expect(runRow?.status).toBe("failed");
  });

  it("succeeds when the verification command exits zero", async () => {
    const parts = await setup();
    const llm = createFakeLlmClient([
      toolCall("write_file", { path: "a.txt", content: "x" }),
      toolCall("finish", { summary: "done", testsRun: false, risks: [] }),
    ]);
    const result = await runLoop(parts, llm, { verificationCommand: "test -f a.txt" });
    expect(result.status).toBe("succeeded");
  });

  it("redacts secrets from tool output in events and tool_calls rows", async () => {
    const parts = await setup();
    writeFileSync(join(parts.worktree, "secret.txt"), "token sk-abcdefghijklmnop1234 end\n");
    const llm = createFakeLlmClient([
      toolCall("read_file", { path: "secret.txt" }),
      toolCall("write_file", { path: "a.txt", content: "x" }),
      toolCall("finish", { summary: "done", testsRun: false, risks: [] }),
    ]);
    const result = await runLoop(parts, llm);
    expect(result.status).toBe("succeeded");
    for (const event of parts.events) {
      if (event.type === "tool.result" && event.output) {
        expect(event.output).not.toContain("sk-abcdefghijklmnop1234");
      }
    }
    const rows = await parts.handle.db.selectFrom("toolCalls").selectAll().execute();
    for (const row of rows) {
      expect(row.output ?? "").not.toContain("sk-abcdefghijklmnop1234");
    }
  });

  it("redacts known secrets from file hints, tool inputs, outputs, observations and finish summaries", async () => {
    const parts = await setup();
    const secret = "known-secret-value-123456";
    writeFileSync(join(parts.worktree, "secret.txt"), `token ${secret} end\n`);
    writeFileSync(join(parts.worktree, "hint.txt"), `hint contains ${secret}\n`);
    parts.task.filesHint = ["hint.txt"];
    const llm = createFakeLlmClient([
      toolCall("read_file", { path: "secret.txt" }),
      toolCall("write_file", { path: "a.txt", content: `value ${secret}` }),
      toolCall("finish", { summary: `finished with ${secret}`, testsRun: false, risks: [] }),
    ]);
    const result = await runLoop(parts, llm, { knownSecrets: [secret] });
    expect(result.status).toBe("succeeded");
    expect(result.summary).not.toContain(secret);
    expect(result.summary).toContain("[redacted]");
    expect(llm.requests[0]?.prompt).not.toContain(secret);
    expect(llm.requests[0]?.prompt).toContain("[redacted]");
    expect(JSON.stringify(parts.events)).not.toContain(secret);
    const rows = await parts.handle.db.selectFrom("toolCalls").selectAll().execute();
    expect(JSON.stringify(rows)).not.toContain(secret);
    expect(readFileSync(join(parts.worktree, "secret.txt"), "utf8")).toContain(secret);
  });

  it("denies ask decisions by default when no onAsk handler approves", async () => {
    const parts = await setup();
    const llm = createFakeLlmClient([
      toolCall("run_command", { command: "rm -rf node_modules" }),
      toolCall("write_file", { path: "a.txt", content: "x" }),
      toolCall("finish", { summary: "done", testsRun: false, risks: [] }),
    ]);
    const result = await runLoop(parts, llm);
    expect(result.status).toBe("succeeded");
    const denied = parts.events.filter((event) => event.type === "tool.denied");
    expect(denied.length).toBe(1);
  });

  it("includes scoped monorepo context in the agent prompt", async () => {
    const parts = await setup();
    mkdirSync(join(parts.project.rootPath, ".ekatools"), { recursive: true });
    writeFileSync(
      join(parts.project.rootPath, ".ekatools", "project.json"),
      JSON.stringify(
        defaultProjectConfig({
          id: "prj_1",
          name: "Demo",
          monorepo: { enabled: true, autoDetect: true, affectedOnly: true, packages: [] },
        }),
      ),
    );
    writeFileSync(
      join(parts.worktree, "package.json"),
      JSON.stringify({ name: "mono", private: true, workspaces: ["apps/*", "packages/*"] }),
    );
    mkdirSync(join(parts.worktree, "apps", "web"), { recursive: true });
    writeFileSync(
      join(parts.worktree, "apps", "web", "package.json"),
      JSON.stringify({
        name: "@mono/web",
        scripts: { test: "vitest run" },
        dependencies: { "@mono/core": "workspace:*" },
      }),
    );
    mkdirSync(join(parts.worktree, "packages", "core"), { recursive: true });
    writeFileSync(
      join(parts.worktree, "packages", "core", "package.json"),
      JSON.stringify({ name: "@mono/core", scripts: { test: "vitest run" } }),
    );
    const llm = createFakeLlmClient([
      toolCall("write_file", { path: "a.txt", content: "hello\n" }),
      toolCall("finish", { summary: "created a.txt", testsRun: false, risks: [] }),
    ]);
    const result = await runLoop(parts, llm);
    expect(result.status).toBe("succeeded");
    const prompt = llm.requests[0]?.prompt ?? "";
    expect(prompt).toContain("## Monorepo context");
    expect(prompt).toContain("web [app] apps/web, depends on: core");
    expect(prompt).toContain("Affected packages:");
  });
});
