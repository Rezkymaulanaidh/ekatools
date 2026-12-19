import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  initProject,
  openProject,
  replaceTasksForProject,
  saveArtifactVersion,
} from "@ekatools/core";
import type { PrdArtifact, StackArtifact, TasksArtifact } from "@ekatools/shared";

export const TEST_KEY = "sk-test-0123456789";

export const prdContent: PrdArtifact = {
  version: 1,
  problem: "Freelancers need simple invoicing",
  users: [{ persona: "Freelancer", needs: ["Create invoices quickly"] }],
  jobs: [{ id: "J-01", statement: "Create and track invoices" }],
  requirements: [
    {
      id: "R-01",
      statement: "Create invoices",
      acceptance: ["User can create an invoice"],
      priority: 1,
    },
    {
      id: "R-02",
      statement: "Track invoice status",
      acceptance: ["User can mark an invoice paid"],
      priority: 2,
    },
  ],
  non_goals: [],
  open_questions: [],
};

export const stackContent: StackArtifact = {
  version: 1,
  primary: {
    runtime: "Bun",
    framework: "Hono",
    ui: "React",
    db: "SQLite",
    deploy: "Vercel",
  },
  rationale: [{ choice: "Bun", why: "Fast startup" }],
  alternatives: [{ choice: "Node.js", why_not: "Slower startup" }],
  risks: ["Learning curve"],
  install: ["bun install"],
};

export const tasksContent: TasksArtifact = {
  version: 1,
  tasks: [
    {
      id: "T-01",
      title: "Create invoice",
      description: "Build invoice creation.",
      dependsOn: [],
      requirementIds: ["R-01"],
      acceptance: ["Can create an invoice"],
      filesHint: ["src/invoice.ts"],
      priority: 1,
      estimateRuns: 1,
    },
    {
      id: "T-02",
      title: "Track status",
      description: "Build status tracking.",
      dependsOn: ["T-01"],
      requirementIds: ["R-02"],
      acceptance: ["Can mark invoice paid"],
      filesHint: [],
      priority: 2,
      estimateRuns: 1,
    },
  ],
};

export function validPlanResponses(): string[] {
  return [JSON.stringify(prdContent), JSON.stringify(stackContent), JSON.stringify(tasksContent)];
}

export async function seedProject(
  opts: { idea?: string | null; prd?: PrdArtifact; tasks?: TasksArtifact } = {},
): Promise<{
  dir: string;
  homeDir: string;
  projectId: string;
}> {
  const dir = mkdtempSync(join(tmpdir(), "ekatools-cli-seed-"));
  const homeDir = mkdtempSync(join(tmpdir(), "ekatools-cli-home-"));
  const init = await initProject({
    rootPath: dir,
    name: "Invoice App",
    ...(opts.idea === null ? {} : { idea: opts.idea ?? "Create invoices for freelancers" }),
    outputLanguage: "en",
  });
  const opened = openProject(dir);
  try {
    const db = opened.dbHandle.db;
    await saveArtifactVersion(db, {
      projectId: init.project.id,
      kind: "prd",
      content: opts.prd ?? prdContent,
      source: "model",
      model: "openai/gpt-4.1",
      promptHash: "hash-prd",
    });
    await saveArtifactVersion(db, {
      projectId: init.project.id,
      kind: "stack",
      content: stackContent,
      source: "model",
      model: "openai/gpt-4.1",
      promptHash: "hash-stack",
    });
    const tasks = opts.tasks ?? tasksContent;
    await saveArtifactVersion(db, {
      projectId: init.project.id,
      kind: "tasks",
      content: tasks,
      source: "model",
      model: "openai/gpt-4.1",
      promptHash: "hash-tasks",
    });
    await replaceTasksForProject(db, init.project.id, tasks.tasks);
  } finally {
    opened.dbHandle.close();
  }
  return { dir, homeDir, projectId: init.project.id };
}
