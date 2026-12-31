import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readEnvFile, writeEnvVars } from "../../src/config/env-file";
import type { KeychainBackend } from "../../src/config/keychain";
import {
  listProviderKeyStatus,
  removeProviderKey,
  resolveApiKey,
  setProviderKey,
} from "../../src/config/secrets";
import { makeTempDir, removeDir } from "../helpers";

const dirs: string[] = [];
const SECRET = "sk-keychain-123456789";

function tempDir(prefix = "ekatools-keychain-"): string {
  const dir = makeTempDir(prefix);
  dirs.push(dir);
  return dir;
}

function projectEnvPath(root: string): string {
  return join(root, ".ekatools", ".env.local");
}

function fakeKeychain(
  options: { available?: boolean; failSet?: boolean; failDelete?: boolean } = {},
): KeychainBackend & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    id: "fake-keychain",
    values,
    isAvailable: () => options.available ?? true,
    get: (account) => values.get(account) ?? null,
    set: (account, value) => {
      if (options.failSet) return false;
      values.set(account, value);
      return true;
    },
    delete: (account) => {
      if (options.failDelete) return false;
      return values.delete(account);
    },
  };
}

afterEach(() => {
  for (const dir of dirs.splice(0)) removeDir(dir);
});

describe("OS keychain provider keys", () => {
  it("stores a reference in .env.local and resolves the secret from the keychain", () => {
    const projectRoot = tempDir();
    const homeDir = tempDir();
    const keychain = fakeKeychain();

    const stored = setProviderKey("openai", SECRET, { projectRoot, homeDir, keychain });
    expect(stored).toEqual({ masked: "sk-k…6789 (len 21)", storage: "keychain" });
    expect(keychain.values.get("openai")).toBe(SECRET);

    const envPath = projectEnvPath(projectRoot);
    const content = readFileSync(envPath, "utf8");
    expect(content).toContain('OPENAI_API_KEY="EKA_KEYCHAIN:openai"');
    expect(content).not.toContain(SECRET);
    expect(readEnvFile(envPath)).toEqual({ OPENAI_API_KEY: "EKA_KEYCHAIN:openai" });

    expect(resolveApiKey("openai", { projectRoot, homeDir, env: {}, keychain })).toEqual({
      key: SECRET,
      source: "keychain",
    });

    const status = listProviderKeyStatus({ projectRoot, homeDir, env: {}, keychain }).find(
      (item) => item.provider === "openai",
    );
    expect(status).toMatchObject({
      provider: "openai",
      configured: true,
      source: "keychain",
      masked: "sk-k…6789 (len 21)",
    });
  });

  it("falls back to the 0600 env file when the keychain backend is unavailable", () => {
    const projectRoot = tempDir();
    const homeDir = tempDir();
    const keychain = fakeKeychain({ available: false });

    const stored = setProviderKey("openai", SECRET, { projectRoot, homeDir, keychain });
    expect(stored.storage).toBe("env");
    expect(stored.fallbackReason).toContain("fake-keychain");
    expect(stored.fallbackReason).toContain("unavailable");

    expect(readEnvFile(projectEnvPath(projectRoot))).toEqual({ OPENAI_API_KEY: SECRET });
    expect(resolveApiKey("openai", { projectRoot, homeDir, env: {}, keychain })).toEqual({
      key: SECRET,
      source: "project",
    });
  });

  it("falls back to the env file when the keychain rejects the write", () => {
    const projectRoot = tempDir();
    const homeDir = tempDir();
    const keychain = fakeKeychain({ failSet: true });

    const stored = setProviderKey("openai", SECRET, { projectRoot, homeDir, keychain });
    expect(stored.storage).toBe("env");
    expect(stored.fallbackReason).toContain("fake-keychain");
    expect(stored.fallbackReason).toContain("failed");
    expect(keychain.values.has("openai")).toBe(false);
    expect(readEnvFile(projectEnvPath(projectRoot))).toEqual({ OPENAI_API_KEY: SECRET });
  });

  it("removes the keychain secret and the env reference", () => {
    const projectRoot = tempDir();
    const homeDir = tempDir();
    const keychain = fakeKeychain();
    setProviderKey("openai", SECRET, { projectRoot, homeDir, keychain });

    expect(removeProviderKey("openai", { projectRoot, homeDir, keychain })).toBe(true);
    expect(keychain.values.has("openai")).toBe(false);
    expect(readEnvFile(projectEnvPath(projectRoot))).toEqual({});
    expect(removeProviderKey("openai", { projectRoot, homeDir, keychain })).toBe(false);
  });

  it("reports an actionable error when a keychain reference has no secret", () => {
    const projectRoot = tempDir();
    const homeDir = tempDir();
    const keychain = fakeKeychain();
    writeEnvVars(projectEnvPath(projectRoot), { OPENAI_API_KEY: "EKA_KEYCHAIN:openai" });

    try {
      resolveApiKey("openai", { projectRoot, homeDir, env: {}, keychain });
      throw new Error("expected resolveApiKey to throw");
    } catch (error) {
      expect(error).toMatchObject({ code: "AUTH_MISSING_KEY" });
      expect(String((error as Error).message)).toContain("openai");
      expect(String((error as { remediation?: string }).remediation)).toContain(
        "eka config set-key openai",
      );
    }

    const status = listProviderKeyStatus({ projectRoot, homeDir, env: {}, keychain }).find(
      (item) => item.provider === "openai",
    );
    expect(status).toMatchObject({
      provider: "openai",
      configured: false,
      source: "keychain",
      masked: null,
    });
  });

  it("reports an actionable error when the keychain backend is unavailable for a reference", () => {
    const projectRoot = tempDir();
    const homeDir = tempDir();
    const keychain = fakeKeychain({ available: false });
    writeEnvVars(projectEnvPath(projectRoot), { OPENAI_API_KEY: "EKA_KEYCHAIN:openai" });

    try {
      resolveApiKey("openai", { projectRoot, homeDir, env: {}, keychain });
      throw new Error("expected resolveApiKey to throw");
    } catch (error) {
      expect(error).toMatchObject({ code: "AUTH_MISSING_KEY" });
      expect(String((error as Error).message)).toContain("unavailable");
      expect(String((error as { remediation?: string }).remediation)).toContain(
        "eka config set-key openai",
      );
    }
  });
});
