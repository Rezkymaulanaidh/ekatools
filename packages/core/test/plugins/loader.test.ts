import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EkaError } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  loadConfiguredPlugins,
  loadPluginFile,
  pluginConfigPath,
  resolveConfiguredPluginSources,
} from "../../src/plugins/loader";
import { makeTempDir, removeDir } from "../helpers";

const tempDirs: string[] = [];

function tempDir(prefix = "eka-plugin-loader-"): string {
  const dir = makeTempDir(prefix);
  tempDirs.push(dir);
  return dir;
}

function adapter(overrides: Record<string, unknown> = {}) {
  return {
    id: "custom-agent",
    binary: "custom-agent",
    detect: async () => ({
      id: "custom-agent",
      binary: "custom-agent",
      available: true,
      version: "1.0.0",
      flags: [],
      installHint: "install custom-agent",
    }),
    run: async () => ({ status: "succeeded", exitCode: 0, durationMs: 1 }),
    ...overrides,
  };
}

function provider(overrides: Record<string, unknown> = {}) {
  return {
    id: "custom-deploy",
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
    ...overrides,
  };
}

function plugin(overrides: Record<string, unknown> = {}) {
  return {
    apiVersion: 1,
    name: "fixture-plugin",
    version: "1.2.3",
    adapters: [adapter()],
    deployProviders: [provider()],
    ...overrides,
  };
}

function writeConfig(homeDir: string, content: unknown): string {
  const path = pluginConfigPath({ homeDir, env: {} });
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
  return path;
}

function dummyModule(dir: string, name = "plugin.mjs"): string {
  const path = join(dir, name);
  writeFileSync(path, "// injected in tests\n");
  return path;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) removeDir(dir);
});

