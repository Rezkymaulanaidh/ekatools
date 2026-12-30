import { homedir } from "node:os";
import { EkaError } from "@ekatools/shared";
import { createClaudeCodeAdapter } from "../adapters/claude-code";
import {
  ADAPTER_SPECS,
  BUILTIN_ADAPTER_IDS,
  type DetectOptions,
  detectAdapter as detectBuiltinAdapter,
  requireAdapter as requireBuiltinAdapter,
} from "../adapters/detect";
import { createOpencodeAdapter } from "../adapters/opencode";
import type { AdapterId, AdapterInfo, AgentAdapter, BuiltinAdapterId } from "../adapters/types";
import {
  DEPLOY_PROVIDER_SPECS,
  type DeployProviderId,
  type DeployProviderSpec,
  type DetectProviderCliOptions,
  detectDeployProviderSpecCli,
  parseDeployProviderIdWithSpec,
  parseDeployUrlWithSpec,
} from "../deploy/providers";
import { type LoadedPlugin, loadConfiguredPlugins, type PluginImport } from "./loader";
import type { EkatoolsPlugin } from "./types";

export interface PluginInfo {
  name: string;
  version: string;
  path: string;
  apiVersion: 1;
  adapters: string[];
  deployProviders: string[];
}

export interface PluginRegistryOptions {
  builtinAdapters?: AgentAdapter[];
  builtinDeployProviders?: DeployProviderSpec[];
  plugins?: LoadedPlugin[];
}

export interface CreateDefaultRegistryOptions {
  homeDir?: string;
  env?: Record<string, string | undefined>;
  importModule?: PluginImport;
  /** Explicit plugin set; when supplied, configured plugin files are not read. */
  plugins?: LoadedPlugin[];
}

function conflict(kind: "adapter" | "deploy provider", id: string): EkaError {
  return new EkaError("PLUGIN_CONFLICT", `Duplicate ${kind} id "${id}"`, {
    details: { kind, id },
    remediation: "Use a unique plugin ID or remove the conflicting plugin from plugins.json.",
  });
}

function createBuiltinAdapter(id: BuiltinAdapterId): AgentAdapter {
  const spec = ADAPTER_SPECS[id];
  if (id === "opencode" || id === "claude-code") {
    const base =
      id === "opencode"
        ? createOpencodeAdapter({ binary: spec.binary })
        : createClaudeCodeAdapter({ binary: spec.binary });
    return {
      id,
      binary: spec.binary,
      detect: () => detectBuiltinAdapter(id),
      run: (input) => base.run(input),
    };
  }
  return {
    id,
    binary: spec.binary,
    detect: () => detectBuiltinAdapter(id),
    async run() {
      throw new EkaError(
        "ADAPTER_NOT_IMPLEMENTED",
        `Agent adapter "${id}" cannot execute runs in this build`,
        { details: { adapter: id }, remediation: `Use builtin, opencode, or claude-code.` },
      );
    },
  };
}

export class PluginRegistry {
  private readonly adapters = new Map<string, AgentAdapter>();
  private readonly providers = new Map<string, DeployProviderSpec>();
  private readonly builtinAdapterIds = new Set<string>();
  private readonly pluginInfos: PluginInfo[] = [];

  constructor(opts: PluginRegistryOptions = {}) {
    if (opts.builtinAdapters === undefined) {
      for (const id of BUILTIN_ADAPTER_IDS) {
        const adapter = createBuiltinAdapter(id);
        this.adapters.set(adapter.id, adapter);
        this.builtinAdapterIds.add(adapter.id);
      }
    } else {
      for (const adapter of opts.builtinAdapters) {
        if (this.adapters.has(adapter.id)) throw conflict("adapter", adapter.id);
        this.adapters.set(adapter.id, adapter);
      }
    }
    const builtinProviders = opts.builtinDeployProviders ?? Object.values(DEPLOY_PROVIDER_SPECS);
    for (const spec of builtinProviders) {
      if (this.providers.has(spec.id)) throw conflict("deploy provider", spec.id);
      this.providers.set(spec.id, spec);
    }
    for (const loaded of opts.plugins ?? []) {
      this.registerPlugin(loaded);
    }
  }

