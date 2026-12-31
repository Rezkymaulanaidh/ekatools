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
import { createSystemKeychainBackend, type KeychainBackend } from "./keychain";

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
export const KEYCHAIN_REFERENCE_PREFIX = "EKA_KEYCHAIN:";

export function maskSecret(secret: string): string {
  if (secret.length <= 8) {
    return "*".repeat(secret.length);
  }
  return `${secret.slice(0, 4)}…${secret.slice(-4)} (len ${secret.length})`;
}

export type KeySource = "env" | "project" | "user" | "keychain" | "missing";

export interface ResolveKeyOptions {
  projectRoot: string;
  env?: Record<string, string | undefined>;
  homeDir?: string;
  keychain?: KeychainBackend;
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

export interface SetProviderKeyOptions {
  projectRoot: string;
  homeDir?: string;
  keychain?: KeychainBackend;
}

export interface SetProviderKeyResult {
  masked: string;
  storage: "keychain" | "env";
  fallbackReason?: string;
}

export interface RemoveProviderKeyOptions {
  projectRoot: string;
  homeDir?: string;
  keychain?: KeychainBackend;
}

function requireSpec(provider: string, homeDir: string): ProviderSpec {
  const spec = getProviderSpec(provider, homeDir);
  if (!spec) {
    throw new EkaError("NOT_FOUND", `Unknown provider "${provider}"`);
  }
  return spec;
}

function missingKeychainKey(spec: ProviderSpec, backend: KeychainBackend): EkaError {
  return new EkaError("AUTH_MISSING_KEY", `OS keychain secret for ${spec.id} is missing`, {
    details: { provider: spec.id, backend: backend.id },
    remediation: `Re-run \`eka config set-key ${spec.id}\` or set ${spec.envKey} directly.`,
  });
}

function resolveCandidate(
  spec: ProviderSpec,
  value: string,
  source: Exclude<KeySource, "keychain" | "missing">,
  opts: ResolveKeyOptions,
): ResolvedApiKey {
  if (!value.startsWith(KEYCHAIN_REFERENCE_PREFIX)) {
    return { key: value, source };
  }
  const account = value.slice(KEYCHAIN_REFERENCE_PREFIX.length).trim();
  const keychain = opts.keychain ?? createSystemKeychainBackend();
  if (account.length === 0) {
    throw new EkaError("AUTH_MISSING_KEY", `Invalid OS keychain reference for ${spec.id}`, {
      details: { provider: spec.id, backend: keychain.id },
      remediation: `Re-run \`eka config set-key ${spec.id}\` to store the key again.`,
    });
  }
  if (!keychain.isAvailable()) {
    throw new EkaError("AUTH_MISSING_KEY", `OS keychain backend ${keychain.id} is unavailable`, {
      details: { provider: spec.id, account, backend: keychain.id },
      remediation: `Make the OS keychain available, or re-run \`eka config set-key ${spec.id}\` to fall back to ${spec.envKey}.`,
    });
  }
  const secret = keychain.get(account);
  if (secret === null || secret.length === 0) {
    throw missingKeychainKey(spec, keychain);
  }
  return { key: secret, source: "keychain" };
}

export function resolveApiKey(provider: ProviderId, opts: ResolveKeyOptions): ResolvedApiKey {
  const homeDir = opts.homeDir ?? homedir();
  const spec = requireSpec(provider, homeDir);
  const env = opts.env ?? process.env;

  const envValue = env[spec.envKey];
  if (envValue !== undefined && envValue.length > 0) {
    return resolveCandidate(spec, envValue, "env", opts);
  }

  const projectEnv = readEnvFile(join(opts.projectRoot, ".ekatools", ".env.local"));
  const projectValue = projectEnv[spec.envKey];
  if (projectValue !== undefined && projectValue.length > 0) {
    return resolveCandidate(spec, projectValue, "project", opts);
  }

  const userEnv = readEnvFile(join(homeDir, ".config", "ekatools", ".env"));
  const userValue = userEnv[spec.envKey];
  if (userValue !== undefined && userValue.length > 0) {
    return resolveCandidate(spec, userValue, "user", opts);
  }

  return { key: null, source: "missing" };
}

export function setProviderKey(
  provider: ProviderId,
  key: string,
  opts: SetProviderKeyOptions,
): SetProviderKeyResult {
  const trimmed = key.trim();
  if (trimmed.length === 0) {
    throw new EkaError("VALIDATION_ERROR", "API key must not be empty");
  }
  const homeDir = opts.homeDir ?? homedir();
  const spec = requireSpec(provider, homeDir);
  const envPath = join(opts.projectRoot, ".ekatools", ".env.local");
  const keychain = opts.keychain ?? createSystemKeychainBackend();
  let fallbackReason: string | undefined;

  if (!keychain.isAvailable()) {
    fallbackReason = `OS keychain backend ${keychain.id} is unavailable`;
  } else {
    let stored = false;
    try {
      stored = keychain.set(spec.id, trimmed);
    } catch {
      stored = false;
    }
    if (stored) {
      try {
        writeEnvVars(envPath, { [spec.envKey]: `${KEYCHAIN_REFERENCE_PREFIX}${spec.id}` });
      } catch (error) {
        try {
          keychain.delete(spec.id);
        } catch {
          // The env write failure is the actionable error; cleanup is best effort.
        }
        throw error;
      }
      return { masked: maskSecret(trimmed), storage: "keychain" };
    }
    fallbackReason = `OS keychain backend ${keychain.id} failed to store the secret`;
  }

  writeEnvVars(envPath, { [spec.envKey]: trimmed });
  return { masked: maskSecret(trimmed), storage: "env", fallbackReason };
}

export function removeProviderKey(provider: ProviderId, opts: RemoveProviderKeyOptions): boolean {
  const homeDir = opts.homeDir ?? homedir();
  const spec = requireSpec(provider, homeDir);
  const envPath = join(opts.projectRoot, ".ekatools", ".env.local");
  const existing = readEnvFile(envPath);
  const rawValue = existing[spec.envKey];
  let removedKeychain = false;
  if (rawValue?.startsWith(KEYCHAIN_REFERENCE_PREFIX)) {
    const account = rawValue.slice(KEYCHAIN_REFERENCE_PREFIX.length).trim() || spec.id;
    const keychain = opts.keychain ?? createSystemKeychainBackend();
    if (keychain.isAvailable()) {
      try {
        removedKeychain = keychain.delete(account);
      } catch {
        removedKeychain = false;
      }
    }
  }
  if (!(spec.envKey in existing)) return removedKeychain;
  writeEnvVars(envPath, { [spec.envKey]: null });
  return true;
}

export function listProviderKeyStatus(opts: ResolveKeyOptions): ProviderKeyStatus[] {
  const homeDir = opts.homeDir ?? homedir();
  const specs = getProviderSpecs(homeDir);
  return Object.values(specs).map((spec) => {
    try {
      const resolved = resolveApiKey(spec.id, { ...opts, homeDir });
      return {
        provider: spec.id,
        envKey: spec.envKey,
        configured: resolved.key !== null,
        source: resolved.source,
        masked: resolved.key !== null ? maskSecret(resolved.key) : null,
      };
    } catch (error) {
      if (error instanceof EkaError && error.code === "AUTH_MISSING_KEY") {
        return {
          provider: spec.id,
          envKey: spec.envKey,
          configured: false,
          source: "keychain",
          masked: null,
        };
      }
      throw error;
    }
  });
}

export { BUILTIN_PROVIDER_IDS as BUILTIN_PROVIDER_IDS_LIST };
export type BuiltinProviderId = (typeof BUILTIN_PROVIDER_IDS)[number];
