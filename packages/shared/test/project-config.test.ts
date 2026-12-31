import { describe, expect, it } from "vitest";
import { defaultProjectConfig, projectConfigSchema } from "../src/schemas/project";

describe("project continuous and sandbox config", () => {
  it("defaults continuous mode and sandbox off", () => {
    const config = defaultProjectConfig({ id: "prj_1", name: "demo" });
    expect(config.continuous).toEqual({ enabled: false, autoApprove: false });
    expect(config.sandbox).toEqual({
      mode: "none",
      image: "",
      network: "none",
      envAllowlist: [],
    });
  });

  it("fills defaults for older project.json files without the new fields", () => {
    const { continuous, sandbox, ...legacy } = defaultProjectConfig({
      id: "prj_legacy",
      name: "legacy",
    });
    const parsed = projectConfigSchema.parse(legacy);
    expect(parsed.continuous).toEqual({ enabled: false, autoApprove: false });
    expect(parsed.sandbox).toEqual({
      mode: "none",
      image: "",
      network: "none",
      envAllowlist: [],
    });
  });

  it("defaults verification, definition of done, execution, monorepo, and github blocks", () => {
    const config = defaultProjectConfig({ id: "prj_1", name: "demo" });
    expect(config.verification).toEqual({
      enabled: true,
      commands: [],
      autoRun: true,
      autoRepairAttempts: 0,
      timeoutSeconds: 600,
    });
    expect(config.definitionOfDone).toEqual({
      requiredChecks: ["lint", "typecheck", "test"],
      maxChangedFiles: null,
      minCoverageDelta: null,
      requireAcceptanceCriteria: true,
      enforceOnApproval: true,
    });
    expect(config.execution).toEqual({
      maxConcurrentTasks: 2,
      maxWipTasks: 3,
      lockTtlMinutes: 120,
      mergeQueue: true,
    });
    expect(config.monorepo).toEqual({
      enabled: false,
      autoDetect: true,
      affectedOnly: true,
      packages: [],
    });
    expect(config.github).toEqual({
      repository: null,
      autoPullRequest: false,
      syncChecks: true,
      syncReviewComments: true,
      issueImport: true,
    });
  });

  it("fills verification-era defaults for older project.json files", () => {
    const { verification, definitionOfDone, execution, monorepo, github, ...legacy } =
      defaultProjectConfig({ id: "prj_legacy_08", name: "legacy" });
    expect([verification, definitionOfDone, execution, monorepo, github].every(Boolean)).toBe(true);
    const parsed = projectConfigSchema.parse(legacy);
    expect(parsed.verification.enabled).toBe(true);
    expect(parsed.definitionOfDone.requiredChecks).toEqual(["lint", "typecheck", "test"]);
    expect(parsed.execution.mergeQueue).toBe(true);
    expect(parsed.monorepo.enabled).toBe(false);
    expect(parsed.github.repository).toBeNull();
  });

  it("validates verification commands, monorepo packages, and github repository", () => {
    const config = defaultProjectConfig({ id: "prj_1", name: "demo" });
    const parsed = projectConfigSchema.parse({
      ...config,
      verification: {
        commands: [{ kind: "test", command: "bun test", timeoutSeconds: 30 }],
        autoRepairAttempts: 2,
      },
      definitionOfDone: { maxChangedFiles: 25, minCoverageDelta: -0.5 },
      execution: { maxConcurrentTasks: 4, maxWipTasks: 8, mergeQueue: false },
      monorepo: { enabled: true, packages: [{ id: "api", dir: "apps/api" }] },
      github: { repository: "owner/repo", autoPullRequest: true },
    });
    expect(parsed.verification.commands[0]).toEqual({
      kind: "test",
      command: "bun test",
      timeoutSeconds: 30,
    });
    expect(parsed.verification.autoRepairAttempts).toBe(2);
    expect(parsed.definitionOfDone.maxChangedFiles).toBe(25);
    expect(parsed.execution.maxWipTasks).toBe(8);
    expect(parsed.monorepo.packages[0]?.dir).toBe("apps/api");
    expect(parsed.github.repository).toBe("owner/repo");
    expect(
      projectConfigSchema.safeParse({
        ...config,
        verification: { commands: [{ kind: "bogus", command: "x" }] },
      }).success,
    ).toBe(false);
    expect(
      projectConfigSchema.safeParse({
        ...config,
        github: { repository: "not-a-repo" },
      }).success,
    ).toBe(false);
    expect(
      projectConfigSchema.safeParse({
        ...config,
        monorepo: { packages: [{ id: "Bad Id", dir: "app" }] },
      }).success,
    ).toBe(false);
  });

  it("rejects Docker sandbox mode without an image", () => {
    const config = defaultProjectConfig({ id: "prj_1", name: "demo" });
    expect(
      projectConfigSchema.safeParse({
        ...config,
        sandbox: { mode: "docker", image: "   ", network: "none", envAllowlist: [] },
      }).success,
    ).toBe(false);
  });

  it("accepts a fully specified Docker sandbox", () => {
    const config = defaultProjectConfig({ id: "prj_1", name: "demo" });
    const parsed = projectConfigSchema.parse({
      ...config,
      continuous: { enabled: true, autoApprove: true },
      sandbox: {
        mode: "docker",
        image: " oven/bun:1 ",
        network: "bridge",
        envAllowlist: ["CI", "DEBUG_LEVEL"],
      },
    });
    expect(parsed.continuous).toEqual({ enabled: true, autoApprove: true });
    expect(parsed.sandbox.image).toBe("oven/bun:1");
    expect(parsed.sandbox.network).toBe("bridge");
    expect(parsed.sandbox.envAllowlist).toEqual(["CI", "DEBUG_LEVEL"]);
  });

  it("rejects invalid, reserved, duplicate, and excessive env allowlists", () => {
    const config = defaultProjectConfig({ id: "prj_1", name: "demo" });
    const sandbox = (envAllowlist: string[]) => ({
      ...config,
      sandbox: { mode: "none", image: "", network: "none", envAllowlist },
    });
    expect(projectConfigSchema.safeParse(sandbox(["lowercase"])).success).toBe(false);
    expect(projectConfigSchema.safeParse(sandbox(["1ABC"])).success).toBe(false);
    expect(projectConfigSchema.safeParse(sandbox(["EKA_SESSION_TOKEN"])).success).toBe(false);
    expect(projectConfigSchema.safeParse(sandbox(["CI", "CI"])).success).toBe(false);
    expect(
      projectConfigSchema.safeParse(
        sandbox(Array.from({ length: 33 }, (_, index) => `VAR_${index}`)),
      ).success,
    ).toBe(false);
  });
});
