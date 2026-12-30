import { describe, expect, it } from "vitest";
import { createProjectRequestSchema, planRequestSchema } from "../src/schemas/api";
import {
  artifactKindSchema,
  prdSchema,
  stackSchema,
  tasksArtifactSchema,
  validateArtifactContent,
} from "../src/schemas/artifacts";
import { idPatterns, modelStringSchema } from "../src/schemas/common";
import { planExportBundleSchema } from "../src/schemas/export";
import { defaultProjectConfig, projectConfigSchema } from "../src/schemas/project";

const prdRequirement = {
  id: "R-01",
  statement: "Create an invoice with client, line items, and tax.",
  acceptance: ["Line items can be added, edited, deleted", "Totals update immediately"],
  priority: 1,
};

const validPrd = {
  version: 1,
  problem: "Freelancers lose time rebuilding invoices in spreadsheets.",
  users: [{ persona: "Solo freelancer", needs: ["fast invoicing", "tax handling"] }],
  jobs: [{ id: "J-01", statement: "Create an invoice in under two minutes." }],
  requirements: [prdRequirement],
  non_goals: ["Multi-currency in v1"],
  open_questions: ["Which tax jurisdictions are required first?"],
};

const validStack = {
  version: 1,
  primary: {
    runtime: "bun@1.5",
    framework: "hono@5",
    ui: "react@18 + vite@5",
    db: "sqlite (bun:sqlite)",
    deploy: "vercel",
  },
  rationale: [{ choice: "bun", why: "single runtime for CLI, server, and tests" }],
  alternatives: [{ choice: "node@22", why_not: "extra native dependency for sqlite" }],
  risks: ["Bun support on some CI images"],
  install: ["bun add hono react react-dom"],
};

const validTask = {
  id: "T-01",
  title: "Set up project",
  description: "Scaffold the app.",
  dependsOn: [],
  requirementIds: ["R-01"],
  acceptance: ["App boots"],
  filesHint: ["src/index.ts"],
  priority: 2,
  estimateRuns: 1,
};

const validBundle = {
  schemaVersion: 1,
  project: { id: "prj_1", name: "Demo", baseBranch: "main", outputLanguage: "en" },
  artifacts: { prd: validPrd, stack: validStack, tasks: { version: 1, tasks: [validTask] } },
  tasksGraph: {
    order: ["T-01"],
    nodes: [
      {
        id: "T-01",
        title: "Set up project",
        dependsOn: [],
        requirementIds: ["R-01"],
        status: "backlog",
        stale: false,
      },
    ],
  },
  exportedAt: "2026-12-19T00:00:00.000Z",
};

describe("prdSchema", () => {
  it("accepts a valid PRD", () => {
    expect(prdSchema.safeParse(validPrd).success).toBe(true);
  });

  it("requires acceptance criteria per requirement", () => {
    const prd = { ...validPrd, requirements: [{ ...prdRequirement, acceptance: [] }] };
    expect(prdSchema.safeParse(prd).success).toBe(false);
  });

  it("rejects unknown top-level keys", () => {
    expect(prdSchema.safeParse({ ...validPrd, extra: true }).success).toBe(false);
  });

  it("rejects duplicate requirement ids", () => {
    const prd = {
      ...validPrd,
      requirements: [prdRequirement, { ...prdRequirement, statement: "Duplicate" }],
    };
    expect(prdSchema.safeParse(prd).success).toBe(false);
  });

  it("rejects malformed requirement ids", () => {
    const prd = { ...validPrd, requirements: [{ ...prdRequirement, id: "R1" }] };
    expect(prdSchema.safeParse(prd).success).toBe(false);
  });
});

describe("stackSchema", () => {
  it("accepts a valid stack", () => {
    expect(stackSchema.safeParse(validStack).success).toBe(true);
  });

  it("requires at least one rationale entry", () => {
    expect(stackSchema.safeParse({ ...validStack, rationale: [] }).success).toBe(false);
  });
});

describe("taskSchema", () => {
  it("accepts a valid task", () => {
    expect(tasksArtifactSchema.safeParse({ version: 1, tasks: [validTask] }).success).toBe(true);
  });

  it("rejects a task that depends on itself", () => {
    const task = { ...validTask, dependsOn: ["T-01"] };
    expect(tasksArtifactSchema.safeParse({ version: 1, tasks: [task] }).success).toBe(false);
  });

  it("rejects duplicate task ids", () => {
    const tasks = { version: 1, tasks: [validTask, { ...validTask, title: "Duplicate" }] };
    expect(tasksArtifactSchema.safeParse(tasks).success).toBe(false);
  });
});

