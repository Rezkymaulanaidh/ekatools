import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { EkaError } from "@ekatools/shared";
import {
  type EkatoolsPlugin,
  type PluginConfigEntry,
  parseEkatoolsPlugin,
  pluginsConfigSchema,
} from "./types";

export type PluginImport = (url: string) => Promise<unknown>;

export interface LoadConfiguredPluginsOptions {
  homeDir?: string;
  env?: Record<string, string | undefined>;
  importModule?: PluginImport;
}

export interface ConfiguredPluginSource {
  name: string;
  /** Expanded absolute path. */
  path: string;
  enabled: boolean;
  source: "config" | "env";
}

export interface LoadedPlugin {
  plugin: EkatoolsPlugin;
  /** Expanded absolute path of the module. */
  path: string;
  /** Name from plugins.json or generated for env paths. */
  specName: string;
  source: "config" | "env";
}

function configError(message: string, details?: unknown, remediation?: string): EkaError {
  return new EkaError("PLUGIN_CONFIG_INVALID", message, {
    ...(details !== undefined ? { details } : {}),
    ...(remediation !== undefined ? { remediation } : {}),
  });
}

function expandPluginPath(raw: string, homeDir: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw configError("Plugin path cannot be empty");
  }
  if (trimmed === "~") return homeDir;
  if (trimmed.startsWith("~/")) return join(homeDir, trimmed.slice(2));
  return trimmed;
}

function assertAbsolutePluginPath(raw: string, homeDir: string, source: string): string {
  const expanded = expandPluginPath(raw, homeDir);
  if (!isAbsolute(expanded)) {
    throw configError(
      `Plugin path must be absolute or start with ~/: ${raw}`,
      {
        path: raw,
        source,
      },
      "Use an absolute path or ~/ for user-level plugin modules.",
    );
  }
  return expanded;
}

export function pluginConfigPath(
  opts: { homeDir?: string; env?: Record<string, string | undefined> } = {},
): string {
  const homeDir = opts.homeDir ?? homedir();
  const env = opts.env ?? process.env;
  const configDir = env.EKA_CONFIG_DIR?.trim();
  if (configDir !== undefined && configDir.length > 0) {
    return join(configDir, "plugins.json");
  }
  return join(homeDir, ".config", "ekatools", "plugins.json");
}

function parseEnvPluginPaths(raw: string): string[] {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return [];
  if (trimmed.startsWith("[")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (error) {
      throw new EkaError("PLUGIN_CONFIG_INVALID", "EKATOOLS_PLUGIN_PATHS is not valid JSON", {
        cause: error,
        details: { value: raw },
      });
    }
    if (!Array.isArray(parsed) || parsed.some((entry) => typeof entry !== "string")) {
      throw new EkaError(
        "PLUGIN_CONFIG_INVALID",
        "EKATOOLS_PLUGIN_PATHS must be a JSON array of strings",
        { details: { value: raw } },
      );
    }
    return parsed;
  }
  return trimmed.split(":");
}

function readConfigEntries(path: string): PluginConfigEntry[] {
  if (!existsSync(path)) return [];
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    throw new EkaError("PLUGIN_CONFIG_INVALID", `Could not read plugin config ${path}`, {
      cause: error,
      details: { path },
    });
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (error) {
    throw new EkaError("PLUGIN_CONFIG_INVALID", `Plugin config ${path} is not valid JSON`, {
      cause: error,
      details: { path },
      remediation: 'Fix the JSON syntax in plugins.json (expected {"plugins":[...]}).',
    });
  }
  const parsed = pluginsConfigSchema.safeParse(json);
  if (!parsed.success) {
    const issues = parsed.error.issues.map(
      (issue) => `${issue.path.join(".") || "config"}: ${issue.message}`,
    );
    throw new EkaError(
      "PLUGIN_CONFIG_INVALID",
      `Invalid plugin config ${path}: ${issues.join("; ")}`,
      {
        details: { path, issues },
        remediation:
          'Expected {"plugins":[{"name":"...","path":"/abs/or/~/plugin.mjs","enabled":true}]}.',
      },
    );
  }
  return parsed.data.plugins;
}

