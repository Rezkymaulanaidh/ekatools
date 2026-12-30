import { EkaError } from "@ekatools/shared";
import { z } from "zod";
import type { AgentAdapter } from "../adapters/types";
import type { DeployProviderSpec } from "../deploy/providers";

export const PLUGIN_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/;

export interface PluginConfigEntry {
  name: string;
  path: string;
  enabled: boolean;
}

export interface PluginsConfig {
  plugins: PluginConfigEntry[];
}

export const pluginsConfigSchema = z.strictObject({
  plugins: z
    .array(
      z.strictObject({
        name: z.string().trim().min(1).max(100),
        path: z.string().trim().min(1),
        enabled: z.boolean().default(true),
      }),
    )
    .default([]),
});

export interface EkatoolsPlugin {
  apiVersion: 1;
  name: string;
  version: string;
  adapters?: AgentAdapter[];
  deployProviders?: DeployProviderSpec[];
}

const nonEmptyString = z.string().trim().min(1);
const idSchema = z
  .string()
  .trim()
  .regex(PLUGIN_ID_PATTERN, "Plugin IDs must be lowercase slugs (a-z, 0-9, _ and -)");

const functionSchema = z.custom<(...args: never[]) => unknown>(
  (value) => typeof value === "function",
  { message: "Expected a function" },
);

const adapterSchema = z.strictObject({
  id: idSchema,
  binary: nonEmptyString,
  detect: functionSchema,
  run: functionSchema,
});

const deployProviderSchema = z.strictObject({
  id: idSchema,
  label: nonEmptyString,
  cliBinary: nonEmptyString,
  tokenEnvKey: nonEmptyString,
  extraConfigKeys: z.array(nonEmptyString),
  defaultOutputDir: nonEmptyString,
  buildArgs: functionSchema,
  uploadArgs: functionSchema,
  urlPattern: z.custom<RegExp>((value) => value instanceof RegExp, {
    message: "urlPattern must be a RegExp",
  }),
  statusApi: functionSchema.optional(),
  rollbackConfigKeys: z.array(nonEmptyString),
  rollbackApi: functionSchema,
  deployIdPattern: z
    .custom<RegExp>((value) => value instanceof RegExp, {
      message: "deployIdPattern must be a RegExp",
    })
    .optional(),
});

export const ekatoolsPluginSchema = z.strictObject({
  apiVersion: z.literal(1),
  name: z.string().trim().min(1).max(100),
  version: z.string().trim().min(1).max(100),
  adapters: z.array(adapterSchema).optional(),
  deployProviders: z.array(deployProviderSchema).optional(),
});

export function parseEkatoolsPlugin(input: unknown, context?: string): EkatoolsPlugin {
  const suffix = context === undefined ? "" : ` (${context})`;
  const parsed = ekatoolsPluginSchema.safeParse(input);
  if (!parsed.success) {
    const issues = parsed.error.issues.map(
      (issue) => `${issue.path.join(".") || "plugin"}: ${issue.message}`,
    );
    throw new EkaError(
      "PLUGIN_LOAD_FAILED",
      `Invalid ekatools plugin${suffix}: ${issues.join("; ")}`,
      {
        details: { issues },
        remediation:
          "Export a plugin object with apiVersion: 1 and valid adapters/deployProviders.",
      },
    );
  }
  const adapters = parsed.data.adapters ?? [];
  const deployProviders = parsed.data.deployProviders ?? [];
  const adapterIds = new Set<string>();
  for (const adapter of adapters) {
    if (adapterIds.has(adapter.id)) {
      throw new EkaError(
        "PLUGIN_LOAD_FAILED",
        `Plugin${suffix} declares duplicate adapter id "${adapter.id}"`,
        { details: { adapter: adapter.id } },
      );
    }
    adapterIds.add(adapter.id);
  }
  const providerIds = new Set<string>();
  for (const provider of deployProviders) {
    if (providerIds.has(provider.id)) {
      throw new EkaError(
        "PLUGIN_LOAD_FAILED",
        `Plugin${suffix} declares duplicate deploy provider id "${provider.id}"`,
        { details: { provider: provider.id } },
      );
    }
    providerIds.add(provider.id);
  }
  return {
    apiVersion: 1,
    name: parsed.data.name,
    version: parsed.data.version,
    ...(parsed.data.adapters !== undefined
      ? { adapters: parsed.data.adapters as AgentAdapter[] }
      : {}),
    ...(parsed.data.deployProviders !== undefined
      ? { deployProviders: parsed.data.deployProviders as DeployProviderSpec[] }
      : {}),
  };
}
