import { statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readEnvFile, writeEnvVars } from "../../src/config/env-file";
import {
  listProviderKeyStatus,
  maskSecret,
  PROVIDER_SPECS,
  removeProviderKey,
  resolveApiKey,
  setProviderKey,
} from "../../src/config/secrets";
import { makeTempDir, removeDir } from "../helpers";

const dirs: string[] = [];

function tempDir(prefix = "ekatools-secrets-"): string {
  const dir = makeTempDir(prefix);
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) removeDir(dir);
});

function projectEnvPath(root: string): string {
  return join(root, ".ekatools", ".env.local");
}

function userEnvPath(home: string): string {
  return join(home, ".config", "ekatools", ".env");
}

describe("maskSecret", () => {
  it("masks long secrets with first4, ellipsis, last4 and length", () => {
    expect(maskSecret("sk-abcdef123456")).toBe("sk-a…3456 (len 15)");
  });

  it("masks short secrets entirely", () => {
    expect(maskSecret("12345678")).toBe("********");
    expect(maskSecret("abc")).toBe("***");
  });
});

describe("resolveApiKey", () => {
  it("prefers env over project over user", () => {
    const projectRoot = tempDir();
    const homeDir = tempDir();
    writeEnvVars(projectEnvPath(projectRoot), { OPENAI_API_KEY: "project-key" });
    writeEnvVars(userEnvPath(homeDir), { OPENAI_API_KEY: "user-key" });

    expect(
      resolveApiKey("openai", { projectRoot, homeDir, env: { OPENAI_API_KEY: "env-key" } }),
    ).toEqual({ key: "env-key", source: "env" });
    expect(resolveApiKey("openai", { projectRoot, homeDir, env: {} })).toEqual({
      key: "project-key",
      source: "project",
    });

    const otherProject = tempDir();
    expect(resolveApiKey("openai", { projectRoot: otherProject, homeDir, env: {} })).toEqual({
      key: "user-key",
      source: "user",
    });
    expect(
      resolveApiKey("openai", { projectRoot: otherProject, homeDir: tempDir(), env: {} }),
    ).toEqual({ key: null, source: "missing" });
  });

  it("reports AUTH_MISSING_KEY when an OS keychain reference cannot be resolved", () => {
    const projectRoot = tempDir();
    writeEnvVars(projectEnvPath(projectRoot), { OPENAI_API_KEY: "EKA_KEYCHAIN:openai" });

    try {
      resolveApiKey("openai", { projectRoot, homeDir: tempDir(), env: {} });
      throw new Error("expected resolveApiKey to throw");
    } catch (error) {
      expect(error).toMatchObject({ code: "AUTH_MISSING_KEY" });
    }
  });
});

describe("setProviderKey / removeProviderKey", () => {
  it("writes 0600 env file, preserves other keys and returns masked value", () => {
    const projectRoot = tempDir();
    writeEnvVars(projectEnvPath(projectRoot), { ANTHROPIC_API_KEY: "sk-ant-existing" });

    const result = setProviderKey("openai", "sk-abcdef123456", { projectRoot });
    expect(result).toMatchObject({ masked: "sk-a…3456 (len 15)", storage: "env" });

    const file = projectEnvPath(projectRoot);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readEnvFile(file)).toEqual({
      ANTHROPIC_API_KEY: "sk-ant-existing",
      OPENAI_API_KEY: "sk-abcdef123456",
    });
  });

  it("rejects empty keys", () => {
    const projectRoot = tempDir();
    expect(() => setProviderKey("openai", "   ", { projectRoot })).toThrow();
  });

  it("removes only the target provider key", () => {
    const projectRoot = tempDir();
    writeEnvVars(projectEnvPath(projectRoot), {
      OPENAI_API_KEY: "sk-one",
      ANTHROPIC_API_KEY: "sk-ant",
    });

    expect(removeProviderKey("openai", { projectRoot })).toBe(true);
    expect(removeProviderKey("openai", { projectRoot })).toBe(false);
    expect(readEnvFile(projectEnvPath(projectRoot))).toEqual({ ANTHROPIC_API_KEY: "sk-ant" });
  });
});

describe("listProviderKeyStatus", () => {
  it("reports configured, source and masked state per provider", () => {
    const projectRoot = tempDir();
    const homeDir = tempDir();
    writeEnvVars(projectEnvPath(projectRoot), { ANTHROPIC_API_KEY: "sk-ant-123456789" });

    const statuses = listProviderKeyStatus({
      projectRoot,
      homeDir,
      env: { OPENAI_API_KEY: "sk-openai-123456789" },
    });
    const byProvider = new Map(statuses.map((status) => [status.provider, status]));

    expect(byProvider.get("openai")).toMatchObject({
      configured: true,
      source: "env",
      masked: "sk-o…6789 (len 19)",
    });
    expect(byProvider.get("anthropic")).toMatchObject({
      configured: true,
      source: "project",
    });
    expect(byProvider.get("google")).toMatchObject({
      configured: false,
      source: "missing",
      masked: null,
    });
    expect(byProvider.get("ollama")).toMatchObject({
      configured: false,
      source: "missing",
      masked: null,
    });
    expect(PROVIDER_SPECS.ollama.keyRequired).toBe(false);
    expect(PROVIDER_SPECS.openai.keyRequired).toBe(true);
  });
});
