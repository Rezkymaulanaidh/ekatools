import { homedir } from "node:os";
import { join } from "node:path";
import { EkaError } from "@ekatools/shared";
import {
  BUILTIN_PROVIDER_IDS,
  getProviderSpec,
  getProviderSpecs,
  type ProviderSpec,
} from "./custom-providers";
import { readEnvFile, writeEnvVars } from "./env-file";

export {
  addCustomProvider,
  BUILTIN_PROVIDER_IDS,
  type BuiltinProviderOverride,
  type BuiltinProviderOverrideInput,
  type CustomProviderInput,
  type CustomProviderSpec,
  clearBuiltinProviderOverride,
  customProvidersPath,
  getProviderSpec,
  getProviderSpecs,
  PROVIDER_SPECS,
  type ProviderProtocol,
  type ProviderSpec,
  providerSpecsFor,
  readCustomProviders,
  removeCustomProvider,
  setBuiltinProviderOverride,
  updateCustomProvider,
  writeCustomProviders,
} from "./custom-providers";

export type ProviderId = string;

export function maskSecret(secret: string): string {
  if (secret.length <= 8) {
    return "*".repeat(secret.length);
  }
  return `${secret.slice(0, 4)}…${secret.slice(-4)} (len ${secret.length})`;
}

export type KeySource = "env" | "project" | "user" | "missing";

export interface ResolveKeyOptions {
  projectRoot: string;
  env?: Record<string, string | undefined>;
  homeDir?: string;
}

export interface ResolvedApiKey {
  key: string | null;
  source: KeySource;
}

export interface ProviderKeyStatus {
  provider: string;
  envKey: string;
  configured: boolean;
  source: KeySource;
  masked: string | null;
}

function requireSpec(provider: string, homeDir: string): ProviderSpec {
  const spec = getProviderSpec(provider, homeDir);
  if (!spec) {
    throw new EkaError("NOT_FOUND", `Unknown provider "${provider}"`);
  }
  return spec;
}

function rejectKeychainReference(spec: ProviderSpec, value: string): void {
  if (!value.startsWith("EKA_KEYCHAIN:")) return;
  throw new EkaError("AUTH_MISSING_KEY", "OS keychain references are not supported yet", {
    remediation: `Set ${spec.envKey} in the process environment, .ekatools/.env.local, or ~/.config/ekatools/.env.`,
  });
}

export function resolveApiKey(provider: ProviderId, opts: ResolveKeyOptions): ResolvedApiKey {
  const homeDir = opts.homeDir ?? homedir();
  const spec = requireSpec(provider, homeDir);
  const env = opts.env ?? process.env;

  const envValue = env[spec.envKey];
  if (envValue !== undefined && envValue.length > 0) {
    rejectKeychainReference(spec, envValue);
    return { key: envValue, source: "env" };
  }

  const projectEnv = readEnvFile(join(opts.projectRoot, ".ekatools", ".env.local"));
  const projectValue = projectEnv[spec.envKey];
  if (projectValue !== undefined && projectValue.length > 0) {
    rejectKeychainReference(spec, projectValue);
    return { key: projectValue, source: "project" };
  }

  const userEnv = readEnvFile(join(homeDir, ".config", "ekatools", ".env"));
  const userValue = userEnv[spec.envKey];
  if (userValue !== undefined && userValue.length > 0) {
    rejectKeychainReference(spec, userValue);
    return { key: userValue, source: "user" };
  }

  return { key: null, source: "missing" };
}

export function setProviderKey(
  provider: ProviderId,
  key: string,
  opts: { projectRoot: string; homeDir?: string },
): { masked: string } {
  const trimmed = key.trim();
  if (trimmed.length === 0) {
    throw new EkaError("VALIDATION_ERROR", "API key must not be empty");
  }
  const homeDir = opts.homeDir ?? homedir();
  const spec = requireSpec(provider, homeDir);
  writeEnvVars(join(opts.projectRoot, ".ekatools", ".env.local"), { [spec.envKey]: trimmed });
  return { masked: maskSecret(trimmed) };
}

export function removeProviderKey(
  provider: ProviderId,
  opts: { projectRoot: string; homeDir?: string },
): boolean {
  const homeDir = opts.homeDir ?? homedir();
  const spec = requireSpec(provider, homeDir);
  const envPath = join(opts.projectRoot, ".ekatools", ".env.local");
  const existing = readEnvFile(envPath);
  if (!(spec.envKey in existing)) return false;
  writeEnvVars(envPath, { [spec.envKey]: null });
  return true;
}

export function listProviderKeyStatus(opts: ResolveKeyOptions): ProviderKeyStatus[] {
  const homeDir = opts.homeDir ?? homedir();
  const specs = getProviderSpecs(homeDir);
  return Object.values(specs).map((spec) => {
    const resolved = resolveApiKey(spec.id, { ...opts, homeDir });
    return {
      provider: spec.id,
      envKey: spec.envKey,
      configured: resolved.key !== null,
      source: resolved.source,
      masked: resolved.key !== null ? maskSecret(resolved.key) : null,
    };
  });
}

export { BUILTIN_PROVIDER_IDS as BUILTIN_PROVIDER_IDS_LIST };
export type BuiltinProviderId = (typeof BUILTIN_PROVIDER_IDS)[number];
