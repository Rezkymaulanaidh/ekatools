import { EkaError, type TaskArtifact } from "@ekatools/shared";
import { describe, expect, it } from "vitest";
import { taskGraphMermaid, topologicalOrder, validateTaskGraph } from "../../src/planning/graph";

function task(
  id: string,
  dependsOn: string[] = [],
  requirementIds: string[] = ["R-01"],
  title = `Task ${id}`,
): TaskArtifact {
  return {
    id,
    title,
    description: `Do ${id}`,
    dependsOn,
    requirementIds,
    acceptance: ["Works"],
    filesHint: [],
    priority: 2,
    estimateRuns: 1,
  };
}

describe("validateTaskGraph", () => {
  it("accepts a valid acyclic graph covering all requirements", () => {
    const issues = validateTaskGraph(
      [task("T-01", [], ["R-01"]), task("T-02", ["T-01"], ["R-02"])],
      ["R-01", "R-02"],
    );
    expect(issues).toEqual([]);
  });

  it("reports duplicate task ids", () => {
    const issues = validateTaskGraph(
      [task("T-01", [], ["R-01"]), task("T-01", [], ["R-01"])],
      ["R-01"],
    );
    expect(issues.some((issue) => issue.code === "duplicate_id" && issue.taskId === "T-01")).toBe(
      true,
    );
  });

  it("reports self dependencies", () => {
    const issues = validateTaskGraph([task("T-01", ["T-01"])], ["R-01"]);
    expect(
      issues.some((issue) => issue.code === "self_dependency" && issue.taskId === "T-01"),
    ).toBe(true);
  });

  it("reports unknown dependencies", () => {
    const issues = validateTaskGraph([task("T-01", ["T-99"])], ["R-01"]);
    expect(
      issues.some((issue) => issue.code === "unknown_dependency" && issue.taskId === "T-01"),
    ).toBe(true);
  });

  it("reports cycles with a path message", () => {
    const issues = validateTaskGraph([task("T-01", ["T-02"]), task("T-02", ["T-01"])], ["R-01"]);
    const cycle = issues.find((issue) => issue.code === "cycle");
    expect(cycle).toBeDefined();
    expect(cycle?.message).toContain("T-01");
    expect(cycle?.message).toContain("T-02");
  });

  it("reports unknown requirements and uncovered requirements", () => {
    const issues = validateTaskGraph([task("T-01", [], ["R-01", "R-99"])], ["R-01", "R-02"]);
    expect(
      issues.some(
        (issue) =>
          issue.code === "unknown_requirement" &&
          issue.taskId === "T-01" &&
          issue.requirementId === "R-99",
      ),
    ).toBe(true);
    expect(
      issues.some(
        (issue) => issue.code === "uncovered_requirement" && issue.requirementId === "R-02",
      ),
    ).toBe(true);
  });
});

describe("topologicalOrder", () => {
  it("orders deterministically by smallest ready id", () => {
    const order = topologicalOrder([
      { id: "T-03", dependsOn: ["T-01"] },
      { id: "T-02", dependsOn: [] },
      { id: "T-01", dependsOn: [] },
    ]);
    expect(order).toEqual(["T-01", "T-02", "T-03"]);
  });

  it("selects the lexicographically smallest ready task first", () => {
    expect(
      topologicalOrder([
        { id: "T-02", dependsOn: [] },
        { id: "T-01", dependsOn: [] },
      ]),
    ).toEqual(["T-01", "T-02"]);
  });

  it("throws VALIDATION_ERROR for cycles", () => {
    let caught: unknown;
    try {
      topologicalOrder([
        { id: "T-01", dependsOn: ["T-02"] },
        { id: "T-02", dependsOn: ["T-01"] },
      ]);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EkaError);
    expect((caught as EkaError).code).toBe("VALIDATION_ERROR");
    expect((caught as EkaError).message).toBe("Task graph contains a cycle");
  });
});

describe("taskGraphMermaid", () => {
  it("renders sanitized nodes, escaped titles and dependency edges", () => {
    const mermaid = taskGraphMermaid([
      task("T-01", [], ["R-01"], 'Hello "world"'),
      task("T-03", ["T-01"], ["R-01"], "Third\nLine"),
    ]);
    expect(mermaid).toContain("flowchart TD");
    expect(mermaid).toContain('T_01["T-01: Hello \\"world\\""]');
    expect(mermaid).toContain('T_03["T-03: Third Line"]');
    expect(mermaid).toContain("T_03 --> T_01");
  });

  it("renders nodes without edges when there are no dependencies", () => {
    const mermaid = taskGraphMermaid([task("T-01")]);
    expect(mermaid).toBe('flowchart TD\n  T_01["T-01: Task T-01"]');
  });
});