  private registerPlugin(loaded: LoadedPlugin): void {
    const plugin: EkatoolsPlugin = loaded.plugin;
    const adapters = plugin.adapters ?? [];
    const deployProviders = plugin.deployProviders ?? [];
    for (const adapter of adapters) {
      if (this.adapters.has(adapter.id)) throw conflict("adapter", adapter.id);
    }
    for (const provider of deployProviders) {
      if (this.providers.has(provider.id)) throw conflict("deploy provider", provider.id);
    }
    for (const adapter of adapters) {
      this.adapters.set(adapter.id, adapter);
    }
    for (const provider of deployProviders) {
      this.providers.set(provider.id, provider);
    }
    this.pluginInfos.push({
      name: plugin.name,
      version: plugin.version,
      path: loaded.path,
      apiVersion: plugin.apiVersion,
      adapters: adapters.map((adapter) => adapter.id),
      deployProviders: deployProviders.map((provider) => provider.id),
    });
  }

  listPlugins(): PluginInfo[] {
    return this.pluginInfos.map((info) => ({
      ...info,
      adapters: [...info.adapters],
      deployProviders: [...info.deployProviders],
    }));
  }

  getAdapter(id: AdapterId): AgentAdapter | undefined {
    return this.adapters.get(id);
  }

  async detectAdapter(id: AdapterId, opts: DetectOptions = {}): Promise<AdapterInfo> {
    if (this.builtinAdapterIds.has(id)) return detectBuiltinAdapter(id, opts);
    const adapter = this.adapters.get(id);
    if (adapter === undefined) {
      throw new EkaError("ADAPTER_NOT_FOUND", `Adapter "${id}" is not registered`, {
        details: { adapter: id, available: [...this.adapters.keys()] },
        remediation: "Run `eka adapters` to list available adapters.",
      });
    }
    return adapter.detect();
  }

  async listAdapters(opts: DetectOptions = {}): Promise<AdapterInfo[]> {
    return Promise.all([...this.adapters.keys()].map((id) => this.detectAdapter(id, opts)));
  }

  async detectAllAdapters(opts: DetectOptions = {}): Promise<AdapterInfo[]> {
    return this.listAdapters(opts);
  }

  async requireAdapter(id: AdapterId, opts: DetectOptions = {}): Promise<AdapterInfo> {
    if (this.builtinAdapterIds.has(id)) return requireBuiltinAdapter(id, opts);
    const adapter = this.adapters.get(id);
    if (adapter === undefined) {
      throw new EkaError("ADAPTER_NOT_FOUND", `Adapter "${id}" is not registered`, {
        details: { adapter: id },
        remediation: "Run `eka adapters` to list available adapters.",
      });
    }
    const info = await adapter.detect();
    if (!info.available) {
      const hint = info.installHint.length > 0 ? ` Install it with: ${info.installHint}` : "";
      throw new EkaError(
        "ADAPTER_NOT_FOUND",
        `Adapter "${id}" is not installed: ${info.binary} not found on PATH.${hint}`,
        {
          details: { adapter: id, binary: info.binary },
          remediation: info.installHint,
        },
      );
    }
    return info;
  }

  listDeployProviders(): DeployProviderSpec[] {
    return [...this.providers.values()];
  }

  getDeployProvider(id: DeployProviderId): DeployProviderSpec | undefined {
    return this.providers.get(id);
  }

  private requireDeployProvider(id: DeployProviderId): DeployProviderSpec {
    const spec = this.providers.get(id);
    if (spec === undefined) {
      throw new EkaError("VALIDATION_ERROR", `Unknown deploy provider: ${id}`, {
        details: { provider: id, supported: [...this.providers.keys()] },
        remediation: "Choose a provider from `eka deploy providers` or configure a plugin.",
      });
    }
    return spec;
  }

  async detectDeployProviderCli(
    id: DeployProviderId,
    opts: DetectProviderCliOptions = {},
  ): Promise<{ available: boolean; version: string | null }> {
    const spec = this.requireDeployProvider(id);
    return detectDeployProviderSpecCli(spec, opts);
  }

  parseDeployUrl(output: string, id: DeployProviderId): string | null {
    const spec = this.requireDeployProvider(id);
    return parseDeployUrlWithSpec(output, spec);
  }

  parseDeployProviderId(output: string, id: DeployProviderId): string | null {
    const spec = this.requireDeployProvider(id);
    return parseDeployProviderIdWithSpec(output, spec);
  }
}

export function createBuiltinRegistry(): PluginRegistry {
  return new PluginRegistry();
}

export async function createDefaultRegistry(
  opts: CreateDefaultRegistryOptions = {},
): Promise<PluginRegistry> {
  const plugins =
    opts.plugins ??
    (await loadConfiguredPlugins({
      ...(opts.homeDir !== undefined ? { homeDir: opts.homeDir ?? homedir() } : {}),
      ...(opts.env !== undefined ? { env: opts.env } : {}),
      ...(opts.importModule !== undefined ? { importModule: opts.importModule } : {}),
    }));
  return new PluginRegistry({ plugins });
}
