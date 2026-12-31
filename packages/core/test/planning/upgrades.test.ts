import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PrdArtifact, StackArtifact, TasksArtifact } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { listArtifactVersions } from "../../src/db/repositories/artifacts";
import { listTasks } from "../../src/db/repositories/tasks";
import { createFakeLlmClient } from "../../src/llm/fake";
import type { LlmClientFactory } from "../../src/llm/types";
import { planProject, updateArtifactContent } from "../../src/planning/service";
import {
  comparePlanVariants,
  computeTraceabilityMatrix,
  diffPrdVersions,
  editTaskDependencies,
  generateAdrs,
  importPlanContent,
  listAdrsForProject,
  listPlanVariantsForProject,
  mergeTasks,
  pickPlanVariant,
  savePlanVariant,
  splitTask,
  updateAdrStatusForProject,
  updateTaskTags,
} from "../../src/planning/upgrades";
import { openProject } from "../../src/projects/config";
import { initProject } from "../../src/projects/init";

const TEST_KEY = "sk-test-0123456789";
const dirs: string[] = [];

function tempDir(prefix = "ekatools-upgrades-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const prdContent: PrdArtifact = {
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

const stackContent: StackArtifact = {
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

const tasksContent: TasksArtifact = {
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

async function plannedProject() {
  const dir = tempDir();
  const home = tempDir();
  await initProject({
    rootPath: dir,
    name: "Invoice App",
    idea: "Create invoices",
    outputLanguage: "en",
  });
  const fake = createFakeLlmClient([
    JSON.stringify(prdContent),
    JSON.stringify(stackContent),
    JSON.stringify(tasksContent),
  ]);
  const llmFactory: LlmClientFactory = () => fake;
  await planProject({
    projectRoot: dir,
    env: { OPENAI_API_KEY: TEST_KEY },
    homeDir: home,
    llmFactory,
  });
  return { dir, home, opts: { env: {}, homeDir: home } };
}

describe("planning upgrades", () => {
  it("builds a traceability matrix from PRD requirements and task assignments", async () => {
    const { dir, opts } = await plannedProject();
    const matrix = await computeTraceabilityMatrix(dir, opts);
    expect(matrix.totalRequirements).toBe(2);
    expect(matrix.coveredRequirements).toBe(2);
    expect(matrix.uncoveredRequirements).toEqual([]);
    expect(matrix.tasksWithoutRequirements).toEqual([]);
    expect(matrix.requirements[0]).toMatchObject({
      requirementId: "R-01",
      taskIds: ["T-01"],
      covered: true,
    });
    expect(matrix.tasks.map((task) => task.id)).toEqual(["T-01", "T-02"]);
  });

  it("diffs PRD versions across saved artifact history", async () => {
    const { dir, opts } = await plannedProject();
    const [firstRequirement, secondRequirement] = prdContent.requirements;
    if (!firstRequirement || !secondRequirement)
      throw new Error("fixture requires two requirements");
    const nextPrd: PrdArtifact = {
      ...prdContent,
      requirements: [
        firstRequirement,
        { ...secondRequirement, statement: "Track invoice payment status" },
        {
          id: "R-03",
          statement: "Export invoices",
          acceptance: ["User can export PDF"],
          priority: 3,
        },
      ],
    };
    await updateArtifactContent(dir, "prd", nextPrd, opts);
    const diff = await diffPrdVersions(dir, { from: 1, to: 2 }, opts);
    expect(diff.fromVersion).toBe(1);
    expect(diff.toVersion).toBe(2);
    expect(diff.added).toEqual(["R-03"]);
    expect(diff.changed).toEqual(["R-02"]);
    expect(diff.removed).toEqual([]);
    expect(diff.lineChanges.added + diff.lineChanges.removed).toBeGreaterThan(0);

    const opened = openProject(dir);
    try {
      const prd = await import("../../src/db/repositories/artifacts").then((mod) =>
        mod.getArtifactByKind(opened.dbHandle.db, opened.project.id, "prd"),
      );
      expect(prd).toBeDefined();
      if (!prd) return;
      const versions = await listArtifactVersions(opened.dbHandle.db, prd.id);
      expect(versions.map((version) => version.version).sort()).toEqual([1, 2]);
    } finally {
      opened.dbHandle.close();
    }
  });

  it("imports markdown PRD and validates imported task JSON", async () => {
    const { dir, opts } = await plannedProject();
    const markdown = [
      "# Product Requirements",
      "",
      "## Requirements",
      "",
      "### R-01 Create invoices",
      "Users can create invoices.",
      "",
      "### R-02 Track status",
      "Users can track status.",
    ].join("\n");
    const prdImport = await importPlanContent(dir, markdown, { kind: "auto" }, opts);
    expect(prdImport.kind).toBe("prd");
    expect(prdImport.artifact.currentVersion).toBe(2);
    expect(prdImport.staleTaskIds).toEqual(["T-01", "T-02"]);

    const tasksJson = JSON.stringify({
      version: 1,
      tasks: [
        {
          ...tasksContent.tasks[0],
          risk: "high",
          complexity: "medium",
        },
        tasksContent.tasks[1],
      ],
    });
    const tasksImport = await importPlanContent(dir, tasksJson, { kind: "auto" }, opts);
    expect(tasksImport.kind).toBe("tasks");
    expect(tasksImport.tasks.find((task) => task.id === "T-01")).toMatchObject({
      risk: "high",
      complexity: "medium",
    });

    const stackImport = await importPlanContent(
      dir,
      JSON.stringify(stackContent),
      { kind: "auto" },
      opts,
    );
    expect(stackImport.kind).toBe("stack");
    await expect(importPlanContent(dir, "not json", { kind: "tasks" }, opts)).rejects.toMatchObject(
      { code: "VALIDATION_ERROR" },
    );
  });

  it("saves, lists, compares, and picks plan variants", async () => {
    const { dir, opts } = await plannedProject();
    const first = await savePlanVariant(dir, "baseline", { label: "Initial plan" }, opts);
    expect(first).toMatchObject({ name: "baseline", status: "draft", label: "Initial plan" });

    const [firstRequirement, ...otherRequirements] = prdContent.requirements;
    if (!firstRequirement) throw new Error("fixture requires a requirement");
    const changedPrd: PrdArtifact = {
      ...prdContent,
      requirements: [
        { ...firstRequirement, statement: "Create invoice quickly" },
        ...otherRequirements,
      ],
    };
    await updateArtifactContent(dir, "prd", changedPrd, opts);
    const changedTasks: TasksArtifact = {
      version: 1,
      tasks: [
        ...tasksContent.tasks,
        {
          id: "T-03",
          title: "Send reminder",
          description: "Remind customers.",
          dependsOn: ["T-02"],
          requirementIds: ["R-02"],
          acceptance: ["Reminder is sent"],
          filesHint: [],
          priority: 3,
          estimateRuns: 1,
        },
      ],
    };
    await updateArtifactContent(dir, "tasks", changedTasks, opts);
    await savePlanVariant(dir, "expanded", { label: "Adds reminders" }, opts);
    const listed = await listPlanVariantsForProject(dir, opts);
    expect(listed.map((variant) => variant.name)).toEqual(["baseline", "expanded"]);

    const comparison = await comparePlanVariants(dir, "baseline", "expanded", opts);
    expect(comparison.left.name).toBe("baseline");
    expect(comparison.right.name).toBe("expanded");
    expect(comparison.requirements.changed).toEqual(["R-01"]);
    expect(comparison.tasks.added).toEqual(["T-03"]);
    expect(comparison.tasks.leftCount).toBe(2);
    expect(comparison.tasks.rightCount).toBe(3);

    const picked = await pickPlanVariant(dir, "baseline", opts);
    expect(picked.variant.status).toBe("selected");
    expect(picked.tasks.map((task) => task.id)).toEqual(["T-01", "T-02"]);
    expect(picked.staleTaskIds).toEqual([]);
    const approved = await pickPlanVariant(dir, "expanded", opts);
    expect(approved.variant.status).toBe("selected");
    const afterPick = await listPlanVariantsForProject(dir, opts);
    expect(afterPick.find((variant) => variant.name === "baseline")?.status).toBe("archived");
  });

  it("splits, merges, edits dependencies, and tags tasks", async () => {
    const { dir, opts } = await plannedProject();
    const split = await splitTask(
      dir,
      "T-02",
      [{ title: "Track status API" }, { title: "Track status UI", id: "T-10" }],
      opts,
    );
    expect(split.newTaskIds).toEqual(["T-03", "T-10"]);
    expect(split.tasks.map((task) => task.id)).toEqual(["T-01", "T-03", "T-10"]);

    const merged = await mergeTasks(
      dir,
      ["T-03", "T-10"],
      { id: "T-10", title: "Track status" },
      opts,
    );
    expect(merged.mergedTaskId).toBe("T-10");
    expect(merged.removedTaskIds).toEqual(["T-03", "T-10"]);
    expect(merged.tasks.map((task) => task.id)).toEqual(["T-01", "T-10"]);
    expect(merged.tasks.find((task) => task.id === "T-10")?.dependsOn).toEqual(["T-01"]);

    const resplit = await splitTask(
      dir,
      "T-01",
      [{ title: "Create invoice model" }, { title: "Create invoice API" }],
      opts,
    );
    expect(resplit.newTaskIds).toEqual(["T-11", "T-12"]);
    const edited = await editTaskDependencies(dir, "T-11", { add: ["T-12"] }, opts);
    expect(edited.tasks.find((task) => task.id === "T-11")?.dependsOn).toEqual(["T-12"]);
    const removed = await editTaskDependencies(dir, "T-11", { remove: ["T-12"] }, opts);
    expect(removed.tasks.find((task) => task.id === "T-11")?.dependsOn).toEqual([]);

    const tagged = await updateTaskTags(dir, "T-11", { risk: "high", complexity: "low" }, opts);
    expect(tagged.task).toMatchObject({ risk: "high", complexity: "low" });
    const cleared = await updateTaskTags(dir, "T-11", { risk: null }, opts);
    expect(cleared.task).toMatchObject({ risk: null, complexity: "low" });
    expect(cleared.tasks.find((task) => task.id === "T-11")?.risk ?? null).toBeNull();

    const opened = openProject(dir);
    try {
      const tasks = await listTasks(opened.dbHandle.db, opened.project.id);
      expect(tasks.find((task) => task.id === "T-11")?.risk).toBeNull();
    } finally {
      opened.dbHandle.close();
    }
  });

  it("generates ADRs from stack rationale and updates their status", async () => {
    const { dir, opts } = await plannedProject();
    const generated = await generateAdrs(dir, {}, opts);
    expect(generated).toHaveLength(1);
    expect(generated[0]).toMatchObject({
      title: "Adopt Bun",
      decision: "Bun: Fast startup",
      status: "proposed",
      consequences: "Learning curve",
    });
    const adrs = await listAdrsForProject(dir, opts);
    expect(adrs).toHaveLength(1);
    const generatedId = generated[0]?.id ?? "";
    const updated = await updateAdrStatusForProject(dir, generatedId, "accepted", opts);
    expect(updated?.status).toBe("accepted");

    const manual = await generateAdrs(
      dir,
      {
        title: "Use SQLite",
        decision: "Keep local storage in SQLite",
        context: "Local-first requirement",
        status: "accepted",
      },
      opts,
    );
    expect(manual[0]).toMatchObject({
      title: "Use SQLite",
      status: "accepted",
      context: "Local-first requirement",
    });
    await expect(
      updateAdrStatusForProject(dir, "adr_missing", "rejected", opts),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});
