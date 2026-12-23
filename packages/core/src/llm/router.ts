import { homedir } from "node:os";
import { EkaError, type ProjectConfig } from "@ekatools/shared";
import {
  BUILTIN_PROVIDER_IDS,
  getProviderSpecs,
  type ProviderSpec,
  resolveApiKey,
} from "../config/secrets";
import { parseModelString } from "./providers";

function validateConfigured(value: string, source: string, homeDir: string): string {
  const trimmed = value.trim();
  try {
    parseModelString(trimmed, homeDir);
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

function autoPick(
  spec: ProviderSpec,
  projectRoot: string,
  env: Record<string, string | undefined> | undefined,
  homeDir: string,
): string | null {
  const resolved = resolveApiKey(spec.id, { projectRoot, env, homeDir });
  const hasKey = resolved.key !== null && resolved.key.length > 0;
  const available = spec.custom ? hasKey || !spec.keyRequired : hasKey;
  if (!available) return null;
  const defaultModel = spec.defaultModels[0];
  return defaultModel === undefined ? null : `${spec.id}/${defaultModel}`;
}

export function resolveModelName(opts: {
  config: ProjectConfig;
  role: "planner" | "executor";
  override?: string;
  projectRoot: string;
  env?: Record<string, string | undefined>;
  homeDir?: string;
}): string {
  const homeDir = opts.homeDir ?? homedir();
  if (opts.override !== undefined) {
    return validateConfigured(opts.override, "override", homeDir);
  }

  const configured = opts.config.model[opts.role];
  if (configured !== null && configured.trim().length > 0) {
    return validateConfigured(configured, `config.model.${opts.role}`, homeDir);
  }

  const env = opts.env ?? process.env;
  const envModel = env.EKA_MODEL;
  if (envModel !== undefined && envModel.trim().length > 0) {
    return validateConfigured(envModel, "EKA_MODEL", homeDir);
  }

  const specs = getProviderSpecs(homeDir);
  for (const id of BUILTIN_PROVIDER_IDS) {
    const spec = specs[id];
    if (!spec) continue;
    const picked = autoPick(spec, opts.projectRoot, opts.env, homeDir);
    if (picked) return picked;
  }
  for (const spec of Object.values(specs)) {
    if (!spec.custom) continue;
    const picked = autoPick(spec, opts.projectRoot, opts.env, homeDir);
    if (picked) return picked;
  }

  throw new EkaError(
    "AUTH_NO_MODEL_CONFIGURED",
    "No model configured and no provider API key found",
    {
      remediation: "Run `eka config set-key <provider>` or pass --model <provider>/<model>.",
    },
  );
}
