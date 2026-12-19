import { homedir } from "node:os";
import { join } from "node:path";
import { EkaError } from "@ekatools/shared";
import { readEnvFile, writeEnvVars } from "./env-file";

export type ProviderId =
  "openai" | "anthropic" | "google" | "openrouter" | "groq" | "mistral" | "ollama";

export interface ProviderSpec {
  id: ProviderId;
  label: string;
  envKey: string;
  baseUrlEnv?: string;
  defaultBaseUrl?: string;
  keyRequired: boolean;
  defaultModels: string[];
  validatePath: string;
}

export const PROVIDER_SPECS: Record<ProviderId, ProviderSpec> = {
  openai: {
    id: "openai",
    label: "OpenAI",
    envKey: "OPENAI_API_KEY",
    baseUrlEnv: "OPENAI_BASE_URL",
    defaultBaseUrl: "https://api.openai.com/v1",
    keyRequired: true,
    defaultModels: ["gpt-4.1"],
    validatePath: "/models",
  },
  anthropic: {
    id: "anthropic",
    label: "Anthropic",
    envKey: "ANTHROPIC_API_KEY",
    baseUrlEnv: "ANTHROPIC_BASE_URL",
    defaultBaseUrl: "https://api.anthropic.com/v1",
    keyRequired: true,
    defaultModels: ["claude-sonnet-4-20250514"],
    validatePath: "/models",
  },
  google: {
    id: "google",
    label: "Google",
    envKey: "GOOGLE_GENERATIVE_AI_API_KEY",
    baseUrlEnv: "GOOGLE_GENERATIVE_AI_BASE_URL",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    keyRequired: true,
    defaultModels: ["gemini-2.5-flash"],
    validatePath: "/models",
  },
  openrouter: {
    id: "openrouter",
    label: "OpenRouter",
    envKey: "OPENROUTER_API_KEY",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    keyRequired: true,
    defaultModels: ["openai/gpt-4.1", "anthropic/claude-sonnet-4"],
    validatePath: "/models",
  },
  groq: {
    id: "groq",
    label: "Groq",
    envKey: "GROQ_API_KEY",
    defaultBaseUrl: "https://api.groq.com/openai/v1",
    keyRequired: true,
    defaultModels: ["llama-3.3-70b-versatile"],
    validatePath: "/models",
  },
  mistral: {
    id: "mistral",
    label: "Mistral",
    envKey: "MISTRAL_API_KEY",
    defaultBaseUrl: "https://api.mistral.ai/v1",
    keyRequired: true,
    defaultModels: ["mistral-large-latest"],
    validatePath: "/models",
  },
  ollama: {
    id: "ollama",
    label: "Ollama",
    envKey: "OLLAMA_HOST",
    defaultBaseUrl: "http://127.0.0.1:11434/v1",
    keyRequired: false,
    defaultModels: ["llama3.2"],
    validatePath: "/models",
  },
};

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
  provider: ProviderId;
  envKey: string;
  configured: boolean;
  source: KeySource;
  masked: string | null;
}

function rejectKeychainReference(provider: ProviderId, value: string): void {
  if (!value.startsWith("EKA_KEYCHAIN:")) return;
  const spec = PROVIDER_SPECS[provider];
  throw new EkaError("AUTH_MISSING_KEY", "OS keychain references are not supported yet", {
    remediation: `Set ${spec.envKey} in the process environment, .ekatools/.env.local, or ~/.config/ekatools/.env.`,
  });
}

export function resolveApiKey(provider: ProviderId, opts: ResolveKeyOptions): ResolvedApiKey {
  const spec = PROVIDER_SPECS[provider];
  const env = opts.env ?? process.env;

  const envValue = env[spec.envKey];
  if (envValue !== undefined && envValue.length > 0) {
    rejectKeychainReference(provider, envValue);
    return { key: envValue, source: "env" };
  }

  const projectEnv = readEnvFile(join(opts.projectRoot, ".ekatools", ".env.local"));
  const projectValue = projectEnv[spec.envKey];
  if (projectValue !== undefined && projectValue.length > 0) {
    rejectKeychainReference(provider, projectValue);
    return { key: projectValue, source: "project" };
  }

  const homeDir = opts.homeDir ?? homedir();
  const userEnv = readEnvFile(join(homeDir, ".config", "ekatools", ".env"));
  const userValue = userEnv[spec.envKey];
  if (userValue !== undefined && userValue.length > 0) {
    rejectKeychainReference(provider, userValue);
    return { key: userValue, source: "user" };
  }

  return { key: null, source: "missing" };
}

export function setProviderKey(
  provider: ProviderId,
  key: string,
  opts: { projectRoot: string },
): { masked: string } {
  const trimmed = key.trim();
  if (trimmed.length === 0) {
    throw new EkaError("VALIDATION_ERROR", "API key must not be empty");
  }
  const spec = PROVIDER_SPECS[provider];
  writeEnvVars(join(opts.projectRoot, ".ekatools", ".env.local"), { [spec.envKey]: trimmed });
  return { masked: maskSecret(trimmed) };
}

export function removeProviderKey(provider: ProviderId, opts: { projectRoot: string }): boolean {
  const spec = PROVIDER_SPECS[provider];
  const envPath = join(opts.projectRoot, ".ekatools", ".env.local");
  const existing = readEnvFile(envPath);
  if (!(spec.envKey in existing)) return false;
  writeEnvVars(envPath, { [spec.envKey]: null });
  return true;
}

export function listProviderKeyStatus(opts: ResolveKeyOptions): ProviderKeyStatus[] {
  return (Object.keys(PROVIDER_SPECS) as ProviderId[]).map((provider) => {
    const spec = PROVIDER_SPECS[provider];
    const resolved = resolveApiKey(provider, opts);
    return {
      provider,
      envKey: spec.envKey,
      configured: resolved.key !== null,
      source: resolved.source,
      masked: resolved.key !== null ? maskSecret(resolved.key) : null,
    };
  });
}
