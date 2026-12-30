import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentAdapter } from "../../src/adapters/types";
import type { DeployProviderSpec } from "../../src/deploy/providers";
import type { LoadedPlugin } from "../../src/plugins/loader";
import {
  createBuiltinRegistry,
  createDefaultRegistry,
  PluginRegistry,
} from "../../src/plugins/registry";
import type { EkatoolsPlugin } from "../../src/plugins/types";
import { makeTempDir, removeDir } from "../helpers";

const tempDirs: string[] = [];

function tempDir(prefix = "eka-plugin-registry-"): string {
  const dir = makeTempDir(prefix);
  tempDirs.push(dir);
  return dir;
}

function customAdapter(id = "custom-agent"): AgentAdapter {
  return {
    id,
    binary: "custom-agent",
    detect: async () => ({
      id,
      binary: "custom-agent",
      available: true,
      version: "9.9.9",
      flags: [],
      installHint: "install custom-agent",
    }),
    run: async () => ({ status: "succeeded", exitCode: 0, durationMs: 1 }),
  };
}

function customProvider(id = "custom-deploy"): DeployProviderSpec {
  return {
    id,
    label: "Custom Deploy",
    cliBinary: "custom-deploy",
    tokenEnvKey: "CUSTOM_DEPLOY_TOKEN",
    extraConfigKeys: [],
    defaultOutputDir: "dist",
    buildArgs: () => ["bun", "run", "build"],
    uploadArgs: () => ["deploy"],
    urlPattern: /https:\/\/[^\s]+\.example\.app/,
    rollbackConfigKeys: [],
    rollbackApi: () => null,
    deployIdPattern: /Custom ID:\s*(\S+)/,
  };
}

function loadedPlugin(
  plugin: EkatoolsPlugin,
  path = "/tmp/plugin.mjs",
  source: "config" | "env" = "config",
): LoadedPlugin {
  return { plugin, path, specName: plugin.name, source };
}

function pluginWith(overrides: Partial<EkatoolsPlugin> = {}): EkatoolsPlugin {
  return {
    apiVersion: 1,
    name: "fixture",
    version: "1.0.0",
    adapters: [customAdapter()],
    deployProviders: [customProvider()],
    ...overrides,
  };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) removeDir(dir);
});

describe("PluginRegistry built-ins", () => {
  it("exposes the four built-in adapters with existing metadata", async () => {
    const registry = createBuiltinRegistry();
    const empty = tempDir();
    const infos = await registry.listAdapters({ pathEnv: empty });
    expect(infos.map((info) => info.id)).toEqual(["opencode", "claude-code", "cursor", "aider"]);
    expect(infos.every((info) => info.available === false)).toBe(true);
    expect(infos.find((info) => info.id === "claude-code")?.installHint).toContain(
      "npm i -g @anthropic-ai/claude-code",
    );
    expect(await registry.detectAllAdapters({ pathEnv: empty })).toHaveLength(4);
    expect(registry.getAdapter("opencode")?.binary).toBe("opencode");
    await expect(registry.requireAdapter("opencode", { pathEnv: empty })).rejects.toMatchObject({
      code: "ADAPTER_NOT_FOUND",
    });
    expect(registry.listPlugins()).toEqual([]);
  });

  it("exposes the three built-in deploy providers and parses output", async () => {
    const registry = createBuiltinRegistry();
    expect(registry.listDeployProviders().map((spec) => spec.id)).toEqual([
      "vercel",
      "netlify",
      "cloudflare",
    ]);
    expect(registry.getDeployProvider("vercel")?.tokenEnvKey).toBe("VERCEL_TOKEN");
    expect(registry.parseDeployUrl("Production: https://app.vercel.app", "vercel")).toBe(
      "https://app.vercel.app",
    );
    expect(registry.parseDeployProviderId("Deploy ID: abc123", "netlify")).toBe("abc123");
    const binDir = join(tempDir(), "bin");
    mkdirSync(binDir, { recursive: true });
    writeFileSync(join(binDir, "vercel"), "#!/bin/sh\necho 'Vercel CLI 41.2.0'\n", {
      mode: 0o755,
    });
    expect(await registry.detectDeployProviderCli("vercel", { pathEnv: binDir })).toEqual({
      available: true,
      version: "Vercel CLI 41.2.0",
    });
  });
});

