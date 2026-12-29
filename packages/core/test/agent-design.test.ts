import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createFakeLlmClient } from "@ekatools/core";
import { afterEach, describe, expect, it } from "vitest";
import { runAgentLoop } from "../src/agent/loop";
import { createPolicy } from "../src/agent/policy";
import { createAgentTools } from "../src/agent/tools";
import { createDb, type DbHandle } from "../src/db/client";
import { runMigrations } from "../src/db/migrations";
import { insertProject, type ProjectRow } from "../src/db/repositories/projects";
import { createTask, getTaskById } from "../src/db/repositories/tasks";
import { makeGitRepo, makeTempDir, removeDir, runGit } from "./helpers";

const dirs: string[] = [];
const handles: DbHandle[] = [];

function tempDir(prefix = "ekatools-agent-design-"): string {
  const dir = makeTempDir(prefix);
  dirs.push(dir);
  return dir;
}

async function setup(): Promise<{
  handle: DbHandle;
  project: ProjectRow;
  worktree: string;
}> {
  const repo = tempDir();
  makeGitRepo(repo);
  writeFileSync(join(repo, ".gitignore"), ".ekatools/\n");
  runGit(repo, ["add", ".gitignore"]);
  runGit(repo, ["-c", "commit.gpgsign=false", "commit", "-m", "chore: ignore"]);

  const handle = createDb(join(tempDir("ekatools-agent-design-db-"), "state.db"));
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
  await createTask(handle.db, "prj_1", {
    id: "T-01",
    title: "Build a screen",
    description: "Create a.txt with content.",
    acceptance: ["a.txt exists"],
    priority: 2,
    estimateRuns: 1,
    requirementIds: [],
    filesHint: [],
    dependsOn: [],
  });
  const worktree = tempDir("ekatools-agent-design-wt-");
  mkdirSync(worktree, { recursive: true });
  runGit(repo, ["worktree", "add", worktree, "-b", "eka/T-01-build-screen", "main"]);
  return { handle, project, worktree };
}

async function promptFor(
  parts: { handle: DbHandle; project: ProjectRow; worktree: string },
  knownSecrets: string[] = [],
): Promise<string> {
  const llm = createFakeLlmClient([
    JSON.stringify({
      tool: "finish",
      input: { summary: "nothing to do", testsRun: false, risks: [] },
    }),
  ]);
  const policy = createPolicy({
    policy: {
      allow: ["bun test"],
      deny: ["sudo"],
      requireConfirmation: [],
    },
    mode: "standard",
    knownSecrets,
  });
  const task = await getTaskById(parts.handle.db, "T-01");
  if (!task) throw new Error("missing task");
  await runAgentLoop({
    db: parts.handle.db,
    project: parts.project,
    task,
    runId: "run_1",
    worktree: parts.worktree,
    llm,
    policy,
    tools: createAgentTools({ worktree: parts.worktree }),
    budget: { tokens: 200000, steps: 10 },
  });
  return llm.requests[0]?.prompt ?? "";
}

describe("agent DESIGN.md context", () => {
  afterEach(() => {
    for (const handle of handles.splice(0)) handle.close();
    for (const dir of dirs.splice(0)) removeDir(dir);
  });

  it("prefers the worktree guide over the project root guide", async () => {
    const parts = await setup();
    writeFileSync(join(parts.project.rootPath, "DESIGN.md"), "ROOT_GUIDE_MARKER");
    writeFileSync(join(parts.worktree, "DESIGN.md"), "WORKTREE_GUIDE_MARKER");
    const prompt = await promptFor(parts);
    expect(prompt).toContain("## Design guide (DESIGN.md)");
    expect(prompt).toContain("WORKTREE_GUIDE_MARKER");
    expect(prompt).not.toContain("ROOT_GUIDE_MARKER");
  });

  it("falls back to the project root guide", async () => {
    const parts = await setup();
    writeFileSync(join(parts.project.rootPath, "DESIGN.md"), "ROOT_GUIDE_MARKER");
    const prompt = await promptFor(parts);
    expect(prompt).toContain("ROOT_GUIDE_MARKER");
  });

  it("omits the section when no guide exists", async () => {
    const parts = await setup();
    const prompt = await promptFor(parts);
    expect(prompt).not.toContain("## Design guide (DESIGN.md)");
  });

  it("redacts known secrets and caps oversized guides", async () => {
    const parts = await setup();
    const secret = "super-secret-token-123";
    writeFileSync(join(parts.worktree, "DESIGN.md"), `${"A".repeat(13_000)}TAIL_MARKER ${secret}`);
    const prompt = await promptFor(parts, [secret]);
    expect(prompt).not.toContain("TAIL_MARKER");
    expect(prompt).not.toContain(secret);
    expect(prompt).toContain("## Design guide (DESIGN.md)");
  });
});