describe("plugin loader", () => {
  it("loads a real temp .mjs default export", async () => {
    const dir = tempDir();
    const path = join(dir, "real-plugin.mjs");
    writeFileSync(
      path,
      `export default {
  apiVersion: 1,
  name: "real-plugin",
  version: "2.0.0",
  adapters: [{
    id: "real-agent",
    binary: "real-agent",
    detect: async () => ({ id: "real-agent", binary: "real-agent", available: false, version: null, flags: [], installHint: "install real-agent" }),
    run: async () => ({ status: "succeeded", exitCode: 0, durationMs: 1 }),
  }],
  deployProviders: [{
    id: "real-deploy",
    label: "Real Deploy",
    cliBinary: "real-deploy",
    tokenEnvKey: "REAL_TOKEN",
    extraConfigKeys: [],
    defaultOutputDir: "dist",
    buildArgs: () => ["bun", "run", "build"],
    uploadArgs: () => ["deploy"],
    urlPattern: /https:\\/\\/[^\\s]+\\.example\\.app/,
    rollbackConfigKeys: [],
    rollbackApi: () => null,
  }],
};
`,
    );
    const loaded = await loadPluginFile(path);
    expect(loaded.path).toBe(path);
    expect(loaded.plugin.name).toBe("real-plugin");
    expect(loaded.plugin.version).toBe("2.0.0");
    expect(loaded.plugin.adapters?.[0]?.id).toBe("real-agent");
    expect(loaded.plugin.deployProviders?.[0]?.id).toBe("real-deploy");
  });

  it("accepts named plugin and createPlugin factory exports", async () => {
    const dir = tempDir();
    const path = dummyModule(dir);
    const named = await loadPluginFile(path, {
      importModule: async () => ({ plugin: plugin({ name: "named-plugin" }) }),
    });
    expect(named.plugin.name).toBe("named-plugin");
    const factory = await loadPluginFile(path, {
      importModule: async () => ({ createPlugin: () => plugin({ name: "factory-plugin" }) }),
    });
    expect(factory.plugin.name).toBe("factory-plugin");
    const defaultFactory = await loadPluginFile(path, {
      importModule: async () => ({ default: async () => plugin({ name: "default-factory" }) }),
    });
    expect(defaultFactory.plugin.name).toBe("default-factory");
  });

  it("rejects invalid apiVersion and missing runtime methods", async () => {
    const dir = tempDir();
    const path = dummyModule(dir);
    await expect(
      loadPluginFile(path, { importModule: async () => plugin({ apiVersion: 2 }) }),
    ).rejects.toMatchObject({ code: "PLUGIN_LOAD_FAILED" });
    await expect(
      loadPluginFile(path, {
        importModule: async () => plugin({ adapters: [{ ...adapter(), detect: "nope" }] }),
      }),
    ).rejects.toMatchObject({ code: "PLUGIN_LOAD_FAILED" });
    await expect(
      loadPluginFile(path, {
        importModule: async () =>
          plugin({ deployProviders: [{ ...provider(), uploadArgs: undefined }] }),
      }),
    ).rejects.toMatchObject({ code: "PLUGIN_LOAD_FAILED" });
    await expect(
      loadPluginFile(path, {
        importModule: async () => null,
      }),
    ).rejects.toMatchObject({ code: "PLUGIN_LOAD_FAILED" });
  });

  it("rejects duplicate ids within one plugin and failing factories", async () => {
    const dir = tempDir();
    const path = dummyModule(dir);
    await expect(
      loadPluginFile(path, {
        importModule: async () =>
          plugin({ adapters: [adapter(), adapter({ id: "custom-agent" })] }),
      }),
    ).rejects.toMatchObject({ code: "PLUGIN_LOAD_FAILED" });
    await expect(
      loadPluginFile(path, {
        importModule: async () =>
          plugin({ deployProviders: [provider(), provider({ id: "custom-deploy" })] }),
      }),
    ).rejects.toMatchObject({ code: "PLUGIN_LOAD_FAILED" });
    await expect(
      loadPluginFile(path, {
        importModule: async () => ({
          createPlugin: () => {
            throw new Error("factory exploded");
          },
        }),
      }),
    ).rejects.toMatchObject({ code: "PLUGIN_LOAD_FAILED" });
  });

  it("wraps syntax errors and missing files as PLUGIN_LOAD_FAILED", async () => {
    const dir = tempDir();
    const broken = join(dir, "broken.mjs");
    writeFileSync(broken, "export default {");
    await expect(loadPluginFile(broken)).rejects.toMatchObject({ code: "PLUGIN_LOAD_FAILED" });
    const missing = join(dir, "missing.mjs");
    await expect(loadPluginFile(missing)).rejects.toMatchObject({ code: "PLUGIN_LOAD_FAILED" });
  });

  it("reads user config, skips disabled entries, and expands ~/", async () => {
    const homeDir = tempDir();
    const pluginDir = join(homeDir, "plugins");
    mkdirSync(pluginDir, { recursive: true });
    const path = join(pluginDir, "one.mjs");
    writeFileSync(path, "// fake\n");
    writeConfig(homeDir, {
      plugins: [
        { name: "enabled", path: "~/plugins/one.mjs", enabled: true },
        { name: "disabled", path: "/does/not/exist.mjs", enabled: false },
      ],
    });
    const imported: string[] = [];
    const loaded = await loadConfiguredPlugins({
      homeDir,
      env: {},
      importModule: async (url) => {
        imported.push(url);
        return plugin();
      },
    });
    expect(loaded).toHaveLength(1);
    expect(loaded[0]?.path).toBe(path);
    expect(loaded[0]?.specName).toBe("enabled");
    expect(imported[0]).toContain("one.mjs");
    const sources = resolveConfiguredPluginSources({ homeDir, env: {} });
    expect(sources[1]).toMatchObject({ enabled: false, source: "config" });
  });

  it("supports EKA_CONFIG_DIR and EKATOOLS_PLUGIN_PATHS in colon and JSON forms", async () => {
    const homeDir = tempDir();
    const configDir = tempDir();
    const first = dummyModule(tempDir(), "first.mjs");
    const second = dummyModule(tempDir(), "second.mjs");
    const configPath = join(configDir, "plugins.json");
    writeFileSync(configPath, JSON.stringify({ plugins: [{ name: "config", path: first }] }));
    expect(pluginConfigPath({ homeDir, env: { EKA_CONFIG_DIR: configDir } })).toBe(configPath);

    const colon = await loadConfiguredPlugins({
      homeDir,
      env: { EKA_CONFIG_DIR: configDir, EKATOOLS_PLUGIN_PATHS: `${second}:${first}` },
      importModule: async () => plugin({ name: "loaded" }),
    });
    expect(colon.map((entry) => entry.source)).toEqual(["config", "env", "env"]);
    expect(colon).toHaveLength(3);

    const json = await loadConfiguredPlugins({
      homeDir,
      env: { EKATOOLS_PLUGIN_PATHS: JSON.stringify([second]) },
      importModule: async () => plugin({ name: "json-loaded" }),
    });
    expect(json).toHaveLength(1);
    expect(json[0]?.source).toBe("env");
    expect(json[0]?.path).toBe(second);
  });

  it("rejects invalid config JSON/schema and relative paths", () => {
    const homeDir = tempDir();
    const configPath = writeConfig(homeDir, "{ not json");
    expect(() => resolveConfiguredPluginSources({ homeDir, env: {} })).toThrow(EkaError);
    try {
      resolveConfiguredPluginSources({ homeDir, env: {} });
    } catch (error) {
      expect((error as EkaError).code).toBe("PLUGIN_CONFIG_INVALID");
    }
    writeConfig(homeDir, { plugins: [{ name: "bad", path: 123 }] });
    expect(() => resolveConfiguredPluginSources({ homeDir, env: {} })).toThrow(
      /Invalid plugin config/i,
    );
    writeConfig(homeDir, { plugins: [{ name: "rel", path: "plugins/one.mjs" }] });
    expect(() => resolveConfiguredPluginSources({ homeDir, env: {} })).toThrow(/absolute|~\//i);
    writeConfig(homeDir, { plugins: [] });
    expect(() =>
      resolveConfiguredPluginSources({ homeDir, env: { EKATOOLS_PLUGIN_PATHS: "relative.mjs" } }),
    ).toThrow(/absolute|~\//i);
    expect(() =>
      resolveConfiguredPluginSources({ homeDir, env: { EKATOOLS_PLUGIN_PATHS: "[broken" } }),
    ).toThrow(/valid JSON/i);
    expect(() =>
      resolveConfiguredPluginSources({ homeDir, env: { EKATOOLS_PLUGIN_PATHS: "[1,2]" } }),
    ).toThrow(/array of strings/i);
    expect(configPath).toContain("plugins.json");
  });

  it("does not auto-load project-local plugin files", async () => {
    const homeDir = tempDir();
    const projectDir = tempDir("eka-plugin-project-");
    const local = join(projectDir, "plugins.mjs");
    writeFileSync(local, "export default {};\n");
    mkdirSync(join(projectDir, ".ekatools"), { recursive: true });
    writeFileSync(join(projectDir, ".ekatools", "plugins.json"), JSON.stringify({ plugins: [] }));
    expect(await loadConfiguredPlugins({ homeDir, env: {} })).toEqual([]);
  });
});
