import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultProjectConfig, EkaError, type ProjectConfig } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { resolveModelName } from "../../src/llm/router";

const dirs: string[] = [];

function tempDir(prefix = "ekatools-router-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeConfig(model: Partial<ProjectConfig["model"]> = {}): ProjectConfig {
  return defaultProjectConfig({
    id: "prj_test",
    name: "Router Test",
    model: { planner: null, executor: null, ...model },
  });
}

function resolve(opts: {
  config?: ProjectConfig;
  role?: "planner" | "executor";
  override?: string;
  env?: Record<string, string | undefined>;
}) {
  const projectRoot = tempDir();
  const homeDir = tempDir();
  return resolveModelName({
    config: opts.config ?? makeConfig(),
    role: opts.role ?? "planner",
    override: opts.override,
    projectRoot,
    env: opts.env ?? {},
    homeDir,
  });
}

describe("resolveModelName", () => {
  it("prefers an explicit override", () => {
    expect(
      resolve({
        config: makeConfig({ planner: "google/gemini-2.5-flash" }),
        override: "anthropic/claude-sonnet-4-20250514",
        env: { OPENAI_API_KEY: "sk-test-0123456789" },
      }),
    ).toBe("anthropic/claude-sonnet-4-20250514");
  });

  it("rejects an invalid override", () => {
    let caught: unknown;
    try {
      resolve({ override: "not-a-model" });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EkaError);
    expect((caught as EkaError).code).toBe("VALIDATION_ERROR");
  });

  it("uses config.model[role] before env fallbacks", () => {
    expect(
      resolve({
        config: makeConfig({ planner: "google/gemini-2.5-flash" }),
        env: { OPENAI_API_KEY: "sk-test-0123456789", EKA_MODEL: "groq/llama-3.3-70b-versatile" },
      }),
    ).toBe("google/gemini-2.5-flash");

    expect(
      resolve({
        role: "executor",
        config: makeConfig({ executor: "mistral/mistral-large-latest" }),
        env: { OPENAI_API_KEY: "sk-test-0123456789" },
      }),
    ).toBe("mistral/mistral-large-latest");
  });

  it("uses EKA_MODEL before provider auto-detection", () => {
    expect(
      resolve({
        env: {
          EKA_MODEL: "groq/llama-3.3-70b-versatile",
          OPENAI_API_KEY: "sk-test-0123456789",
        },
      }),
    ).toBe("groq/llama-3.3-70b-versatile");
  });

  it("picks the first provider with a resolvable key", () => {
    expect(resolve({ env: { OPENAI_API_KEY: "sk-test-0123456789" } })).toBe("openai/gpt-4.1");
    expect(resolve({ env: { ANTHROPIC_API_KEY: "ant-test-0123456789" } })).toBe(
      "anthropic/claude-sonnet-4-20250514",
    );
    expect(
      resolve({
        env: {
          ANTHROPIC_API_KEY: "ant-test-0123456789",
          OPENAI_API_KEY: "sk-test-0123456789",
        },
      }),
    ).toBe("openai/gpt-4.1");
    expect(resolve({ env: { GOOGLE_GENERATIVE_AI_API_KEY: "goog-test-0123456789" } })).toBe(
      "google/gemini-2.5-flash",
    );
  });

  it("throws AUTH_NO_MODEL_CONFIGURED when nothing is configured", () => {
    let caught: unknown;
    try {
      resolve({ env: {} });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EkaError);
    const error = caught as EkaError;
    expect(error.code).toBe("AUTH_NO_MODEL_CONFIGURED");
    expect(error.message).toBe("No model configured and no provider API key found");
    expect(error.remediation).toContain("eka config set-key");
    expect(error.remediation).toContain("--model");
  });

  it("does not auto-pick ollama without OLLAMA_HOST", () => {
    expect(() => resolve({ env: {} })).toThrow(EkaError);
  });

  it("auto-picks ollama when OLLAMA_HOST is set", () => {
    expect(resolve({ env: { OLLAMA_HOST: "http://127.0.0.1:11434" } })).toBe("ollama/llama3.2");
  });
});
