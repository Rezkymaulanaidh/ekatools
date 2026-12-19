import { createFakeLlmClient, initProject } from "@ekatools/core";
import type { PlanResult } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { TEST_KEY, validPlanResponses } from "./fixtures";
import { cleanupDirs, parseErrorOutput, parseJsonOutput, runEka, tempDir } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

async function initOnly(idea = "Create invoices for freelancers"): Promise<{
  dir: string;
  home: string;
}> {
  const dir = tempDir("eka plan ü ");
  const home = tempDir("eka plan home ");
  await initProject({ rootPath: dir, name: "Plan App", idea, outputLanguage: "en" });
  return { dir, home };
}

describe("cli plan", () => {
  it("generates a plan with an injected fake llm and prints PlanResult json", async () => {
    const { dir, home } = await initOnly();
    const fake = createFakeLlmClient(validPlanResponses());
    const result = await runEka(["plan", "--model", "openai/gpt-4.1", "--json"], {
      cwd: dir,
      homeDir: home,
      env: { OPENAI_API_KEY: TEST_KEY },
      llmFactory: () => fake,
    });
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    const plan = parseJsonOutput<PlanResult>(result.stdout);
    expect(plan.generated).toBe(true);
    expect(plan.model).toBe("openai/gpt-4.1");
    expect(plan.artifacts.prd.currentVersion).toBe(1);
    expect(plan.artifacts.stack.currentVersion).toBe(1);
    expect(plan.artifacts.tasks.currentVersion).toBe(1);
    expect(plan.tasks.map((task) => task.id)).toEqual(["T-01", "T-02"]);
    expect(plan.topologicalOrder).toEqual(["T-01", "T-02"]);
    expect(plan.usage.calls).toBe(3);
    expect(fake.requests).toHaveLength(3);

    const second = await runEka(["plan", "--model", "openai/gpt-4.1", "--json"], {
      cwd: dir,
      homeDir: home,
      env: { OPENAI_API_KEY: TEST_KEY },
      llmFactory: () => fake,
    });
    expect(second.code).toBe(0);
    const cached = parseJsonOutput<PlanResult>(second.stdout);
    expect(cached.generated).toBe(false);
    expect(fake.requests).toHaveLength(3);
  });

  it("prints human stage lines and usage without json", async () => {
    const { dir, home } = await initOnly();
    const fake = createFakeLlmClient(validPlanResponses());
    const result = await runEka(["plan", "--model", "openai/gpt-4.1"], {
      cwd: dir,
      homeDir: home,
      env: { OPENAI_API_KEY: TEST_KEY },
      llmFactory: () => fake,
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("✓ PRD v1");
    expect(result.stdout).toContain("✓ Stack v1");
    expect(result.stdout).toContain("✓ Tasks 2");
    expect(result.stdout).toMatch(/Usage/i);
    expect(result.stdout).toMatch(/tokens/i);
  });

  it("supports --idea and --regenerate", async () => {
    const { dir, home } = await initOnly("old idea");
    const fake = createFakeLlmClient([...validPlanResponses(), ...validPlanResponses()]);
    const first = await runEka(["plan", "--model", "openai/gpt-4.1", "--json"], {
      cwd: dir,
      homeDir: home,
      env: { OPENAI_API_KEY: TEST_KEY },
      llmFactory: () => fake,
    });
    expect(first.code).toBe(0);
    const regenerated = await runEka(
      ["plan", "--model", "openai/gpt-4.1", "--regenerate", "--idea", "new idea", "--json"],
      {
        cwd: dir,
        homeDir: home,
        env: { OPENAI_API_KEY: TEST_KEY },
        llmFactory: () => fake,
      },
    );
    expect(regenerated.code).toBe(0);
    const plan = parseJsonOutput<PlanResult>(regenerated.stdout);
    expect(plan.generated).toBe(true);
    expect(plan.artifacts.prd.currentVersion).toBe(2);
    expect(fake.requests).toHaveLength(6);
  });

  it("reports JSON error when no key is configured", async () => {
    const { dir, home } = await initOnly();
    const result = await runEka(["plan", "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
      llmFactory: () => createFakeLlmClient(validPlanResponses()),
    });
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    const error = parseErrorOutput(result.stderr);
    expect(error.error.code).toBe("AUTH_NO_MODEL_CONFIGURED");
    expect(error.error.remediation).toBeTruthy();
  });

  it("reports a missing idea as VALIDATION_ERROR", async () => {
    const { dir, home } = await initOnly("");
    const result = await runEka(["plan", "--model", "openai/gpt-4.1", "--json"], {
      cwd: dir,
      homeDir: home,
      env: { OPENAI_API_KEY: TEST_KEY },
      llmFactory: () => createFakeLlmClient(validPlanResponses()),
    });
    expect(result.code).toBe(1);
    const error = parseErrorOutput(result.stderr);
    expect(error.error.code).toBe("VALIDATION_ERROR");
    expect(error.error.message).toContain("No idea");
  });

  it("requires an initialized project", async () => {
    const dir = tempDir();
    const result = await runEka(["plan", "--json"], {
      cwd: dir,
      env: { OPENAI_API_KEY: TEST_KEY },
    });
    expect(result.code).toBe(1);
    expect(parseErrorOutput(result.stderr).error.code).toBe("NOT_FOUND");
  });
});
