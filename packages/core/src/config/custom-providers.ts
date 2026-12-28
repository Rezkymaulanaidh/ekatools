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

export type ProviderProtocol = "openai-compatible" | "anthropic";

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
  protocol?: ProviderProtocol;
  overridden?: boolean;
}

export interface CustomProviderInput {
  id: string;
  label: string;
  baseUrl: string;
  envKey: string;
  keyRequired: boolean;
  defaultModels: string[];
  protocol?: ProviderProtocol;
}

export interface BuiltinProviderOverride {
  baseUrl?: string;
  defaultModels?: string[];
}

export interface BuiltinProviderOverrideInput {
  baseUrl?: string | null;
  defaultModels?: string[] | null;
}

export interface CustomProviderSpec extends ProviderSpec {
  baseUrl: string;
  custom: true;
  protocol: ProviderProtocol;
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
    protocol: "anthropic",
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

const providerProtocolSchema = z.enum(["openai-compatible", "anthropic"]);

const customProviderInputSchema = z.strictObject({
  id: z.string().trim().min(1),
  label: z.string().trim().min(1).max(80),
  baseUrl: z.string().trim().url(),
  envKey: z.string().trim().min(1),
  keyRequired: z.boolean(),
  defaultModels: z.array(z.string().trim().min(1)).min(1).max(20),
  protocol: providerProtocolSchema.optional(),
});

const providerFileSchema = z.strictObject({
  schemaVersion: z.literal(1),
  providers: z.array(z.unknown()),
  overrides: z.record(z.string(), z.unknown()).optional(),
});

interface ProviderFileData {
  providers: CustomProviderSpec[];
  overrides: Record<string, BuiltinProviderOverride>;
}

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
  const baseUrl = validateBaseUrl(parsed.data.baseUrl);
  return {
    ...parsed.data,
    baseUrl,
    protocol: parsed.data.protocol ?? "openai-compatible",
    defaultModels: normalizeModels(parsed.data.defaultModels),
  };
}

function validateBaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new EkaError("VALIDATION_ERROR", "Base URL must be a valid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new EkaError("VALIDATION_ERROR", "Base URL must be a valid HTTP(S) URL");
  }
  if (url.username.length > 0 || url.password.length > 0) {
    throw new EkaError("VALIDATION_ERROR", "Base URL must not contain credentials");
  }
  return value.replace(/\/+$/, "");
}

function normalizeModels(models: string[]): string[] {
  const cleaned = models.map((model) => model.trim()).filter(Boolean);
  if (cleaned.length === 0 || cleaned.length > 20) {
    throw new EkaError("VALIDATION_ERROR", "Provide between 1 and 20 model names");
  }
  return cleaned;
}

function toSpec(input: CustomProviderInput): CustomProviderSpec {
  return {
    ...input,
    protocol: input.protocol ?? "openai-compatible",
    defaultBaseUrl: input.baseUrl,
    validatePath: "/models",
    custom: true,
  };
}

function readProviderFile(homeDir: string): ProviderFileData {
  const path = customProvidersPath(homeDir);
  if (!existsSync(path)) return { providers: [], overrides: {} };
  try {
    const parsedFile = providerFileSchema.safeParse(JSON.parse(readFileSync(path, "utf8")));
    if (!parsedFile.success) return { providers: [], overrides: {} };
    const providers: CustomProviderSpec[] = [];
    for (const raw of parsedFile.data.providers) {
      const parsed = customProviderInputSchema.safeParse(raw);
      if (!parsed.success) continue;
      if (!providerIdPattern.test(parsed.data.id) || builtInSet.has(parsed.data.id)) continue;
      if (!envKeyPattern.test(parsed.data.envKey)) continue;
      if (!parsed.data.defaultModels.length) continue;
      try {
        providers.push(
          toSpec({
            ...parsed.data,
            baseUrl: validateBaseUrl(parsed.data.baseUrl),
            defaultModels: normalizeModels(parsed.data.defaultModels),
          }),
        );
      } catch {
        // Ignore invalid entries rather than breaking every provider.
      }
    }
    const overrides: Record<string, BuiltinProviderOverride> = {};
    for (const [id, raw] of Object.entries(parsedFile.data.overrides ?? {})) {
      if (!builtInSet.has(id) || typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        continue;
      }
      const entry = raw as Record<string, unknown>;
      const override: BuiltinProviderOverride = {};
      if (typeof entry.baseUrl === "string") {
        try {
          override.baseUrl = validateBaseUrl(entry.baseUrl);
        } catch {
          // Ignore an invalid URL override.
        }
      }
      if (
        Array.isArray(entry.defaultModels) &&
        entry.defaultModels.every((m) => typeof m === "string")
      ) {
        try {
          override.defaultModels = normalizeModels(entry.defaultModels as string[]);
        } catch {
          // Ignore invalid model overrides.
        }
      }
      if (override.baseUrl !== undefined || override.defaultModels !== undefined) {
        overrides[id] = override;
      }
    }
    return { providers, overrides };
  } catch {
    return { providers: [], overrides: {} };
  }
}

