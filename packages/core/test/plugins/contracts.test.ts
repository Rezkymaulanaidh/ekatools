import { describe, expect, it } from "vitest";
import * as pluginLoader from "../../src/plugins/loader";
import * as pluginRegistry from "../../src/plugins/registry";
import * as pluginTypes from "../../src/plugins/types";
import {
  ekatoolsPluginSchema,
  PLUGIN_ID_PATTERN,
  parseEkatoolsPlugin,
  pluginsConfigSchema,
} from "../../src/plugins/types";

function minimalPlugin() {
  return { apiVersion: 1 as const, name: "contract-plugin", version: "1.0.0" };
}

function fullPlugin() {
  return {
    ...minimalPlugin(),
    adapters: [
      {
        id: "contract-agent",
        binary: "contract-agent",
        async detect() {
          return {
            id: "contract-agent",
            binary: "contract-agent",
            available: true,
            version: "1.0.0",
            flags: [],
            installHint: "",
          };
        },
        async run() {
          return { status: "succeeded" as const, exitCode: 0, durationMs: 1 };
        },
      },
    ],
    deployProviders: [
      {
        id: "contract-deploy",
        label: "Contract Deploy",
        cliBinary: "contract-deploy",
        tokenEnvKey: "CONTRACT_DEPLOY_TOKEN",
        extraConfigKeys: ["CONTRACT_DEPLOY_PROJECT"],
        defaultOutputDir: "dist",
        buildArgs: () => ["bun", "run", "build"],
        uploadArgs: () => ["dist"],
        urlPattern: /https:\/\/[^\s]+\.example\.app/,
        rollbackConfigKeys: ["CONTRACT_DEPLOY_PROJECT"],
        rollbackApi: () => "https://api.example.app/rollback",
        statusApi: () => "https://api.example.app/status",
        deployIdPattern: /Deployment ID:\s*(\S+)/,
      },
    ],
  };
}

describe("contract: plugin API v1", () => {
  it("pins the public runtime export surface", () => {
    const surface = {
      types: Object.keys(pluginTypes).sort(),
      loader: Object.keys(pluginLoader).sort(),
      registry: Object.keys(pluginRegistry).sort(),
    };
    expect(surface).toMatchInlineSnapshot(`
      {
        "loader": [
          "loadConfiguredPlugins",
          "loadPluginFile",
          "pluginConfigPath",
          "resolveConfiguredPluginSources",
        ],
        "registry": [
          "PluginRegistry",
          "createBuiltinRegistry",
          "createDefaultRegistry",
        ],
        "types": [
          "PLUGIN_ID_PATTERN",
          "ekatoolsPluginSchema",
          "parseEkatoolsPlugin",
          "pluginsConfigSchema",
        ],
      }
    `);
  });

  it("pins the v1 plugin and config shapes", () => {
    expect(Object.keys(ekatoolsPluginSchema.shape).sort()).toMatchInlineSnapshot(`
      [
        "adapters",
        "apiVersion",
        "deployProviders",
        "name",
        "version",
      ]
    `);
    const minimal = parseEkatoolsPlugin(minimalPlugin());
    expect(minimal).toMatchInlineSnapshot(`
      {
        "apiVersion": 1,
        "name": "contract-plugin",
        "version": "1.0.0",
      }
    `);
    const full = parseEkatoolsPlugin(fullPlugin());
    expect(Object.keys(full).sort()).toMatchInlineSnapshot(`
      [
        "adapters",
        "apiVersion",
        "deployProviders",
        "name",
        "version",
      ]
    `);
    expect(Object.keys(full.adapters?.[0] ?? {}).sort()).toMatchInlineSnapshot(`
      [
        "binary",
        "detect",
        "id",
        "run",
      ]
    `);
    expect(Object.keys(full.deployProviders?.[0] ?? {}).sort()).toMatchInlineSnapshot(`
      [
        "buildArgs",
        "cliBinary",
        "defaultOutputDir",
        "deployIdPattern",
        "extraConfigKeys",
        "id",
        "label",
        "rollbackApi",
        "rollbackConfigKeys",
        "statusApi",
        "tokenEnvKey",
        "uploadArgs",
        "urlPattern",
      ]
    `);

    expect(
      pluginsConfigSchema.parse({
        plugins: [{ name: "contract-plugin", path: "~/contract-plugin.mjs" }],
      }),
    ).toMatchInlineSnapshot(`
      {
        "plugins": [
          {
            "enabled": true,
            "name": "contract-plugin",
            "path": "~/contract-plugin.mjs",
          },
        ],
      }
    `);
    expect(PLUGIN_ID_PATTERN.test("contract-agent_1")).toBe(true);
    expect(PLUGIN_ID_PATTERN.test("Contract Agent")).toBe(false);
    expect(PLUGIN_ID_PATTERN.test("a".repeat(49))).toBe(false);
  });

  it("rejects undeclared capability fields and malformed v1 contributions", () => {
    expect(ekatoolsPluginSchema.safeParse({ ...minimalPlugin(), capabilities: [] }).success).toBe(
      false,
    );
    expect(ekatoolsPluginSchema.safeParse({ ...minimalPlugin(), apiVersion: 2 }).success).toBe(
      false,
    );
    expect(
      pluginsConfigSchema.safeParse({
        plugins: [{ name: "p", path: "/abs", extra: true }],
      }).success,
    ).toBe(false);
    expect(() =>
      pluginLoader.resolveConfiguredPluginSources({
        homeDir: "/nonexistent-contract-home",
        env: { EKATOOLS_PLUGIN_PATHS: "relative.mjs" },
      }),
    ).toThrowError(/absolute or start with ~\//);

    const basePlugin = fullPlugin();
    const firstAdapter = basePlugin.adapters[0];
    const firstProvider = basePlugin.deployProviders[0];
    if (!firstAdapter || !firstProvider) throw new Error("fixture missing contributions");

    const duplicateAdapters = {
      ...basePlugin,
      adapters: [...basePlugin.adapters, { ...firstAdapter }],
    };
    expect(() => parseEkatoolsPlugin(duplicateAdapters)).toThrowError(/duplicate adapter id/);

    const duplicateProviders = {
      ...basePlugin,
      deployProviders: [...basePlugin.deployProviders, { ...firstProvider }],
    };
    expect(() => parseEkatoolsPlugin(duplicateProviders)).toThrowError(
      /duplicate deploy provider id/,
    );

    const badProvider = {
      ...basePlugin,
      deployProviders: [{ ...firstProvider, urlPattern: "not-a-regexp" as unknown as RegExp }],
    };
    expect(() => parseEkatoolsPlugin(badProvider)).toThrowError(/urlPattern must be a RegExp/);
  });
});
