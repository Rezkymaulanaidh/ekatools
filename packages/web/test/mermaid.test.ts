import { describe, expect, it } from "vitest";
import { escapeMermaidLabel, taskIdToMermaidId, tasksToMermaid } from "../src/lib/mermaid";

describe("taskIdToMermaidId", () => {
  it("replaces non-alphanumeric characters with underscores", () => {
    expect(taskIdToMermaidId("T-01")).toBe("T_01");
    expect(taskIdToMermaidId("T 01/a")).toBe("T_01_a");
  });

  it("prefixes ids that start with a digit", () => {
    expect(taskIdToMermaidId("1-task")).toBe("T_1_task");
  });

  it("preserves existing alphanumeric and underscore characters", () => {
    expect(taskIdToMermaidId("Task_07")).toBe("Task_07");
  });

  it("returns a safe fallback for empty ids", () => {
    expect(taskIdToMermaidId("")).toBe("T_");
  });
});

describe("escapeMermaidLabel", () => {
  it("collapses newlines and escapes double quotes", () => {
    expect(escapeMermaidLabel('first line\nsecond "quoted" line')).toBe(
      "first line second #quot;quoted#quot; line",
    );
  });

  it("limits labels to 120 characters", () => {
    const escaped = escapeMermaidLabel("a".repeat(200));
    expect(escaped).toHaveLength(120);
  });
});

describe("tasksToMermaid", () => {
  it("renders the empty state exactly", () => {
    expect(tasksToMermaid([])).toBe('flowchart TD\n  EMPTY["No tasks"]');
  });

  it("renders sorted nodes and dependency edges deterministically", () => {
    const tasks = [
      { id: "T-03", title: 'Ship "beta"', dependsOn: ["T-02", "T-01"] },
      { id: "T-01", title: "Setup", dependsOn: [] },
      { id: "T-02", title: "Build\ntasks", dependsOn: ["T-01"] },
    ];
    const diagram = tasksToMermaid(tasks);
    expect(diagram).toBe(
      [
        "flowchart TD",
        '  T_01["T-01: Setup"]',
        '  T_02["T-02: Build tasks"]',
        '  T_03["T-03: Ship #quot;beta#quot;"]',
        "  T_02 --> T_01",
        "  T_03 --> T_01",
        "  T_03 --> T_02",
      ].join("\n"),
    );
    expect(tasksToMermaid([...tasks].reverse())).toBe(diagram);
  });
});
