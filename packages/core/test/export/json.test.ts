import { type ArtifactDto, planExportBundleSchema, type TaskDto } from "@ekatools/shared";
import { describe, expect, it } from "vitest";
import type { ProjectRow } from "../../src/db/repositories/projects";
import { buildPlanExportBundle } from "../../src/export/json";

const prdContent = {
  version: 1,
  problem: "Manage invoices",
  users: [{ persona: "Freelancer", needs: ["Fast invoices"] }],
  jobs: [{ id: "J-01", statement: "Create invoices" }],
  requirements: [
    {
      id: "R-01",
      statement: "Create invoices",
      acceptance: ["Invoice saved"],
      priority: 1 as const,
    },
  ],
  non_goals: [],
  open_questions: [],
};

const stackContent = {
  version: 1,
  primary: { runtime: "Bun", framework: "Hono", ui: "React", db: "SQLite", deploy: "Vercel" },
  rationale: [{ choice: "Bun", why: "Fast" }],
  alternatives: [{ choice: "Node", why_not: "Slow" }],
  risks: [],
  install: ["bun install"],
};

const tasksContent = {
  version: 1,
  tasks: [
    {
      id: "T-01",
      title: "Create invoice",
      description: "Build it",
      dependsOn: [],
      requirementIds: ["R-01"],
      acceptance: ["Works"],
      filesHint: ["src/invoice.ts"],
      priority: 1 as const,
      estimateRuns: 1,
    },
    {
      id: "T-02",
      title: "Test invoice",
      description: "Test it",
      dependsOn: ["T-01"],
      requirementIds: ["R-01"],
      acceptance: ["Tests pass"],
      filesHint: [],
      priority: 2 as const,
      estimateRuns: 1,
    },
  ],
};

function artifact(kind: "prd" | "stack" | "tasks", content: unknown): ArtifactDto {
  return {
    id: `art_${kind}`,
    projectId: "prj_test",
    kind,
    currentVersion: 1,
    content,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

const project: ProjectRow = {
  id: "prj_test",
  name: "Invoice App",
  rootPath: "/secret/absolute/path",
  baseBranch: "main",
  outputLanguage: "en",
  agentDefault: "builtin",
  modelDefault: null,
  budgetTokens: 200000,
  autoApprove: false,
  archivedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function taskRow(
  id: string,
  title: string,
  dependsOn: string[],
  status: TaskDto["status"],
  stale: boolean,
): TaskDto {
  return {
    id,
    projectId: "prj_test",
    title,
    description: "d",
    acceptance: ["a"],
    status,
    priority: 1,
    estimateRuns: 1,
    requirementIds: ["R-01"],
    filesHint: [],
    dependsOn,
    branch: null,
    worktreePath: null,
    baseSha: null,
    stale,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("buildPlanExportBundle", () => {
  it("builds a schema-valid bundle without rootPath", () => {
    const taskRows = [
      taskRow("T-02", "Test invoice", ["T-01"], "ready", false),
      taskRow("T-01", "Create invoice", [], "done", true),
    ];
    const bundle = buildPlanExportBundle({
      project,
      prd: artifact("prd", prdContent),
      stack: artifact("stack", stackContent),
      tasks: artifact("tasks", tasksContent),
      taskRows,
      exportedAt: "2026-01-02T03:04:05.000Z",
    });

    expect(planExportBundleSchema.safeParse(bundle).success).toBe(true);
    expect(bundle.project).toEqual({
      id: "prj_test",
      name: "Invoice App",
      baseBranch: "main",
      outputLanguage: "en",
    });
    expect(bundle.artifacts.prd).toEqual(prdContent);
    expect(bundle.artifacts.stack).toEqual(stackContent);
    expect(bundle.artifacts.tasks).toEqual(tasksContent);
    expect(bundle.tasksGraph.order).toEqual(["T-01", "T-02"]);
    expect(bundle.tasksGraph.nodes).toEqual([
      {
        id: "T-02",
        title: "Test invoice",
        dependsOn: ["T-01"],
        requirementIds: ["R-01"],
        status: "ready",
        stale: false,
      },
      {
        id: "T-01",
        title: "Create invoice",
        dependsOn: [],
        requirementIds: ["R-01"],
        status: "done",
        stale: true,
      },
    ]);
    expect(bundle.exportedAt).toBe("2026-01-02T03:04:05.000Z");
    expect("rootPath" in bundle.project).toBe(false);
    expect(JSON.stringify(bundle)).not.toContain("/secret/absolute/path");
  });
});
