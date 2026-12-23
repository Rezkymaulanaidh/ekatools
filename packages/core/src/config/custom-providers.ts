import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { EkaError } from "@ekatools/shared";
import { z } from "zod";

export const BUILTIN_PROVIDER_IDS = [
  "openai",
  "anthropic",
  "google",
  "openrouter",
  "groq",
  "mistral",
  "ollama",
] as const;

export type BuiltinProviderId = (typeof BUILTIN_PROVIDER_IDS)[number];

export interface ProviderSpec {
  id: string;
  label: string;
  envKey: string;
  baseUrlEnv?: string;
  defaultBaseUrl?: string;
  baseUrl?: string;
  keyRequired: boolean;
  defaultModels: string[];
  validatePath: string;
  custom?: boolean;
}

export interface CustomProviderInput {
  id: string;
  label: string;
  baseUrl: string;
  envKey: string;
  keyRequired: boolean;
  defaultModels: string[];
}

export interface CustomProviderSpec extends ProviderSpec {
  baseUrl: string;
  custom: true;
}

export const PROVIDER_SPECS: Record<BuiltinProviderId, ProviderSpec> = {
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

const builtInSet = new Set<string>(BUILTIN_PROVIDER_IDS);

const providerIdPattern = /^[a-z0-9][a-z0-9-]*$/;
const envKeyPattern = /^[A-Z][A-Z0-9_]*$/;

const customProviderInputSchema = z.strictObject({
  id: z.string().trim().min(1),
  label: z.string().trim().min(1).max(80),
  baseUrl: z.string().trim().url(),
  envKey: z.string().trim().min(1),
  keyRequired: z.boolean(),
  defaultModels: z.array(z.string().trim().min(1)).min(1).max(20),
});

const providerFileSchema = z.strictObject({
  schemaVersion: z.literal(1),
  providers: z.array(z.unknown()),
});

export function customProvidersPath(homeDir: string): string {
  return join(homeDir, ".config", "ekatools", "providers.json");
}

function validateInput(input: CustomProviderInput): CustomProviderInput {
  if (!providerIdPattern.test(input.id)) {
    throw new EkaError(
      "VALIDATION_ERROR",
      "Provider id must use lowercase letters, digits, or hyphens",
    );
  }
  if (builtInSet.has(input.id)) {
    throw new EkaError("VALIDATION_ERROR", `Provider id "${input.id}" is reserved for a built-in`);
  }
  if (!envKeyPattern.test(input.envKey)) {
    throw new EkaError(
      "VALIDATION_ERROR",
      "Environment variable name must use uppercase letters, digits, or underscores",
    );
  }
  const parsed = customProviderInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new EkaError("VALIDATION_ERROR", "Enter a valid URL and provider details", {
      details: parsed.error.flatten(),
    });
  }
  let url: URL;
  try {
    url = new URL(parsed.data.baseUrl);
  } catch {
    throw new EkaError("VALIDATION_ERROR", "Base URL must be a valid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new EkaError("VALIDATION_ERROR", "Base URL must be a valid HTTP(S) URL");
  }
  if (url.username.length > 0 || url.password.length > 0) {
    throw new EkaError("VALIDATION_ERROR", "Base URL must not contain credentials");
  }
  return {
    ...parsed.data,
    defaultModels: parsed.data.defaultModels.map((model) => model.trim()).filter(Boolean),
  };
}

function toSpec(input: CustomProviderInput): CustomProviderSpec {
  return {
    ...input,
    defaultBaseUrl: input.baseUrl,
    validatePath: "/models",
    custom: true,
  };
}

export function readCustomProviders(homeDir: string): CustomProviderSpec[] {
  const path = customProvidersPath(homeDir);
  if (!existsSync(path)) return [];
  try {
    const parsedFile = providerFileSchema.safeParse(JSON.parse(readFileSync(path, "utf8")));
    if (!parsedFile.success) return [];
    const specs: CustomProviderSpec[] = [];
    for (const raw of parsedFile.data.providers) {
      const parsed = customProviderInputSchema.safeParse(raw);
      if (!parsed.success) continue;
      if (!providerIdPattern.test(parsed.data.id) || builtInSet.has(parsed.data.id)) continue;
      if (!envKeyPattern.test(parsed.data.envKey)) continue;
      if (!parsed.data.defaultModels.length) continue;
      specs.push(toSpec({ ...parsed.data, baseUrl: parsed.data.baseUrl.replace(/\/+$/, "") }));
    }
    return specs;
  } catch {
    return [];
  }
}

export function writeCustomProviders(homeDir: string, providers: CustomProviderSpec[]): void {
  const path = customProvidersPath(homeDir);
  mkdirSync(dirname(path), { recursive: true });
  const payload = {
    schemaVersion: 1,
    providers: providers.map((provider) => ({
      id: provider.id,
      label: provider.label,
      baseUrl: provider.baseUrl,
      envKey: provider.envKey,
      keyRequired: provider.keyRequired,
      defaultModels: provider.defaultModels,
    })),
  };
  const tempPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  chmodSync(tempPath, 0o600);
  renameSync(tempPath, path);
  chmodSync(path, 0o600);
}

export function addCustomProvider(homeDir: string, input: CustomProviderInput): CustomProviderSpec {
  const validated = validateInput(input);
  const existing = readCustomProviders(homeDir);
  if (existing.some((provider) => provider.id === validated.id)) {
    throw new EkaError("VALIDATION_ERROR", `Provider id "${validated.id}" already exists`);
  }
  const spec = toSpec(validated);
  writeCustomProviders(homeDir, [...existing, spec]);
  return spec;
}

export function updateCustomProvider(
  homeDir: string,
  id: string,
  input: CustomProviderInput,
): CustomProviderSpec {
  if (input.id !== id) {
    throw new EkaError("VALIDATION_ERROR", "Provider id cannot be changed");
  }
  const validated = validateInput(input);
  const existing = readCustomProviders(homeDir);
  const index = existing.findIndex((provider) => provider.id === id);
  if (index === -1) {
    throw new EkaError("NOT_FOUND", `Unknown provider "${id}"`);
  }
  const spec = toSpec(validated);
  const next = [...existing];
  next[index] = spec;
  writeCustomProviders(homeDir, next);
  return spec;
}

export function removeCustomProvider(homeDir: string, id: string): boolean {
  const existing = readCustomProviders(homeDir);
  const next = existing.filter((provider) => provider.id !== id);
  if (next.length === existing.length) return false;
  writeCustomProviders(homeDir, next);
  return true;
}

export function getProviderSpecs(homeDir: string): Record<string, ProviderSpec> {
  const specs: Record<string, ProviderSpec> = {};
  for (const id of BUILTIN_PROVIDER_IDS) {
    specs[id] = PROVIDER_SPECS[id];
  }
  for (const custom of readCustomProviders(homeDir)) {
    specs[custom.id] = custom;
  }
  return specs;
}

export function getProviderSpec(id: string, homeDir: string): ProviderSpec | undefined {
  if (id in PROVIDER_SPECS) {
    return PROVIDER_SPECS[id as BuiltinProviderId];
  }
  return readCustomProviders(homeDir).find((provider) => provider.id === id);
}

export function providerSpecsFor(homeDir: string): ProviderSpec[] {
  return Object.values(getProviderSpecs(homeDir));
}
