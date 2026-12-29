import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultProjectConfig } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { CHAT_OUTPUT_MAX_BYTES } from "../src/chat/constants";
import {
  type ChatToolRuntimeContext,
  executeChatToolCall,
  getChatToolDefinitions,
  prepareChatToolCall,
} from "../src/chat/tool-broker";
import { createDb, type DbHandle } from "../src/db/client";
import { runMigrations } from "../src/db/migrations";
import { saveArtifactVersion } from "../src/db/repositories/artifacts";
import { insertProject } from "../src/db/repositories/projects";
import { createRun } from "../src/db/repositories/runs";
import { createTask, updateTask } from "../src/db/repositories/tasks";
import { writeDesignFile } from "../src/design/design-md";
import { writeProjectJsonAtomic } from "../src/projects/config";
import { makeGitRepo, makeTempDir, removeDir, runGit } from "./helpers";

const tempDirs: string[] = [];
const handles: DbHandle[] = [];

function tempDir(prefix = "ekatools-chat-tools-"): string {
  const dir = makeTempDir(prefix);
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of tempDirs.splice(0)) removeDir(dir);
});

interface Fixture {
  root: string;
  db: DbHandle["db"];
  projectId: string;
  ctx: ChatToolRuntimeContext;
}

async function fixture(opts: { category?: "ai-data"; tags?: string[] } = {}): Promise<Fixture> {
  const root = tempDir();
  makeGitRepo(root);
  const handleDir = tempDir("ekatools-chat-tools-db-");
  const handle = createDb(join(handleDir, "state.db"));
  handles.push(handle);
  runMigrations(handle.raw);
  const projectId = "prj_1";
  await insertProject(handle.db, {
    id: projectId,
    name: "Demo",
    rootPath: root,
    baseBranch: "main",
    outputLanguage: "en",
    agentDefault: "builtin",
    modelDefault: null,
    budgetTokens: 200000,
    autoApprove: false,
  });
  const config = defaultProjectConfig({
    id: projectId,
    name: "Demo",
    category: opts.category ?? "ai-data",
    tags: opts.tags ?? ["ml", "demo"],
  });
  writeProjectJsonAtomic(root, config);
  const ctx: ChatToolRuntimeContext = {
    projectRoot: root,
    homeDir: root,
    policy: config.policy,
    db: handle.db,
    projectId,
  };
  return { root, db: handle.db, projectId, ctx };
}

function commitFile(root: string, path: string, content: string, message: string): void {
  const target = join(root, path);
  mkdirSync(join(target, ".."), { recursive: true });
  writeFileSync(target, content);
  runGit(root, ["add", "--", path]);
  runGit(root, ["-c", "commit.gpgsign=false", "commit", "-m", message]);
}

const NEW_TOOL_CASES: Array<[string, Record<string, unknown>]> = [
  ["git_diff", {}],
  ["git_log", {}],
  ["project_summary", {}],
  ["read_artifact", { kind: "prd" }],
  ["task_details", { taskId: "T-01" }],
];

describe("expanded chat tool definitions and validation", () => {
  it("lists exactly eleven tools in order", () => {
    expect(getChatToolDefinitions().map((def) => def.name)).toEqual([
      "read_file",
      "list_dir",
      "search_files",
      "write_file",
      "edit_file",
      "run_command",
      "git_diff",
      "git_log",
      "project_summary",
      "read_artifact",
      "task_details",
    ]);
  });

  it("rejects extra keys, invalid range values, kinds, and paths during preparation", async () => {
    const { ctx } = await fixture();
    for (const input of [
      { path: "README.md", extra: true },
      { context: 13 },
      { context: -1 },
      { context: 1.5 },
      { path: "../outside" },
      { path: "/etc/passwd" },
      { path: "a\\b" },
    ]) {
      expect(() => prepareChatToolCall("git_diff", input, ctx)).toThrow(/Invalid input/);
    }
    for (const input of [{ limit: 0 }, { limit: 21 }, { path: "../x" }, { extra: 1 }]) {
      expect(() => prepareChatToolCall("git_log", input, ctx)).toThrow(/Invalid input/);
    }
    expect(() => prepareChatToolCall("project_summary", { extra: 1 }, ctx)).toThrow(
      /Invalid input/,
    );
    expect(() => prepareChatToolCall("read_artifact", { kind: "notes" }, ctx)).toThrow(
      /Invalid input/,
    );
    expect(() => prepareChatToolCall("read_artifact", {}, ctx)).toThrow(/Invalid input/);
    expect(() => prepareChatToolCall("task_details", {}, ctx)).toThrow(/Invalid input/);
    expect(() => prepareChatToolCall("task_details", { taskId: "  " }, ctx)).toThrow(
      /Invalid input/,
    );
  });

  it("marks every new tool as requiring approval with a warning", async () => {
    const { ctx } = await fixture();
    for (const [name, input] of NEW_TOOL_CASES) {
      const prepared = prepareChatToolCall(name as never, input, ctx);
      expect(prepared.policyDecision).toBe("ask");
      expect(prepared.riskWarning).toBeTruthy();
      expect(prepared.scope).toBe("inside_project");
    }
  });

  it("rejects missing project context for every new tool", async () => {
    const { ctx } = await fixture();
    const workspace = { ...ctx, projectRoot: null, projectId: null };
    const noDb = { ...ctx, db: undefined };
    const noProjectId = { ...ctx, projectId: null };
    for (const [name, input] of NEW_TOOL_CASES) {
      for (const context of [workspace, noDb, noProjectId]) {
        expect(() => prepareChatToolCall(name as never, input, context)).toThrow(
          /project-scoped chat/,
        );
      }
    }
  });
});

