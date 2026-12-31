export interface SettingsRoute {
  projectId: string | null;
}

export function parseSettingsPath(pathname: string): SettingsRoute | null {
  const segments = pathname.split("/").filter((segment) => segment.length > 0);
  if (segments.length === 1 && segments[0] === "settings") {
    return { projectId: null };
  }
  if (segments.length === 3 && segments[0] === "p" && segments[1] && segments[2] === "settings") {
    return { projectId: decodeURIComponent(segments[1]) };
  }
  return null;
}

export function parseLineList(value: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const line of value.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

export function parseCustomModels(value: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of value.split(/[\n,]/)) {
    const trimmed = part.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

export function formatModelList(models: string[]): string {
  return models.join(", ");
}

export function parseNullableText(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

export function parsePositiveInt(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  return parsed > 0 ? parsed : null;
}

export function parsePositiveNumber(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function providerSourceLabel(source: string): string {
  if (source === "env") return "Environment variable";
  if (source === "project") return "This project";
  if (source === "user") return "Your user config";
  if (source === "keychain") return "OS keychain";
  return "Not set";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function mergeSettingsPatch<T extends object, P extends object>(
  base: T | null,
  patch: P,
): T & P {
  const result: Record<string, unknown> = {};
  if (base) {
    for (const [key, value] of Object.entries(base)) {
      result[key] = isPlainObject(value) ? { ...value } : value;
    }
  }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    const existing = result[key];
    result[key] =
      isPlainObject(existing) && isPlainObject(value) ? mergeSettingsPatch(existing, value) : value;
  }
  return result as T & P;
}

export function modelOptionsFromProviders(
  providers: Array<{ id: string; configured: boolean; defaultModels: string[] }>,
): string[] {
  const ordered = [
    ...providers.filter((provider) => provider.configured),
    ...providers.filter((provider) => !provider.configured),
  ];
  const seen = new Set<string>();
  const options: string[] = [];
  for (const provider of ordered) {
    for (const model of provider.defaultModels) {
      const option = `${provider.id}/${model}`;
      if (seen.has(option)) continue;
      seen.add(option);
      options.push(option);
    }
  }
  return options;
}

export type CustomProviderProtocol = "openai-compatible" | "anthropic";

export interface CustomProviderForm {
  id: string;
  label: string;
  baseUrl: string;
  envKey: string;
  defaultModels: string;
  protocol?: CustomProviderProtocol;
}

export interface CustomProviderFormErrors {
  id?: string;
  label?: string;
  baseUrl?: string;
  envKey?: string;
  defaultModels?: string;
  protocol?: string;
}

const PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const ENV_KEY_PATTERN = /^[A-Z][A-Z0-9_]*$/;

export function parseEnvAllowlist(value: string): { values: string[]; error: string | null } {
  const seen = new Set<string>();
  const values: string[] = [];
  for (const part of value.split(/[\s,]+/)) {
    const name = part.trim();
    if (name.length === 0) continue;
    if (name.startsWith("EKA_")) {
      return {
        values: [],
        error: `${name} is reserved for ekatools and cannot be added to the allowlist.`,
      };
    }
    if (!ENV_KEY_PATTERN.test(name)) {
      return {
        values: [],
        error: `${name} is not a valid environment variable name. Use uppercase letters, digits, or underscores.`,
      };
    }
    if (seen.has(name)) {
      return { values: [], error: `Duplicate environment variable: ${name}.` };
    }
    seen.add(name);
    values.push(name);
  }
  return { values, error: null };
}

function isValidHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password
    );
  } catch {
    return false;
  }
}

export function validateCustomProviderForm(form: CustomProviderForm): CustomProviderFormErrors {
  const errors: CustomProviderFormErrors = {};
  const id = form.id.trim();
  if (!id) {
    errors.id = "Enter an id for this provider.";
  } else if (!PROVIDER_ID_PATTERN.test(id)) {
    errors.id = "Use lowercase letters, digits, or hyphens only.";
  }
  if (form.label.trim().length === 0) {
    errors.label = "Enter a display name.";
  }
  const baseUrl = form.baseUrl.trim();
  if (!isValidHttpUrl(baseUrl)) {
    errors.baseUrl = "Enter a valid http:// or https:// base URL.";
  }
  if (!ENV_KEY_PATTERN.test(form.envKey.trim())) {
    errors.envKey = "Use uppercase letters, digits, or underscores (for example MY_LLM_API_KEY).";
  }
  if (parseCustomModels(form.defaultModels).length === 0) {
    errors.defaultModels = "Add at least one model name.";
  }
  if (
    form.protocol !== undefined &&
    form.protocol !== "openai-compatible" &&
    form.protocol !== "anthropic"
  ) {
    errors.protocol = "Choose a supported provider protocol.";
  }
  return errors;
}

export function providerProtocolLabel(protocol: CustomProviderProtocol): string {
  return protocol === "anthropic" ? "Anthropic" : "OpenAI-compatible";
}
