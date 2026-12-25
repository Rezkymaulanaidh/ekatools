import { describe, expect, it } from "vitest";
import { updateConfigRequestSchema } from "../src/schemas/api";

describe("updateConfigRequestSchema 0.4.0 fields", () => {
  it("accepts partial continuous and sandbox updates", () => {
    expect(
      updateConfigRequestSchema.safeParse({
        continuous: { enabled: true },
        sandbox: { mode: "docker", image: "oven/bun:1" },
      }).success,
    ).toBe(true);
  });

  it("accepts an empty update", () => {
    expect(updateConfigRequestSchema.safeParse({}).success).toBe(true);
  });

  it("rejects invalid sandbox fields and unknown keys", () => {
    expect(
      updateConfigRequestSchema.safeParse({ sandbox: { envAllowlist: ["EKA_TOKEN"] } }).success,
    ).toBe(false);
    expect(updateConfigRequestSchema.safeParse({ sandbox: { mode: "firecracker" } }).success).toBe(
      false,
    );
    expect(
      updateConfigRequestSchema.safeParse({ continuous: { enabled: true, extra: true } }).success,
    ).toBe(false);
  });
});
