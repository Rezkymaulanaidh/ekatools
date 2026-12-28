import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultProjectConfig } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  addCustomProvider,
  clearBuiltinProviderOverride,
  customProvidersPath,
  getProviderSpec,
  getProviderSpecs,
  readCustomProviders,
  removeCustomProvider,
  setBuiltinProviderOverride,
  updateCustomProvider,
} from "../../src/config/custom-providers";
import { listProviderKeyStatus, setProviderKey } from "../../src/config/secrets";
import { parseModelString } from "../../src/llm/providers";
import { resolveModelName } from "../../src/llm/router";
import { makeTempDir, removeDir } from "../helpers";

const dirs: string[] = [];

function tempDir(prefix = "ekatools-custom-providers-"): string {
  const dir = makeTempDir(prefix);
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) removeDir(dir);
});

const acme = {
  id: "acme",
  label: "Acme AI",
  baseUrl: "https://llm.acme.test/v1",
  envKey: "ACME_API_KEY",
  keyRequired: true,
  defaultModels: ["acme-chat"],
};

describe("custom providers", () => {
  it("adds, updates, removes, and persists with mode 0600", () => {
    const home = tempDir();
    const added = addCustomProvider(home, acme);
    expect(added.id).toBe("acme");
    const file = customProvidersPath(home);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readCustomProviders(home)).toEqual([
      expect.objectContaining({
        ...acme,
        validatePath: "/models",
      }),
    ]);

    updateCustomProvider(home, "acme", {
      ...acme,
      label: "Acme Updated",
      keyRequired: false,
      defaultModels: ["acme-2"],
    });
    expect(readCustomProviders(home)[0]).toMatchObject({
      label: "Acme Updated",
      keyRequired: false,
      defaultModels: ["acme-2"],
    });

    expect(removeCustomProvider(home, "acme")).toBe(true);
    expect(removeCustomProvider(home, "acme")).toBe(false);
    expect(readCustomProviders(home)).toEqual([]);
  });

  it("rejects built-in collisions and invalid input", () => {
    const home = tempDir();
    expect(() => addCustomProvider(home, { ...acme, id: "openai" })).toThrow(/built-in/i);
    expect(() => addCustomProvider(home, { ...acme, id: "Bad Id" })).toThrow(/lowercase/i);
    expect(() => addCustomProvider(home, { ...acme, envKey: "bad-key" })).toThrow(/uppercase/i);
    expect(() => addCustomProvider(home, { ...acme, baseUrl: "not-a-url" })).toThrow(/valid URL/i);
    expect(existsSync(customProvidersPath(home))).toBe(false);
  });

  it("falls back to built-ins when the custom file is corrupt", () => {
    const home = tempDir();
    const file = customProvidersPath(home);
    mkdirSync(join(home, ".config", "ekatools"), { recursive: true });
    writeFileSync(file, "{nope", "utf8");
    expect(readCustomProviders(home)).toEqual([]);
    expect(Object.keys(getProviderSpecs(home))).toHaveLength(7);
  });

  it("supports the Anthropic protocol for custom providers", () => {
    const home = tempDir();
    const added = addCustomProvider(home, {
      ...acme,
      id: "claude-proxy",
      envKey: "CLAUDE_PROXY_API_KEY",
      protocol: "anthropic",
    });
    expect(added.protocol).toBe("anthropic");
    expect(getProviderSpec("claude-proxy", home)).toMatchObject({
      protocol: "anthropic",
      custom: true,
    });
    const stored = JSON.parse(readFileSync(customProvidersPath(home), "utf8")) as {
      providers: Array<{ id: string; protocol?: string }>;
    };
    expect(stored.providers[0]?.protocol).toBe("anthropic");
    expect(() =>
      addCustomProvider(home, { ...acme, id: "bad-protocol", protocol: "grpc" as never }),
    ).toThrow(/provider details|protocol/i);
  });

  it("persists built-in base URL and model overrides with reset support", () => {
    const home = tempDir();
    const defaultOpenAI = getProviderSpec("openai", home);
    const override = setBuiltinProviderOverride(home, "openai", {
      baseUrl: "https://proxy.example.test/v1/",
      defaultModels: ["gpt-proxy"],
    });
    expect(override).toMatchObject({
      id: "openai",
      defaultBaseUrl: "https://proxy.example.test/v1",
      defaultModels: ["gpt-proxy"],
      overridden: true,
    });
    expect(getProviderSpecs(home).openai).toMatchObject({ overridden: true });
    const stored = JSON.parse(readFileSync(customProvidersPath(home), "utf8")) as {
      overrides?: Record<string, { baseUrl?: string; defaultModels?: string[] }>;
    };
    expect(stored.overrides?.openai).toEqual({
      baseUrl: "https://proxy.example.test/v1",
      defaultModels: ["gpt-proxy"],
    });

    addCustomProvider(home, acme);
    expect(getProviderSpecs(home).openai).toMatchObject({ overridden: true });
    expect(getProviderSpecs(home).acme).toBeDefined();

    const cleared = clearBuiltinProviderOverride(home, "openai");
    expect(cleared.defaultBaseUrl).toBe(defaultOpenAI?.defaultBaseUrl);
    expect(cleared.defaultModels).toEqual(defaultOpenAI?.defaultModels);
    expect(cleared.overridden).toBeUndefined();
    expect(() =>
      setBuiltinProviderOverride(home, "acme" as never, { baseUrl: "https://x.test" }),
    ).toThrow(/built-in/i);
    expect(() => setBuiltinProviderOverride(home, "openai", { baseUrl: "not-a-url" })).toThrow(
      /valid URL/i,
    );
  });

  it("merges custom providers into specs, statuses, and model parsing", () => {
    const home = tempDir();
    const projectRoot = tempDir();
    addCustomProvider(home, acme);
    expect(Object.keys(getProviderSpecs(home))).toHaveLength(8);
    expect(getProviderSpec("acme", home)).toMatchObject({
      id: "acme",
      label: "Acme AI",
      envKey: "ACME_API_KEY",
      defaultBaseUrl: acme.baseUrl,
      validatePath: "/models",
    });

    setProviderKey("acme", "sk-acme-0123456789", { projectRoot, homeDir: home });
    const statuses = listProviderKeyStatus({ projectRoot, homeDir: home, env: {} });
    expect(statuses.find((status) => status.provider === "acme")).toMatchObject({
      configured: true,
      source: "project",
      envKey: "ACME_API_KEY",
      masked: "sk-a…6789 (len 18)",
    });

    expect(parseModelString("acme/acme-chat", home)).toEqual({
      provider: "acme",
      modelId: "acme-chat",
    });
    expect(() => parseModelString("acme/acme-chat", tempDir())).toThrow(/Supported providers/);

    expect(
      resolveModelName({
        config: defaultProjectConfig({ id: "p1", name: "demo" }),
        role: "executor",
        projectRoot,
        homeDir: home,
        env: {},
      }),
    ).toBe("acme/acme-chat");
  });
});