describe("projectConfigSchema", () => {
  it("parses the defaults produced by defaultProjectConfig", () => {
    const config = defaultProjectConfig({ id: "prj_01JABC", name: "invoice-app" });
    expect(projectConfigSchema.safeParse(config).success).toBe(true);
    expect(config.schemaVersion).toBe(1);
    expect(config.baseBranch).toBe("main");
    expect(config.outputLanguage).toBe("en");
    expect(config.agent).toEqual({ default: "builtin", fallback: ["opencode"] });
    expect(config.model).toEqual({ planner: null, executor: null });
    expect(config.budget).toEqual({ tokensPerRun: 200000, usdPerDay: 10 });
    expect(config.policy.allow).toEqual(["bun install", "bun test", "bun run build", "npm test"]);
    expect(config.policy.deny).toEqual(["sudo", "rm -rf /", "git push --force", "curl * | sh"]);
    expect(config.policy.requireConfirmation).toEqual(["rm -rf node_modules", "git reset --hard"]);
    expect(config.preview).toEqual({
      command: null,
      port: null,
      idleTimeoutMinutes: 60,
      apps: [],
    });
    expect(config.deploy).toEqual({ provider: "vercel", buildCommand: null, outputDir: null });
    expect(config.contextPolicy).toBe("standard");
  });

  it("applies overrides", () => {
    const config = defaultProjectConfig({
      id: "prj_x",
      name: "x",
      baseBranch: "trunk",
      outputLanguage: "id",
    });
    expect(config.baseBranch).toBe("trunk");
    expect(config.outputLanguage).toBe("id");
  });

  it("rejects unknown keys", () => {
    const config = defaultProjectConfig({ id: "prj_x", name: "x" });
    expect(projectConfigSchema.safeParse({ ...config, extra: true }).success).toBe(false);
  });
});

describe("api schemas", () => {
  it("createProjectRequestSchema accepts a minimal body and rejects unknown fields", () => {
    expect(createProjectRequestSchema.safeParse({ name: "Demo" }).success).toBe(true);
    expect(createProjectRequestSchema.safeParse({ name: "Demo", unknown: true }).success).toBe(
      false,
    );
  });

  it("planRequestSchema validates model strings", () => {
    expect(planRequestSchema.safeParse({ model: "openai/gpt-4.1" }).success).toBe(true);
    expect(planRequestSchema.safeParse({ model: "gpt-4.1" }).success).toBe(false);
  });

  it("validates id patterns and model strings", () => {
    expect(idPatterns.requirement.test("R-01")).toBe(true);
    expect(idPatterns.task.test("T-100")).toBe(true);
    expect(idPatterns.job.test("J-1")).toBe(false);
    expect(modelStringSchema.safeParse("openai/gpt-4.1").success).toBe(true);
    expect(modelStringSchema.safeParse("openai gpt").success).toBe(false);
  });
});

describe("artifactKindSchema", () => {
  it("accepts known kinds and rejects others", () => {
    expect(artifactKindSchema.safeParse("prd").success).toBe(true);
    expect(artifactKindSchema.safeParse("tasks").success).toBe(true);
    expect(artifactKindSchema.safeParse("unknown").success).toBe(false);
  });
});

describe("validateArtifactContent", () => {
  it("returns formatted issues for invalid content", () => {
    const result = validateArtifactContent("prd", {});
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.issues.length).toBeGreaterThan(0);
      expect(result.issues.every((issue) => issue.includes(":"))).toBe(true);
    }
  });

  it("returns parsed data for valid content", () => {
    const result = validateArtifactContent("prd", validPrd);
    expect(result.success).toBe(true);
  });
});

describe("planExportBundleSchema", () => {
  it("validates a valid bundle", () => {
    expect(planExportBundleSchema.safeParse(validBundle).success).toBe(true);
  });

  it("rejects a bundle without exportedAt", () => {
    const bundle: Record<string, unknown> = { ...validBundle };
    bundle.exportedAt = undefined;
    expect(planExportBundleSchema.safeParse(bundle).success).toBe(false);
  });
});