describe("git inspection tools", () => {
  it("captures working tree and staged diffs and handles literal path arguments", async () => {
    const { root, ctx } = await fixture();
    writeFileSync(join(root, "README.md"), "# test\n\nchanged line\n");
    const working = await executeChatToolCall(
      prepareChatToolCall("git_diff", { path: "README.md", context: 1 }, ctx),
      ctx,
    );
    expect(working.ok).toBe(true);
    expect(working.output).toContain("changed line");

    runGit(root, ["add", "README.md"]);
    const unstaged = await executeChatToolCall(
      prepareChatToolCall("git_diff", { path: "README.md" }, ctx),
      ctx,
    );
    expect(unstaged.ok).toBe(true);
    const staged = await executeChatToolCall(
      prepareChatToolCall("git_diff", { staged: true }, ctx),
      ctx,
    );
    expect(staged.ok).toBe(true);
    expect(staged.output).toContain("changed line");

    commitFile(root, "odd $(x).txt", "before\n", "add odd file");
    writeFileSync(join(root, "odd $(x).txt"), "after $(x)\n");
    const odd = await executeChatToolCall(
      prepareChatToolCall("git_diff", { path: "odd $(x).txt" }, ctx),
      ctx,
    );
    expect(odd.ok).toBe(true);
    expect(odd.output).toContain("after $(x)");
    expect(existsSync(join(root, "pwned"))).toBe(false);
  });

  it("rejects symlink paths escaping the project before git runs", async () => {
    const { root, ctx } = await fixture();
    const outside = tempDir("ekatools-chat-outside-");
    writeFileSync(join(outside, "secret.txt"), "outside secret");
    symlinkSync(outside, join(root, "escape"));
    expect(() => prepareChatToolCall("git_diff", { path: "escape/secret.txt" }, ctx)).toThrow(
      /escapes|symlink/i,
    );
    await expect(
      executeChatToolCall(
        { ...prepareChatToolCall("git_diff", {}, ctx), input: { path: "escape/secret.txt" } },
        ctx,
      ),
    ).rejects.toThrow(/escapes|symlink/i);
  });

  it("returns limited git log rows and supports path filtering", async () => {
    const { root, ctx } = await fixture();
    commitFile(root, "only.txt", "only\n", "add only");
    commitFile(root, "other.txt", "other\n", "add other");

    const latest = await executeChatToolCall(
      prepareChatToolCall("git_log", { limit: 1 }, ctx),
      ctx,
    );
    expect(latest.ok).toBe(true);
    expect(latest.output.trim().split("\n")).toHaveLength(1);
    expect(latest.output).toContain("add other");
    expect(latest.output).not.toContain("add only");

    const filtered = await executeChatToolCall(
      prepareChatToolCall("git_log", { path: "only.txt" }, ctx),
      ctx,
    );
    expect(filtered.ok).toBe(true);
    expect(filtered.output).toContain("add only");
    expect(filtered.output).not.toContain("add other");
    expect(filtered.output).toMatch(/\t\d{4}-\d{2}-\d{2}\t/);
  });

  it("caps huge diff output and redacts known secrets", async () => {
    const { root, ctx } = await fixture();
    const secret = "DIFF_SECRET_TOKEN_123";
    const secretCtx = { ...ctx, knownSecrets: [secret] };
    commitFile(root, "big.txt", "start\n", "add big");
    writeFileSync(join(root, "big.txt"), `${secret}\n${"x\n".repeat(40_000)}`);
    const result = await executeChatToolCall(
      prepareChatToolCall("git_diff", { path: "big.txt" }, secretCtx),
      secretCtx,
    );
    expect(result.ok).toBe(true);
    expect(result.output).toContain("[redacted]");
    expect(result.output).not.toContain(secret);
    expect(result.output).toContain("[truncated]");
    expect(result.output.length).toBeLessThan(CHAT_OUTPUT_MAX_BYTES + 100);
  });
});