function writeProviderFile(homeDir: string, data: ProviderFileData): void {
  const path = customProvidersPath(homeDir);
  mkdirSync(dirname(path), { recursive: true });
  const payload: {
    schemaVersion: 1;
    providers: Array<Record<string, unknown>>;
    overrides?: Record<string, BuiltinProviderOverride>;
  } = {
    schemaVersion: 1,
    providers: data.providers.map((provider) => ({
      id: provider.id,
      label: provider.label,
      baseUrl: provider.baseUrl,
      envKey: provider.envKey,
      keyRequired: provider.keyRequired,
      defaultModels: provider.defaultModels,
      protocol: provider.protocol,
    })),
  };
  if (Object.keys(data.overrides).length > 0) {
    payload.overrides = data.overrides;
  }
  const tempPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  chmodSync(tempPath, 0o600);
  renameSync(tempPath, path);
  chmodSync(path, 0o600);
}

export function readCustomProviders(homeDir: string): CustomProviderSpec[] {
  return readProviderFile(homeDir).providers;
}

export function writeCustomProviders(homeDir: string, providers: CustomProviderSpec[]): void {
  const data = readProviderFile(homeDir);
  writeProviderFile(homeDir, { providers, overrides: data.overrides });
}

function validateBuiltinId(id: string): BuiltinProviderId {
  if (!builtInSet.has(id)) {
    throw new EkaError("VALIDATION_ERROR", `Provider "${id}" is not a built-in provider`);
  }
  return id as BuiltinProviderId;
}

export function setBuiltinProviderOverride(
  homeDir: string,
  id: BuiltinProviderId,
  input: BuiltinProviderOverrideInput,
): ProviderSpec {
  validateBuiltinId(id);
  const data = readProviderFile(homeDir);
  const next: BuiltinProviderOverride = { ...(data.overrides[id] ?? {}) };
  if (input.baseUrl !== undefined) {
    if (input.baseUrl === null) delete next.baseUrl;
    else next.baseUrl = validateBaseUrl(input.baseUrl.trim());
  }
  if (input.defaultModels !== undefined) {
    if (input.defaultModels === null) delete next.defaultModels;
    else next.defaultModels = normalizeModels(input.defaultModels);
  }
  if (next.baseUrl !== undefined || next.defaultModels !== undefined) {
    data.overrides[id] = next;
  } else {
    delete data.overrides[id];
  }
  writeProviderFile(homeDir, data);
  const spec = getProviderSpec(id, homeDir);
  if (!spec) throw new EkaError("NOT_FOUND", `Unknown provider "${id}"`);
  return spec;
}

export function clearBuiltinProviderOverride(homeDir: string, id: BuiltinProviderId): ProviderSpec {
  validateBuiltinId(id);
  const data = readProviderFile(homeDir);
  delete data.overrides[id];
  writeProviderFile(homeDir, data);
  const spec = getProviderSpec(id, homeDir);
  if (!spec) throw new EkaError("NOT_FOUND", `Unknown provider "${id}"`);
  return spec;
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
  const data = readProviderFile(homeDir);
  for (const id of BUILTIN_PROVIDER_IDS) {
    const base = PROVIDER_SPECS[id];
    const override = data.overrides[id];
    if (override && (override.baseUrl !== undefined || override.defaultModels !== undefined)) {
      specs[id] = {
        ...base,
        ...(override.baseUrl !== undefined ? { defaultBaseUrl: override.baseUrl } : {}),
        ...(override.defaultModels !== undefined ? { defaultModels: override.defaultModels } : {}),
        overridden: true,
      };
    } else {
      specs[id] = base;
    }
  }
  for (const custom of data.providers) {
    specs[custom.id] = custom;
  }
  return specs;
}

export function getProviderSpec(id: string, homeDir: string): ProviderSpec | undefined {
  return getProviderSpecs(homeDir)[id];
}

export function providerSpecsFor(homeDir: string): ProviderSpec[] {
  return Object.values(getProviderSpecs(homeDir));
}
