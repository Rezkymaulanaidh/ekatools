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
