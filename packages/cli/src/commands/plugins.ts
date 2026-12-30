import { isAbsolute, resolve } from "node:path";
import { createDefaultRegistry, loadPluginFile, type PluginInfo } from "@ekatools/core";
import type { Command } from "commander";
import { type CliContext, writeHuman, writeJson } from "../context";

export interface PluginValidationResult {
  valid: true;
  path: string;
  name: string;
  version: string;
  apiVersion: 1;
  adapters: string[];
  deployProviders: string[];
}

function formatPluginInfo(plugin: PluginInfo): string {
  const lines = [
    `${plugin.name}@${plugin.version} (apiVersion ${plugin.apiVersion})`,
    `  Path: ${plugin.path}`,
    `  Adapters: ${plugin.adapters.length > 0 ? plugin.adapters.join(", ") : "none"}`,
    `  Deploy providers: ${
      plugin.deployProviders.length > 0 ? plugin.deployProviders.join(", ") : "none"
    }`,
  ];
  return lines.join("\n");
}

export function registerPluginsCommand(program: Command, ctx: CliContext): void {
  const plugins = program
    .command("plugins")
    .description("Inspect and validate user-level ekatools plugins");

  plugins
    .command("list")
    .description("List configured plugins and the adapters or deploy providers they contribute")
    .action(async () => {
      const registry = await createDefaultRegistry({
        homeDir: ctx.io.homeDir,
        env: ctx.io.env,
      });
      const entries = registry.listPlugins();
      if (ctx.json) {
        writeJson(ctx, { plugins: entries });
        return;
      }
      if (entries.length === 0) {
        writeHuman(ctx, "No plugins loaded.");
        return;
      }
      writeHuman(ctx, entries.map(formatPluginInfo).join("\n\n"));
    });

  plugins
    .command("validate <path>")
    .description("Load and validate a single plugin module without listing it globally")
    .action(async (rawPath: string) => {
      const input =
        rawPath.startsWith("~") || isAbsolute(rawPath) ? rawPath : resolve(ctx.io.cwd, rawPath);
      const loaded = await loadPluginFile(input, { homeDir: ctx.io.homeDir });
      const plugin = loaded.plugin;
      const result: PluginValidationResult = {
        valid: true,
        path: loaded.path,
        name: plugin.name,
        version: plugin.version,
        apiVersion: plugin.apiVersion,
        adapters: (plugin.adapters ?? []).map((adapter) => adapter.id),
        deployProviders: (plugin.deployProviders ?? []).map((provider) => provider.id),
      };
      if (ctx.json) {
        writeJson(ctx, result);
        return;
      }
      writeHuman(
        ctx,
        [
          `Valid plugin: ${result.name}@${result.version} (apiVersion ${result.apiVersion})`,
          `  Path: ${result.path}`,
          `  Adapters: ${result.adapters.length > 0 ? result.adapters.join(", ") : "none"}`,
          `  Deploy providers: ${
            result.deployProviders.length > 0 ? result.deployProviders.join(", ") : "none"
          }`,
        ].join("\n"),
      );
    });
}
