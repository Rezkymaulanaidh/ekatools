import type { PrdArtifact, TaskDto } from "@ekatools/shared";
import { describe, expect, it } from "vitest";
import { computeStaleTaskIds, diffRequirementIds } from "../../src/planning/stale";

function makePrd(overrides: Partial<PrdArtifact> = {}): PrdArtifact {
  return {
    version: 1,
    problem: "Manage invoices",
    users: [{ persona: "Freelancer", needs: ["Fast invoicing"] }],
    jobs: [{ id: "J-01", statement: "Create invoices" }],
    requirements: [
      { id: "R-01", statement: "Create invoices", acceptance: ["Saved"], priority: 1 },
      { id: "R-02", statement: "Track status", acceptance: ["Marked paid"], priority: 2 },
      { id: "R-03", statement: "Export PDF", acceptance: ["PDF downloads"], priority: 3 },
    ],
    non_goals: [],
    open_questions: [],
    ...overrides,
  };
}

function makeTask(
  id: string,
  requirementIds: string[],
  status: TaskDto["status"] = "backlog",
): TaskDto {
  const now = "2026-01-01T00:00:00.000Z";
  return {
    id,
    projectId: "prj_test",
    title: `Task ${id}`,
    description: "d",
    acceptance: ["a"],
    status,
    priority: 2,
    estimateRuns: 1,
    requirementIds,
    filesHint: [],
    dependsOn: [],
    branch: null,
    worktreePath: null,
    baseSha: null,
    stale: false,
    createdAt: now,
    updatedAt: now,
  };
}

describe("diffRequirementIds", () => {
  it("marks all requirements added when there is no previous PRD", () => {
    expect(diffRequirementIds(null, makePrd())).toEqual({
      added: ["R-01", "R-02", "R-03"],
      removed: [],
      changed: [],
    });
  });

  it("detects changed requirements with the same ID set", () => {
    const oldPrd = makePrd();
    const newPrd = makePrd({
      requirements: oldPrd.requirements.map((requirement) =>
        requirement.id === "R-03"
          ? { ...requirement, statement: "Export PDF and CSV", acceptance: ["PDF and CSV"] }
          : requirement,
      ),
    });
    expect(diffRequirementIds(oldPrd, newPrd)).toEqual({
      added: [],
      removed: [],
      changed: ["R-03"],
    });
  });

  it("detects added and removed requirements", () => {
    const oldPrd = makePrd();
    const newPrd = makePrd({
      requirements: [
        oldPrd.requirements[0] as PrdArtifact["requirements"][number],
        oldPrd.requirements[1] as PrdArtifact["requirements"][number],
        { id: "R-04", statement: "Sync", acceptance: ["Synced"], priority: 2 },
      ],
    });
    expect(diffRequirementIds(oldPrd, newPrd)).toEqual({
      added: ["R-04"],
      removed: ["R-03"],
      changed: [],
    });
  });

  it("returns empty arrays for unchanged PRDs", () => {
    const prd = makePrd();
    expect(diffRequirementIds(prd, makePrd())).toEqual({ added: [], removed: [], changed: [] });
  });
});

describe("computeStaleTaskIds", () => {
  const tasks = [
    makeTask("T-01", ["R-01"]),
    makeTask("T-02", ["R-02"]),
    makeTask("T-03", ["R-01", "R-02"]),
    makeTask("T-04", ["R-03"]),
  ];

  it("marks only tasks referencing changed requirements", () => {
    expect(computeStaleTaskIds(tasks, { added: [], removed: [], changed: ["R-03"] })).toEqual([
      "T-04",
    ]);
    expect(
      computeStaleTaskIds(tasks, { added: [], removed: [], changed: ["R-01", "R-03"] }),
    ).toEqual(["T-01", "T-03", "T-04"]);
  });

  it("marks all tasks when requirements are added or removed", () => {
    expect(computeStaleTaskIds(tasks, { added: ["R-04"], removed: [], changed: [] })).toEqual([
      "T-01",
      "T-02",
      "T-03",
      "T-04",
    ]);
    expect(computeStaleTaskIds(tasks, { added: [], removed: ["R-03"], changed: [] })).toEqual([
      "T-01",
      "T-02",
      "T-03",
      "T-04",
    ]);
  });

  it("returns no tasks for an empty change", () => {
    expect(computeStaleTaskIds(tasks, { added: [], removed: [], changed: [] })).toEqual([]);
  });
});
