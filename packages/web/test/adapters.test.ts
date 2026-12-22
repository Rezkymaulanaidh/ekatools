import { describe, expect, it } from "vitest";
import type { AdapterInfoDto } from "../src/lib/adapters";
import {
  BUILTIN_AGENT_ID,
  formatAdapterLabel,
  selectAdapters,
  shouldShowIsolationWarning,
} from "../src/lib/adapters";

function adapter(overrides: Partial<AdapterInfoDto> = {}): AdapterInfoDto {
  return {
    id: "opencode",
    binary: "opencode",
    available: true,
    version: "1.2.3",
    installHint: "npm i -g opencode",
    ...overrides,
  };
}

describe("selectAdapters", () => {
  it("splits available and unavailable adapters", () => {
    const adapters = [
      adapter({ id: "opencode", available: true, version: "1.0.0" }),
      adapter({ id: "aider", available: false, version: null }),
      adapter({ id: "claude-code", available: true, version: "2.0.0" }),
    ];
    const result = selectAdapters(adapters);
    expect(result.available.map((entry) => entry.id)).toEqual(["opencode", "claude-code"]);
    expect(result.unavailable.map((entry) => entry.id)).toEqual(["aider"]);
  });

  it("preserves input order within each group", () => {
    const adapters = [
      adapter({ id: "zulu", available: false }),
      adapter({ id: "alpha", available: false }),
      adapter({ id: "mid", available: true }),
    ];
    const result = selectAdapters(adapters);
    expect(result.unavailable.map((entry) => entry.id)).toEqual(["zulu", "alpha"]);
    expect(result.available.map((entry) => entry.id)).toEqual(["mid"]);
  });

  it("returns empty groups for an empty list", () => {
    expect(selectAdapters([])).toEqual({ available: [], unavailable: [] });
  });
});

describe("shouldShowIsolationWarning", () => {
  it("is true for a non-builtin agent without acknowledgment", () => {
    expect(shouldShowIsolationWarning(undefined, "opencode")).toBe(true);
  });

  it("is false when the agent is null (built-in default)", () => {
    expect(shouldShowIsolationWarning(undefined, null)).toBe(false);
  });

  it("is false when the agent is the builtin id", () => {
    expect(shouldShowIsolationWarning(undefined, BUILTIN_AGENT_ID)).toBe(false);
  });

  it("is false when the agent is empty or unknown empty string", () => {
    expect(shouldShowIsolationWarning(undefined, "")).toBe(false);
  });

  it("is true when acknowledged is false", () => {
    expect(shouldShowIsolationWarning(false, "aider")).toBe(true);
  });

  it("is false when acknowledged is true", () => {
    expect(shouldShowIsolationWarning(true, "aider")).toBe(false);
  });

  it("still warns for a non-builtin agent even if ack is true only for null agent", () => {
    expect(shouldShowIsolationWarning(true, "claude-code")).toBe(false);
  });
});

describe("formatAdapterLabel", () => {
  it("shows detected with version", () => {
    expect(formatAdapterLabel(adapter({ id: "opencode", available: true, version: "1.2.3" }))).toBe(
      "opencode (detected, v1.2.3)",
    );
  });

  it("shows detected without version when version is missing", () => {
    expect(formatAdapterLabel(adapter({ available: true, version: null }))).toBe(
      "opencode (detected)",
    );
  });

  it("shows not installed for unavailable adapters", () => {
    expect(formatAdapterLabel(adapter({ available: false, version: null }))).toBe(
      "opencode (not installed)",
    );
  });
});
