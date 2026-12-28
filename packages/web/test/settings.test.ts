import { describe, expect, it } from "vitest";
import {
  formatModelList,
  mergeSettingsPatch,
  modelOptionsFromProviders,
  parseCustomModels,
  parseEnvAllowlist,
  parseLineList,
  parseNullableText,
  parsePositiveInt,
  parsePositiveNumber,
  parseSettingsPath,
  providerSourceLabel,
  validateCustomProviderForm,
} from "../src/lib/settings";

describe("parseSettingsPath", () => {
  it("recognizes the global and project settings routes", () => {
    expect(parseSettingsPath("/settings")).toEqual({ projectId: null });
    expect(parseSettingsPath("/settings/")).toEqual({ projectId: null });
    expect(parseSettingsPath("/p/proj-1/settings")).toEqual({ projectId: "proj-1" });
    expect(parseSettingsPath("/p/proj%201/settings")).toEqual({ projectId: "proj 1" });
  });

  it("ignores unrelated routes", () => {
    expect(parseSettingsPath("/")).toBeNull();
    expect(parseSettingsPath("/p/proj-1/plan")).toBeNull();
    expect(parseSettingsPath("/p/proj-1/settings/extra")).toBeNull();
  });
});

describe("settings field parsing", () => {
  it("splits newline lists and removes blanks and duplicates", () => {
    expect(parseLineList("bun test\n  bun run build \n\nbun test")).toEqual([
      "bun test",
      "bun run build",
    ]);
  });

  it("splits comma or newline model lists", () => {
    expect(parseCustomModels("gpt-4.1, openai/gpt-5\ngpt-4.1")).toEqual([
      "gpt-4.1",
      "openai/gpt-5",
    ]);
    expect(formatModelList(["a", "b"])).toBe("a, b");
  });

  it("parses nullable text and positive numbers", () => {
    expect(parseNullableText("  ")).toBeNull();
    expect(parseNullableText("  bun run dev ")).toBe("bun run dev");
    expect(parsePositiveInt("3000")).toBe(3000);
    expect(parsePositiveInt("0")).toBeNull();
    expect(parsePositiveInt("3.5")).toBeNull();
    expect(parsePositiveNumber("10.5")).toBe(10.5);
    expect(parsePositiveNumber("nope")).toBeNull();
  });

  it("deep-merges queued settings patches without mutating inputs", () => {
    const base = { model: { planner: "openai/gpt-4.1" }, budget: { tokensPerRun: 1000 } };
    const merged = mergeSettingsPatch(base, { model: { executor: "openai/gpt-4.1-mini" } });
    expect(merged).toEqual({
      model: { planner: "openai/gpt-4.1", executor: "openai/gpt-4.1-mini" },
      budget: { tokensPerRun: 1000 },
    });
    expect(base).toEqual({ model: { planner: "openai/gpt-4.1" }, budget: { tokensPerRun: 1000 } });
  });

  it("lists provider/model options with configured providers first", () => {
    expect(
      modelOptionsFromProviders([
        { id: "anthropic", configured: false, defaultModels: ["claude-sonnet-4"] },
        { id: "openai", configured: true, defaultModels: ["gpt-4.1", "gpt-4.1-mini"] },
      ]),
    ).toEqual(["openai/gpt-4.1", "openai/gpt-4.1-mini", "anthropic/claude-sonnet-4"]);
  });
});

describe("parseEnvAllowlist", () => {
  it("accepts comma, whitespace, and newline separated names", () => {
    expect(parseEnvAllowlist("OPENAI_API_KEY, ANTHROPIC_API_KEY\nGITHUB_TOKEN")).toEqual({
      values: ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GITHUB_TOKEN"],
      error: null,
    });
    expect(parseEnvAllowlist("  ")).toEqual({ values: [], error: null });
  });

  it("rejects EKA_ names, invalid names, and duplicates", () => {
    expect(parseEnvAllowlist("EKA_SESSION_TOKEN").error).toContain("EKA_");
    expect(parseEnvAllowlist("lowercase").error).toContain("lowercase");
    expect(parseEnvAllowlist("123_BAD").error).toContain("123_BAD");
    expect(parseEnvAllowlist("OPENAI_API_KEY, OPENAI_API_KEY").error).toContain("Duplicate");
  });
});

describe("provider helpers", () => {
  it("labels where a key came from in plain language", () => {
    expect(providerSourceLabel("env")).toBe("Environment variable");
    expect(providerSourceLabel("project")).toBe("This project");
    expect(providerSourceLabel("user")).toBe("Your user config");
    expect(providerSourceLabel("missing")).toBe("Not set");
  });

  it("validates a custom provider form before saving", () => {
    expect(
      validateCustomProviderForm({
        id: "my-llm",
        label: "My LLM",
        baseUrl: "https://llm.example.com/v1",
        envKey: "MY_LLM_API_KEY",
        defaultModels: "my-model, my-other-model",
      }),
    ).toEqual({});

    const errors = validateCustomProviderForm({
      id: "My LLM",
      label: "",
      baseUrl: "ftp://example.com",
      envKey: "bad-key",
      defaultModels: "",
    });
    expect(errors.id).toContain("lowercase");
    expect(errors.label).toContain("name");
    expect(errors.baseUrl).toContain("http");
    expect(errors.envKey).toContain("uppercase");
    expect(errors.defaultModels).toContain("model");
  });

  it("accepts both provider protocols and rejects unknown protocols", () => {
    const form = {
      id: "claude-proxy",
      label: "Claude Proxy",
      baseUrl: "https://claude.example.test/v1",
      envKey: "CLAUDE_PROXY_API_KEY",
      defaultModels: "claude-custom",
    };
    expect(validateCustomProviderForm({ ...form, protocol: "anthropic" })).toEqual({});
    expect(validateCustomProviderForm({ ...form, protocol: "openai-compatible" })).toEqual({});
    expect(
      validateCustomProviderForm({ ...form, protocol: "grpc" as never }).protocol,
    ).toBeDefined();
  });
});