export function resolveConfiguredPluginSources(
  opts: LoadConfiguredPluginsOptions = {},
): ConfiguredPluginSource[] {
  const homeDir = opts.homeDir ?? homedir();
  const env = opts.env ?? process.env;
  const result: ConfiguredPluginSource[] = [];
  const configPath = pluginConfigPath({ homeDir, env });
  for (const entry of readConfigEntries(configPath)) {
    const path = assertAbsolutePluginPath(entry.path, homeDir, "config");
    result.push({
      name: entry.name,
      path,
      enabled: entry.enabled,
      source: "config",
    });
  }
  const envPaths = parseEnvPluginPaths(env.EKATOOLS_PLUGIN_PATHS ?? "");
  for (const raw of envPaths) {
    const path = assertAbsolutePluginPath(raw, homeDir, "EKATOOLS_PLUGIN_PATHS");
    result.push({
      name: `env:${basename(path)}`,
      path,
      enabled: true,
      source: "env",
    });
  }
  return result;
}

async function resolvePluginExport(moduleValue: unknown): Promise<unknown> {
  if (moduleValue === null || moduleValue === undefined) return moduleValue;
  let candidate: unknown;
  if (typeof moduleValue === "object") {
    const record = moduleValue as Record<string, unknown>;
    if (record.plugin !== undefined) candidate = record.plugin;
    else if (record.default !== undefined) candidate = record.default;
    else if (record.createPlugin !== undefined) candidate = record.createPlugin;
    else candidate = record;
  } else {
    candidate = moduleValue;
  }
  if (typeof candidate === "function") {
    candidate = await (candidate as () => unknown)();
  }
  return candidate;
}

export async function loadPluginFile(
  rawPath: string,
  opts: {
    homeDir?: string;
    importModule?: PluginImport;
    specName?: string;
    source?: "config" | "env";
  } = {},
): Promise<LoadedPlugin> {
  const homeDir = opts.homeDir ?? homedir();
  const path = assertAbsolutePluginPath(rawPath, homeDir, opts.source ?? "config");
  if (!existsSync(path)) {
    throw new EkaError("PLUGIN_LOAD_FAILED", `Plugin module not found: ${path}`, {
      details: { path },
      remediation: "Check the plugin path in plugins.json or EKATOOLS_PLUGIN_PATHS.",
    });
  }
  const importModule: PluginImport =
    opts.importModule ?? ((url: string) => import(/* @vite-ignore */ url));
  let moduleValue: unknown;
  try {
    moduleValue = await importModule(pathToFileURL(path).href);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new EkaError("PLUGIN_LOAD_FAILED", `Failed to import plugin ${path}: ${message}`, {
      cause: error,
      details: { path },
      remediation: "Check the module path, syntax, and dependencies.",
    });
  }
  let exported: unknown;
  try {
    exported = await resolvePluginExport(moduleValue);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new EkaError("PLUGIN_LOAD_FAILED", `Plugin factory failed for ${path}: ${message}`, {
      cause: error,
      details: { path },
    });
  }
  const plugin = parseEkatoolsPlugin(exported, path);
  return {
    plugin,
    path,
    specName: opts.specName ?? plugin.name,
    source: opts.source ?? "config",
  };
}

export async function loadConfiguredPlugins(
  opts: LoadConfiguredPluginsOptions = {},
): Promise<LoadedPlugin[]> {
  const homeDir = opts.homeDir ?? homedir();
  const sources = resolveConfiguredPluginSources(opts).filter((source) => source.enabled);
  const loaded: LoadedPlugin[] = [];
  for (const source of sources) {
    loaded.push(
      await loadPluginFile(source.path, {
        homeDir,
        ...(opts.importModule !== undefined ? { importModule: opts.importModule } : {}),
        specName: source.name,
        source: source.source,
      }),
    );
  }
  return loaded;
}
