import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ArtifactDto,
  EkaError,
  type PrdArtifact,
  type StackArtifact,
  type TaskArtifact,
  type TasksArtifact,
} from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  getArtifactByKind,
  getArtifactVersion,
  listArtifactVersions,
  saveArtifactVersion,
} from "../../src/db/repositories/artifacts";
import { updateTask } from "../../src/db/repositories/tasks";
import { createFakeLlmClient } from "../../src/llm/fake";
import type { LlmClientFactory } from "../../src/llm/types";
import { estimateCostUsd } from "../../src/llm/usage";
import { planProject, regenerateArtifact, updateArtifactContent } from "../../src/planning/service";
import { openProject } from "../../src/projects/config";
import { initProject } from "../../src/projects/init";
import { PromptValidationError } from "../../src/prompts/engine";

const TEST_KEY = "sk-test-0123456789";
const dirs: string[] = [];

function tempDir(prefix = "ekatools-service-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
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
    {
      id: "R-03",
      statement: "Export invoices",
      acceptance: ["User can export a PDF"],
      priority: 3,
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
    {
      id: "T-03",
      title: "Export invoices",
      description: "Build PDF export.",
      dependsOn: ["T-02"],
      requirementIds: ["R-03"],
      acceptance: ["Can export PDF"],
      filesHint: [],
      priority: 3,
      estimateRuns: 1,
    },
  ],
};

function validResponses(): string[] {
  return [JSON.stringify(prdContent), JSON.stringify(stackContent), JSON.stringify(tasksContent)];
}

async function initTestProject(idea: string | null = "Create invoices for freelancers") {
  const dir = tempDir();
  const home = tempDir();
  await initProject({
    rootPath: dir,
    name: "Invoice App",
    ...(idea === null ? {} : { idea }),
    outputLanguage: "en",
  });
  return { dir, home };
}

async function plannedProject() {
  const { dir, home } = await initTestProject();
  const fake = createFakeLlmClient(validResponses());
  const llmFactory: LlmClientFactory = () => fake;
  const result = await planProject({
    projectRoot: dir,
    env: { OPENAI_API_KEY: TEST_KEY },
    homeDir: home,
    llmFactory,
  });
  return { dir, home, fake, result };
}

function asPrd(artifact: ArtifactDto): PrdArtifact {
  return artifact.content as PrdArtifact;
}

function asStack(artifact: ArtifactDto): StackArtifact {
  return artifact.content as StackArtifact;
}

function asTasks(artifact: ArtifactDto): TasksArtifact {
  return artifact.content as TasksArtifact;
}

function errorDetailsRecord(error: EkaError): Record<string, unknown> {
  const details = error.details;
  return typeof details === "object" && details !== null && !Array.isArray(details)
    ? (details as Record<string, unknown>)
    : {};
}

async function withOpenProject<T>(
  dir: string,
  fn: (db: Parameters<typeof listArtifactVersions>[0], projectId: string) => Promise<T>,
): Promise<T> {
  const opened = openProject(dir);
  try {
    return await fn(opened.dbHandle.db, opened.project.id);
  } finally {
    opened.dbHandle.close();
  }
}

