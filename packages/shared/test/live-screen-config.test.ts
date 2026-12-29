import { describe, expect, it } from "vitest";
import {
  defaultProjectConfig,
  liveScreenConfigSchema,
  patchProjectRequestSchema,
  projectConfigSchema,
  updateConfigRequestSchema,
} from "../src";

describe("live screen config", () => {
  it("defaults old project config files to auto", () => {
    const config = defaultProjectConfig({ id: "prj_1", name: "Demo" });
    const { liveScreen: _removed, ...legacy } = config;
    const parsed = projectConfigSchema.parse(legacy);
    expect(parsed.liveScreen).toEqual({ visionOverride: "auto" });
    expect(config.liveScreen).toEqual({ visionOverride: "auto" });
  });

  it("validates override values and strict objects", () => {
    expect(liveScreenConfigSchema.parse({})).toEqual({ visionOverride: "auto" });
    expect(liveScreenConfigSchema.safeParse({ visionOverride: "enabled" }).success).toBe(true);
    expect(liveScreenConfigSchema.safeParse({ visionOverride: "disabled" }).success).toBe(true);
    expect(liveScreenConfigSchema.safeParse({ visionOverride: "sometimes" }).success).toBe(false);
    expect(liveScreenConfigSchema.safeParse({ visionOverride: "auto", extra: true }).success).toBe(
      false,
    );
  });

  it("accepts liveScreen patches and rejects unknown keys or values", () => {
    expect(
      updateConfigRequestSchema.safeParse({ liveScreen: { visionOverride: "enabled" } }).success,
    ).toBe(true);
    expect(
      patchProjectRequestSchema.safeParse({ liveScreen: { visionOverride: "disabled" } }).success,
    ).toBe(true);
    expect(
      updateConfigRequestSchema.safeParse({ liveScreen: { visionOverride: "enabled", x: 1 } })
        .success,
    ).toBe(false);
    expect(
      patchProjectRequestSchema.safeParse({ liveScreen: { visionOverride: "invalid" } }).success,
    ).toBe(false);
  });
});
