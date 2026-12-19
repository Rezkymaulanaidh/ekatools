import type { PrdArtifact, StackArtifact, TaskArtifact, TasksArtifact } from "@ekatools/shared";
import { describe, expect, it } from "vitest";
import {
  renderPlanReadme,
  renderPrdMarkdown,
  renderStackMarkdown,
  renderTasksMarkdown,
} from "../../src/export/markdown";

const prd: PrdArtifact = {
  version: 1,
  problem: "Freelancers need fast invoices",
  users: [{ persona: "Freelancer", needs: ["Create invoices quickly"] }],
  jobs: [{ id: "J-01", statement: "Create and send invoices" }],
  requirements: [
    {
      id: "R-01",
      statement: "Create invoices",
      acceptance: ["User can save an invoice", "Invoice totals are correct"],
      priority: 1,
    },
  ],
  non_goals: ["Time tracking"],
  open_questions: ["Should invoices support multiple currencies?"],
};

const stack: StackArtifact = {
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
  risks: ["SQLite concurrency"],
  install: ["bun install", "bun add hono"],
};

const task: TaskArtifact = {
  id: "T-01",
  title: "Invoice creation",
  description: "Implement invoice creation.",
  dependsOn: [],
  requirementIds: ["R-01"],
  acceptance: ["Invoice can be saved"],
  filesHint: ["src/invoices.ts"],
  priority: 1,
  estimateRuns: 1,
};

const tasks: TasksArtifact = { version: 1, tasks: [task] };

describe("markdown renderers", () => {
  it("renders the PRD with users, requirements and acceptance checkboxes", () => {
    const md = renderPrdMarkdown(prd);
    expect(md).toContain("# Product Requirements Document");
    expect(md).toContain("Freelancers need fast invoices");
    expect(md).toContain("Freelancer");
    expect(md).toContain("J-01");
    expect(md).toContain("R-01");
    expect(md).toContain("Create invoices");
    expect(md).toContain("- [ ] User can save an invoice");
    expect(md).toContain("Time tracking");
    expect(md).toContain("multiple currencies");
    expect(md).not.toContain("/home/");
  });

  it("renders the stack with primary fields, rationale, alternatives, risks and install", () => {
    const md = renderStackMarkdown(stack);
    for (const expected of [
      "Bun",
      "Hono",
      "React",
      "SQLite",
      "Vercel",
      "Fast startup",
      "Node.js",
      "SQLite concurrency",
      "bun install",
      "bun add hono",
    ]) {
      expect(md).toContain(expected);
    }
    expect(md).toContain("```bash");
    expect(md).not.toContain("/home/");
  });

  it("renders tasks with checkboxes, dependencies, requirements and a mermaid graph", () => {
    const md = renderTasksMarkdown({ version: 1, tasks: [{ ...task, dependsOn: ["T-00"] }] });
    expect(md).toContain("- [ ] **T-01** Invoice creation");
    expect(md).toContain("T-00");
    expect(md).toContain("R-01");
    expect(md).toContain("- [ ] Invoice can be saved");
    expect(md).toContain("src/invoices.ts");
    expect(md).toContain("## Task graph");
    expect(md).toContain("```mermaid");
    expect(md).toContain("flowchart TD");
    expect(md).toContain("T_01");
    expect(md).toContain("T_01 --> T_00");
    expect(renderTasksMarkdown(tasks, { title: "Custom Tasks" })).toContain("# Custom Tasks");
  });

  it("renders the plan README managed block with links", () => {
    const readme = renderPlanReadme(null);
    expect(readme).toContain("<!-- >>> ekatools:plan >>> -->");
    expect(readme).toContain("<!-- <<< ekatools:plan <<< -->");
    expect(readme).toContain("[PRD](./prd.md)");
    expect(readme).toContain("[Stack](./stack.md)");
    expect(readme).toContain("[Tasks](./tasks.md)");

    const preserved = renderPlanReadme("# My Project\n\nNotes stay here.\n");
    expect(preserved).toContain("# My Project");
    expect(preserved).toContain("Notes stay here.");
    expect(preserved).toContain("[PRD](./prd.md)");
  });
});