describe("planProject", () => {
  it("generates prd, stack and tasks, persists task rows and computes usage", async () => {
    const { dir, home } = await initTestProject();
    const fake = createFakeLlmClient(validResponses());
    const progress: string[] = [];
    const result = await planProject({
      projectRoot: dir,
      env: { OPENAI_API_KEY: TEST_KEY },
      homeDir: home,
      llmFactory: () => fake,
      onProgress: (stage) => progress.push(stage),
    });

    expect(result.generated).toBe(true);
    expect(result.model).toBe("openai/gpt-4.1");
    expect(progress).toEqual(["prd", "stack", "tasks"]);
    expect(fake.requests).toHaveLength(3);

    expect(result.artifacts.prd.currentVersion).toBe(1);
    expect(result.artifacts.stack.currentVersion).toBe(1);
    expect(result.artifacts.tasks.currentVersion).toBe(1);
    expect(asPrd(result.artifacts.prd)).toEqual({ ...prdContent, version: 1 });
    expect(asStack(result.artifacts.stack)).toEqual({ ...stackContent, version: 1 });
    expect(asTasks(result.artifacts.tasks)).toEqual({ ...tasksContent, version: 1 });

    expect(result.tasks).toHaveLength(3);
    expect(result.tasks.map((task) => task.id)).toEqual(["T-01", "T-02", "T-03"]);
    expect(result.tasks.find((task) => task.id === "T-02")?.dependsOn).toEqual(["T-01"]);
    expect(result.tasks.find((task) => task.id === "T-03")?.dependsOn).toEqual(["T-02"]);
    expect(result.tasks.every((task) => task.status === "backlog" && !task.stale)).toBe(true);
    expect(result.topologicalOrder).toEqual(["T-01", "T-02", "T-03"]);
    expect(result.staleTaskIds).toEqual([]);

    expect(result.usage).toEqual({
      promptTokens: 30,
      outputTokens: 30,
      costUsd: estimateCostUsd("openai/gpt-4.1", 30, 30),
      calls: 3,
    });
  });

  it("returns existing artifacts without calling the model when not regenerating", async () => {
    const { dir, home, result: first } = await plannedProject();
    const fake = createFakeLlmClient([]);
    const result = await planProject({
      projectRoot: dir,
      env: { OPENAI_API_KEY: TEST_KEY },
      homeDir: home,
      llmFactory: () => fake,
    });

    expect(result.generated).toBe(false);
    expect(fake.requests).toHaveLength(0);
    expect(result.usage).toEqual({ promptTokens: 0, outputTokens: 0, costUsd: 0, calls: 0 });
    expect(result.artifacts.prd.currentVersion).toBe(1);
    expect(result.artifacts.stack.currentVersion).toBe(1);
    expect(result.artifacts.tasks.currentVersion).toBe(1);
    expect(result.artifacts.prd.id).toBe(first.artifacts.prd.id);
    expect(result.tasks).toHaveLength(3);
    expect(result.topologicalOrder).toEqual(["T-01", "T-02", "T-03"]);
    expect(result.staleTaskIds).toEqual([]);
  });

  it("regenerates all artifacts when regenerate is true", async () => {
    const { dir, home } = await plannedProject();
    const newTasks: TasksArtifact = {
      ...tasksContent,
      tasks: tasksContent.tasks.map((task) =>
        task.id === "T-01" ? { ...task, title: "Create invoice v2" } : task,
      ),
    };
    const fake = createFakeLlmClient([
      JSON.stringify({ ...prdContent, problem: "Updated problem" }),
      JSON.stringify(stackContent),
      JSON.stringify(newTasks),
    ]);
    const result = await planProject({
      projectRoot: dir,
      regenerate: true,
      env: { OPENAI_API_KEY: TEST_KEY },
      homeDir: home,
      llmFactory: () => fake,
    });

    expect(result.generated).toBe(true);
    expect(fake.requests).toHaveLength(3);
    expect(result.artifacts.prd.currentVersion).toBe(2);
    expect(result.artifacts.stack.currentVersion).toBe(2);
    expect(result.artifacts.tasks.currentVersion).toBe(2);
    expect(asPrd(result.artifacts.prd)).toMatchObject({ version: 2, problem: "Updated problem" });
    expect(result.tasks.find((task) => task.id === "T-01")?.title).toBe("Create invoice v2");
    expect(result.usage.calls).toBe(3);
  });

  it("persists raw output and throws PLAN_PROMPT_INVALID after repeated invalid PRD", async () => {
    const { dir, home } = await initTestProject();
    const fake = createFakeLlmClient(["not json 1", "not json 2", "not json 3"]);
    let caught: unknown;
    try {
      await planProject({
        projectRoot: dir,
        env: { OPENAI_API_KEY: TEST_KEY },
        homeDir: home,
        llmFactory: () => fake,
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(PromptValidationError);
    const error = caught as PromptValidationError;
    expect(error.code).toBe("PLAN_PROMPT_INVALID");
    expect(error.raw).toBe("not json 3");
    expect(error.issues.length).toBeGreaterThan(0);
    expect(error.issues[0]).toContain("Output is not valid JSON");
    expect(error.usage.calls).toBe(3);
    expect(error.attempts).toBe(3);

    const details = errorDetailsRecord(error);
    expect(typeof details.rawPath).toBe("string");
    const rawPath = details.rawPath as string;
    expect(rawPath).toContain(join(".ekatools", "artifacts", "raw"));
    expect(existsSync(rawPath)).toBe(true);
    expect(readFileSync(rawPath, "utf8")).toBe("not json 3");
    expect(
      readdirSync(join(dir, ".ekatools", "artifacts", "raw")).some((name) =>
        name.startsWith("prd-"),
      ),
    ).toBe(true);

    const prd = await withOpenProject(dir, (db, projectId) =>
      getArtifactByKind(db, projectId, "prd"),
    );
    expect(prd).toBeUndefined();
  });

  it("repairs invalid PRD output once and completes planning", async () => {
    const { dir, home } = await initTestProject();
    const fake = createFakeLlmClient(["not json", ...validResponses()]);
    const result = await planProject({
      projectRoot: dir,
      env: { OPENAI_API_KEY: TEST_KEY },
      homeDir: home,
      llmFactory: () => fake,
    });

    expect(result.generated).toBe(true);
    expect(fake.requests).toHaveLength(4);
    expect(fake.requests[1]?.temperature).toBe(0);
    expect(result.usage.calls).toBe(4);
    expect(result.artifacts.prd.currentVersion).toBe(1);
  });

  it("generates only missing artifacts without touching existing ones", async () => {
    const { dir, home } = await initTestProject();
    await withOpenProject(dir, async (db, projectId) => {
      await saveArtifactVersion(db, {
        projectId,
        kind: "prd",
        content: prdContent,
        source: "model",
        model: "openai/gpt-4.1",
      });
    });
    const fake = createFakeLlmClient([JSON.stringify(stackContent), JSON.stringify(tasksContent)]);
    const result = await planProject({
      projectRoot: dir,
      env: { OPENAI_API_KEY: TEST_KEY },
      homeDir: home,
      llmFactory: () => fake,
    });

    expect(result.generated).toBe(true);
    expect(fake.requests).toHaveLength(2);
    expect(result.artifacts.prd.currentVersion).toBe(1);
    expect(result.artifacts.stack.currentVersion).toBe(1);
    expect(result.artifacts.tasks.currentVersion).toBe(1);
    expect(result.topologicalOrder).toEqual(["T-01", "T-02", "T-03"]);
  });

  it("throws VALIDATION_ERROR when no idea is available", async () => {
    const { dir, home } = await initTestProject(null);
    const fake = createFakeLlmClient([]);
    let caught: unknown;
    try {
      await planProject({
        projectRoot: dir,
        env: { OPENAI_API_KEY: TEST_KEY },
        homeDir: home,
        llmFactory: () => fake,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EkaError);
    const error = caught as EkaError;
    expect(error.code).toBe("VALIDATION_ERROR");
    expect(error.message).toContain("No idea provided");
    expect(fake.requests).toHaveLength(0);
  });

  it("throws NOT_FOUND for an uninitialized project", async () => {
    const dir = tempDir();
    const home = tempDir();
    const fake = createFakeLlmClient([]);
    let caught: unknown;
    try {
      await planProject({
        projectRoot: dir,
        env: { OPENAI_API_KEY: TEST_KEY },
        homeDir: home,
        llmFactory: () => fake,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EkaError);
    expect((caught as EkaError).code).toBe("NOT_FOUND");
    expect(fake.requests).toHaveLength(0);
  });
});

describe("updateArtifactContent", () => {
  it("marks tasks referencing changed requirements stale and keeps prior versions", async () => {
    const { dir, result } = await plannedProject();
    const originalPrd = asPrd(result.artifacts.prd);
    const editedPrd: PrdArtifact = {
      ...originalPrd,
      requirements: originalPrd.requirements.map((requirement) =>
        requirement.id === "R-03"
          ? {
              ...requirement,
              statement: "Export invoices as PDF and CSV",
              acceptance: ["User can export PDF and CSV"],
            }
          : requirement,
      ),
    };

    const updated = await updateArtifactContent(dir, "prd", editedPrd);
    expect(updated.artifact.currentVersion).toBe(2);
    expect(asPrd(updated.artifact).version).toBe(2);
    expect(updated.staleTaskIds).toEqual(["T-03"]);
    expect(updated.tasks?.find((task) => task.id === "T-03")?.stale).toBe(true);
    expect(updated.tasks?.find((task) => task.id === "T-01")?.stale).toBe(false);

    await withOpenProject(dir, async (db) => {
      const v1 = await getArtifactVersion(db, updated.artifact.id, 1);
      expect(v1).toBeDefined();
      const v1Prd = v1?.content as PrdArtifact;
      expect(v1Prd.requirements.find((requirement) => requirement.id === "R-03")?.statement).toBe(
        "Export invoices",
      );
      const versions = await listArtifactVersions(db, updated.artifact.id);
      expect(versions.map((meta) => meta.version)).toEqual([2, 1]);
      expect(versions[0]?.source).toBe("user");
    });

    const addedPrd: PrdArtifact = {
      ...asPrd(updated.artifact),
      requirements: [
        ...asPrd(updated.artifact).requirements,
        { id: "R-04", statement: "Sync invoices", acceptance: ["Invoices sync"], priority: 2 },
      ],
    };
    const withAdded = await updateArtifactContent(dir, "prd", addedPrd);
    expect(withAdded.artifact.currentVersion).toBe(3);
    expect(withAdded.staleTaskIds).toEqual(["T-01", "T-02", "T-03"]);
    expect(withAdded.tasks?.every((task) => task.stale)).toBe(true);
  });

  it("marks all tasks stale when the stack is updated", async () => {
    const { dir, result } = await plannedProject();
    const originalStack = asStack(result.artifacts.stack);
    const updated = await updateArtifactContent(dir, "stack", {
      ...originalStack,
      risks: [...originalStack.risks, "New risk"],
    });
    expect(updated.artifact.currentVersion).toBe(2);
    expect(asStack(updated.artifact).version).toBe(2);
    expect(updated.staleTaskIds).toEqual(["T-01", "T-02", "T-03"]);
    expect(updated.tasks?.every((task) => task.stale)).toBe(true);
  });

  it("replaces tasks from a valid tasks edit, preserving status and clearing stale", async () => {
    const { dir, result } = await plannedProject();
    const prd = asPrd(result.artifacts.prd);
    await updateArtifactContent(dir, "prd", {
      ...prd,
      requirements: prd.requirements.map((requirement) =>
        requirement.id === "R-03" ? { ...requirement, statement: "Export PDF v2" } : requirement,
      ),
    });
    await withOpenProject(dir, async (db) => {
      await updateTask(db, "T-01", { status: "ready" });
    });

    const tasks = asTasks(result.artifacts.tasks);
    const editedTasks: TasksArtifact = {
      ...tasks,
      tasks: tasks.tasks.map((task) =>
        task.id === "T-02" ? { ...task, title: "Track status v2" } : task,
      ),
    };
    const updated = await updateArtifactContent(dir, "tasks", editedTasks);
    expect(updated.artifact.currentVersion).toBe(2);
    expect(asTasks(updated.artifact).version).toBe(2);
    expect(updated.staleTaskIds).toEqual([]);
    expect(updated.tasks?.find((task) => task.id === "T-02")?.title).toBe("Track status v2");
    expect(updated.tasks?.find((task) => task.id === "T-01")?.status).toBe("ready");
    expect(updated.tasks?.every((task) => task.stale)).toBe(false);
  });

  it("rejects invalid content and invalid task graphs without saving a version", async () => {
    const { dir, result } = await plannedProject();
    const expectValidationError = async (promise: Promise<unknown>) => {
      let caught: unknown;
      try {
        await promise;
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(EkaError);
      expect((caught as EkaError).code).toBe("VALIDATION_ERROR");
      return caught as EkaError;
    };

    await expectValidationError(updateArtifactContent(dir, "prd", { bogus: true }));

    const tasks = asTasks(result.artifacts.tasks);
    const cycleTasks: TasksArtifact = {
      ...tasks,
      tasks: tasks.tasks.map((task) => {
        if (task.id === "T-02") return { ...task, dependsOn: ["T-03"] };
        if (task.id === "T-03") return { ...task, dependsOn: ["T-02"] };
        return task;
      }),
    };
    const cycleError = await expectValidationError(updateArtifactContent(dir, "tasks", cycleTasks));
    const cycleIssues = errorDetailsRecord(cycleError).issues as string[] | undefined;
    expect(cycleIssues?.some((issue) => issue.toLowerCase().includes("cycle"))).toBe(true);

    const unknownReqTasks: TasksArtifact = {
      ...tasks,
      tasks: tasks.tasks.map((task) =>
        task.id === "T-01" ? { ...task, requirementIds: ["R-99"] } : task,
      ),
    };
    await expectValidationError(updateArtifactContent(dir, "tasks", unknownReqTasks));

    const uncoveredTasks: TasksArtifact = {
      ...tasks,
      tasks: tasks.tasks.map((task) =>
        task.id === "T-03" ? { ...task, requirementIds: ["R-01"] } : task,
      ),
    };
    await expectValidationError(updateArtifactContent(dir, "tasks", uncoveredTasks));

    await withOpenProject(dir, async (db) => {
      const artifact = await getArtifactByKind(db, result.artifacts.tasks.projectId, "tasks");
      expect(artifact?.currentVersion).toBe(1);
      const versions = await listArtifactVersions(db, result.artifacts.tasks.id);
      expect(versions).toHaveLength(1);
      const prdArtifact = await getArtifactByKind(db, result.artifacts.prd.projectId, "prd");
      expect(prdArtifact?.currentVersion).toBe(1);
    });
  });
});

describe("regenerateArtifact", () => {
  it("regenerates tasks as a new version preserving statuses", async () => {
    const { dir, home, result } = await plannedProject();
    await withOpenProject(dir, async (db) => {
      await updateTask(db, "T-01", { status: "ready" });
    });
    const newTasks: TasksArtifact = {
      ...tasksContent,
      tasks: tasksContent.tasks.map((task) =>
        task.id === "T-02" ? { ...task, title: "Track status (regen)" } : task,
      ),
    };
    const fake = createFakeLlmClient([JSON.stringify(newTasks)]);
    const updated = await regenerateArtifact(dir, "tasks", {
      env: { OPENAI_API_KEY: TEST_KEY },
      homeDir: home,
      llmFactory: () => fake,
    });

    expect(updated.artifact.currentVersion).toBe(2);
    expect(asTasks(updated.artifact).version).toBe(2);
    expect(updated.tasks?.find((task) => task.id === "T-02")?.title).toBe("Track status (regen)");
    expect(updated.tasks?.find((task) => task.id === "T-01")?.status).toBe("ready");
    expect(updated.staleTaskIds).toEqual([]);
    expect(fake.requests).toHaveLength(1);
    await withOpenProject(dir, async (db) => {
      const versions = await listArtifactVersions(db, result.artifacts.tasks.id);
      expect(versions.map((meta) => meta.version)).toEqual([2, 1]);
      expect(versions[0]?.source).toBe("model");
      expect(versions[0]?.model).toBe("openai/gpt-4.1");
      expect(typeof versions[0]?.promptHash).toBe("string");
    });
  });

  it("regenerates the PRD and marks affected tasks stale", async () => {
    const { dir, home } = await plannedProject();
    const updatedPrd: PrdArtifact = {
      ...prdContent,
      requirements: prdContent.requirements.map((requirement) =>
        requirement.id === "R-02"
          ? { ...requirement, statement: "Track status with history" }
          : requirement,
      ),
    };
    const fake = createFakeLlmClient([JSON.stringify(updatedPrd)]);
    const updated = await regenerateArtifact(dir, "prd", {
      env: { OPENAI_API_KEY: TEST_KEY },
      homeDir: home,
      llmFactory: () => fake,
    });
    expect(updated.artifact.currentVersion).toBe(2);
    expect(updated.staleTaskIds).toEqual(["T-02"]);
    expect(updated.tasks?.find((task) => task.id === "T-02")?.stale).toBe(true);
    expect(fake.requests).toHaveLength(1);
  });
});

export type { TaskArtifact };
