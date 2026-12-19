import { EkaError, type ProjectConfig } from "@ekatools/shared";
import { PROVIDER_SPECS, type ProviderId, resolveApiKey } from "../config/secrets";
import { parseModelString } from "./providers";

const AUTO_PICK_ORDER: readonly ProviderId[] = [
  "openai",
  "anthropic",
  "google",
  "openrouter",
  "groq",
  "mistral",
  "ollama",
];

function validateConfigured(value: string, source: string): string {
  const trimmed = value.trim();
  try {
    parseModelString(trimmed);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new EkaError(
      "VALIDATION_ERROR",
      `Invalid model string in ${source}: "${value}". ${detail}`,
      {
        cause: error,
        remediation: "Configure a model as <provider>/<model>, for example openai/gpt-4.1.",
      },
    );
  }
  return trimmed;
}

export function resolveModelName(opts: {
  config: ProjectConfig;
  role: "planner" | "executor";
  override?: string;
  projectRoot: string;
  env?: Record<string, string | undefined>;
  homeDir?: string;
}): string {
  if (opts.override !== undefined) {
    return validateConfigured(opts.override, "override");
  }

  const configured = opts.config.model[opts.role];
  if (configured !== null && configured.trim().length > 0) {
    return validateConfigured(configured, `config.model.${opts.role}`);
  }

  const env = opts.env ?? process.env;
  const envModel = env.EKA_MODEL;
  if (envModel !== undefined && envModel.trim().length > 0) {
    return validateConfigured(envModel, "EKA_MODEL");
  }

  for (const provider of AUTO_PICK_ORDER) {
    const resolved = resolveApiKey(provider, {
      projectRoot: opts.projectRoot,
      env: opts.env,
      homeDir: opts.homeDir,
    });
    if (resolved.key === null || resolved.key.length === 0) continue;
    const spec = PROVIDER_SPECS[provider];
    const defaultModel = spec.defaultModels[0];
    if (defaultModel !== undefined) {
      return `${provider}/${defaultModel}`;
    }
  }

  throw new EkaError(
    "AUTH_NO_MODEL_CONFIGURED",
    "No model configured and no provider API key found",
    {
      remediation: "Run `eka config set-key <provider>` or pass --model <provider>/<model>.",
    },
  );
}