describe("project inspection tools", () => {
  it("summarizes project organization, artifacts, tasks, and recent runs", async () => {
    const { root, db, projectId, ctx } = await fixture();
    writeDesignFile(root, { content: "# Guide\n" });
    await saveArtifactVersion(db, {
      projectId,
      kind: "prd",
      content: { overview: "Hello" },
      source: "model",
    });
    await createTask(db, projectId, {
      id: "T-01",
      title: "Done task",
      description: "Finished",
      acceptance: ["done"],
      priority: 2,
      estimateRuns: 1,
      requirementIds: [],
      filesHint: [],
      dependsOn: [],
    });
    await updateTask(db, "T-01", { status: "done" });
    await createTask(db, projectId, {
      id: "T-02",
      title: "Backlog task",
      description: "Not started",
      acceptance: [],
      priority: 1,
      estimateRuns: 1,
      requirementIds: [],
      filesHint: [],
      dependsOn: [],
    });
    for (let index = 1; index <= 6; index += 1) {
      await createRun(db, {
        taskId: index % 2 === 1 ? "T-01" : "T-02",
        agent: "builtin",
        now: `2026-01-01T00:0${index}:00.000Z`,
      });
    }

    const result = await executeChatToolCall(prepareChatToolCall("project_summary", {}, ctx), ctx);
    expect(result.ok).toBe(true);
    const summary = JSON.parse(result.output) as {
      name: string;
      category: string;
      tags: string[];
      rootPath: string;
      hasDesignGuide: boolean;
      artifacts: Array<{ kind: string; currentVersion: number }>;
      tasksByStatus: Record<string, number>;
      recentRuns: Array<{ taskId: string; status: string; attempt: number; createdAt: string }>;
    };
    expect(summary.name).toBe("Demo");
    expect(summary.category).toBe("ai-data");
    expect(summary.tags).toEqual(["ml", "demo"]);
    expect(summary.rootPath).toBe(root);
    expect(summary.hasDesignGuide).toBe(true);
    expect(summary.artifacts).toMatchObject([{ kind: "prd", currentVersion: 1 }]);
    expect(summary.tasksByStatus).toEqual({ done: 1, backlog: 1 });
    expect(summary.recentRuns).toHaveLength(5);
    expect(summary.recentRuns[0]?.createdAt).toBe("2026-01-01T00:06:00.000Z");
  });

  it("reads the latest artifact and reports missing artifacts clearly", async () => {
    const { db, projectId, ctx } = await fixture();
    await saveArtifactVersion(db, {
      projectId,
      kind: "prd",
      content: { overview: "first" },
      source: "model",
    });
    await saveArtifactVersion(db, {
      projectId,
      kind: "prd",
      content: { overview: "second" },
      source: "user",
    });

    const found = await executeChatToolCall(
      prepareChatToolCall("read_artifact", { kind: "prd" }, ctx),
      ctx,
    );
    expect(found.ok).toBe(true);
    expect(found.output).toContain("Version 2");
    expect(found.output).toContain('"overview": "second"');

    const missing = await executeChatToolCall(
      prepareChatToolCall("read_artifact", { kind: "stack" }, ctx),
      ctx,
    );
    expect(missing.ok).toBe(false);
    expect(missing.error).toBe("No stack artifact exists for this project yet.");
  });

  it("returns task details with runs and rejects missing or foreign tasks", async () => {
    const { db, projectId, ctx } = await fixture();
    await createTask(db, projectId, {
      id: "T-01",
      title: "Build UI",
      description: "Make a screen",
      acceptance: ["renders"],
      priority: 2,
      estimateRuns: 1,
      requirementIds: [],
      filesHint: [],
      dependsOn: [],
    });
    await createRun(db, {
      taskId: "T-01",
      agent: "builtin",
      model: "openai/gpt-5",
      now: "2026-01-01T00:00:00.000Z",
    });
    const details = await executeChatToolCall(
      prepareChatToolCall("task_details", { taskId: "T-01" }, ctx),
      ctx,
    );
    expect(details.ok).toBe(true);
    const parsed = JSON.parse(details.output) as {
      task: { id: string; title: string; status: string };
      runs: Array<{ status: string; attempt: number }>;
    };
    expect(parsed.task).toMatchObject({ id: "T-01", title: "Build UI", status: "backlog" });
    expect(parsed.runs).toHaveLength(1);
    expect(parsed.runs[0]).toMatchObject({ status: "queued", attempt: 1 });

    await insertProject(db, {
      id: "prj_2",
      name: "Other",
      rootPath: tempDir("ekatools-other-"),
      baseBranch: "main",
      outputLanguage: "en",
      agentDefault: "builtin",
      modelDefault: null,
      budgetTokens: 1000,
      autoApprove: false,
    });
    await createTask(db, "prj_2", {
      id: "T-02",
      title: "Foreign",
      description: "Secret foreign task",
      acceptance: [],
      priority: 1,
      estimateRuns: 1,
      requirementIds: [],
      filesHint: [],
      dependsOn: [],
    });
    const foreign = await executeChatToolCall(
      prepareChatToolCall("task_details", { taskId: "T-02" }, ctx),
      ctx,
    );
    expect(foreign.ok).toBe(false);
    expect(foreign.error).toBe("Task T-02 was not found in this project.");
    expect(foreign.error).not.toContain("Secret foreign task");

    const missing = await executeChatToolCall(
      prepareChatToolCall("task_details", { taskId: "T-99" }, ctx),
      ctx,
    );
    expect(missing.ok).toBe(false);
    expect(missing.error).toBe("Task T-99 was not found in this project.");
  });
});
