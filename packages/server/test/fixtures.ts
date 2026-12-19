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

export function validPlanResponses(): string[] {
  return [JSON.stringify(prdContent), JSON.stringify(stackContent), JSON.stringify(tasksContent)];
}

export const singleTaskPrd: PrdArtifact = {
  version: 1,
  problem: "Freelancers need simple invoicing",
  users: [{ persona: "Freelancer", needs: ["Create invoices quickly"] }],
  jobs: [{ id: "J-01", statement: "Create invoices" }],
  requirements: [
    {
      id: "R-01",
      statement: "Create invoices",
      acceptance: ["User can create an invoice"],
      priority: 1,
    },
  ],
  non_goals: [],
  open_questions: [],
};

export const singleTaskTasks: TasksArtifact = {
  version: 1,
  tasks: [
    {
      id: "T-01",
      title: "Create invoice",
      description: "Build invoice creation.",
      dependsOn: [],
      requirementIds: ["R-01"],
      acceptance: ["Can create an invoice"],
      filesHint: [],
      priority: 1,
      estimateRuns: 1,
    },
  ],
};

export function singleTaskResponses(): string[] {
  return [
    JSON.stringify(singleTaskPrd),
    JSON.stringify(stackContent),
    JSON.stringify(singleTaskTasks),
  ];
}