describe("PluginRegistry plugins", () => {
  it("registers plugin adapters and deploy providers", async () => {
    const plugin = pluginWith();
    const registry = new PluginRegistry({ plugins: [loadedPlugin(plugin, "/plugins/a.mjs")] });
    expect(registry.listPlugins()).toEqual([
      {
        name: "fixture",
        version: "1.0.0",
        path: "/plugins/a.mjs",
        apiVersion: 1,
        adapters: ["custom-agent"],
        deployProviders: ["custom-deploy"],
      },
    ]);
    expect(registry.getAdapter("custom-agent")?.binary).toBe("custom-agent");
    const info = await registry.detectAdapter("custom-agent");
    expect(info).toMatchObject({ id: "custom-agent", available: true, version: "9.9.9" });
    expect((await registry.listAdapters({ pathEnv: tempDir() })).map((entry) => entry.id)).toEqual([
      "opencode",
      "claude-code",
      "cursor",
      "aider",
      "custom-agent",
    ]);
    expect(await registry.requireAdapter("custom-agent")).toMatchObject({ available: true });
    const provider = registry.getDeployProvider("custom-deploy");
    expect(provider?.label).toBe("Custom Deploy");
    expect(registry.listDeployProviders().map((spec) => spec.id)).toContain("custom-deploy");
    expect(registry.parseDeployUrl("live at https://demo.example.app", "custom-deploy")).toBe(
      "https://demo.example.app",
    );
    expect(registry.parseDeployProviderId("Custom ID: dep_42", "custom-deploy")).toBe("dep_42");
  });

  it("throws PLUGIN_CONFLICT for duplicate IDs with built-ins or other plugins", () => {
    expect(
      () =>
        new PluginRegistry({
          plugins: [
            loadedPlugin(
              pluginWith({
                adapters: [customAdapter("opencode")],
                deployProviders: [],
              }),
            ),
          ],
        }),
    ).toThrow(/Duplicate adapter id "opencode"/);
    expect(
      () =>
        new PluginRegistry({
          plugins: [
            loadedPlugin(
              pluginWith({
                adapters: [],
                deployProviders: [customProvider("vercel")],
              }),
            ),
          ],
        }),
    ).toThrow(/Duplicate deploy provider id "vercel"/);
    const first = loadedPlugin(pluginWith({ name: "one" }), "/plugins/one.mjs");
    const second = loadedPlugin(pluginWith({ name: "two" }), "/plugins/two.mjs");
    try {
      new PluginRegistry({ plugins: [first, second] });
      throw new Error("expected conflict");
    } catch (error) {
      expect(error).toMatchObject({ code: "PLUGIN_CONFLICT" });
    }
  });

  it("throws clear errors for unknown adapters and deploy providers", async () => {
    const registry = createBuiltinRegistry();
    expect(registry.getAdapter("missing")).toBeUndefined();
    expect(registry.getDeployProvider("missing")).toBeUndefined();
    await expect(registry.detectAdapter("missing")).rejects.toMatchObject({
      code: "ADAPTER_NOT_FOUND",
    });
    expect(() => registry.parseDeployUrl("https://example.app", "missing")).toThrow(
      /Unknown deploy provider/,
    );
    await expect(
      registry.detectDeployProviderCli("missing", { pathEnv: tempDir() }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("requires plugin adapters to detect available", async () => {
    const unavailable: AgentAdapter = {
      ...customAdapter("offline"),
      detect: async () => ({
        id: "offline",
        binary: "offline",
        available: false,
        version: null,
        flags: [],
        installHint: "install offline",
      }),
    };
    const registry = new PluginRegistry({
      plugins: [loadedPlugin(pluginWith({ adapters: [unavailable], deployProviders: [] }))],
    });
    expect(await registry.detectAdapter("offline")).toMatchObject({ available: false });
    try {
      await registry.requireAdapter("offline");
      throw new Error("expected not found");
    } catch (error) {
      expect(error).toMatchObject({
        code: "ADAPTER_NOT_FOUND",
        remediation: "install offline",
      });
    }
  });

  it("createDefaultRegistry loads configured modules and keeps built-ins", async () => {
    const homeDir = tempDir();
    const pluginDir = join(homeDir, "plugins");
    mkdirSync(pluginDir, { recursive: true });
    const modulePath = join(pluginDir, "fixture.mjs");
    writeFileSync(modulePath, "// injected\n");
    const configPath = join(homeDir, ".config", "ekatools", "plugins.json");
    mkdirSync(join(configPath, ".."), { recursive: true });
    writeFileSync(
      configPath,
      JSON.stringify({ plugins: [{ name: "fixture-file", path: modulePath }] }),
    );
    const imported: string[] = [];
    const registry = await createDefaultRegistry({
      homeDir,
      env: {},
      importModule: async (url) => {
        imported.push(url);
        return { default: pluginWith() };
      },
    });
    expect(imported).toEqual([expect.stringContaining("fixture.mjs")]);
    expect(registry.getDeployProvider("custom-deploy")?.label).toBe("Custom Deploy");
    expect(registry.listDeployProviders()).toHaveLength(4);
    expect(registry.listPlugins()[0]?.name).toBe("fixture");
    const defaults = await createDefaultRegistry({ homeDir: tempDir(), env: {}, plugins: [] });
    expect(defaults.listDeployProviders()).toHaveLength(3);
    expect(defaults.listPlugins()).toEqual([]);
  });

  it("returns copied metadata arrays", () => {
    const registry = new PluginRegistry({ plugins: [loadedPlugin(pluginWith())] });
    const plugins = registry.listPlugins();
    plugins[0]?.adapters.push("mutated");
    plugins.push({
      name: "x",
      version: "1",
      path: "/x",
      apiVersion: 1,
      adapters: [],
      deployProviders: [],
    });
    expect(registry.listPlugins()).toHaveLength(1);
    expect(registry.listPlugins()[0]?.adapters).toEqual(["custom-agent"]);
    const providers = registry.listDeployProviders();
    providers.pop();
    expect(registry.listDeployProviders()).toHaveLength(4);
  });
});
