import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { EkaError } from "@ekatools/shared";
import { generateText, type LanguageModel } from "ai";
import { PROVIDER_SPECS, type ProviderId, resolveApiKey } from "../config/secrets";
import type { LlmClient, LlmTextResult } from "./types";

export interface ParsedModelString {
  provider: ProviderId;
  modelId: string;
}

function isProviderId(value: string): value is ProviderId {
  return value in PROVIDER_SPECS;
}

export function parseModelString(model: string): ParsedModelString {
  const trimmed = model.trim();
  const slashIndex = trimmed.indexOf("/");
  const providerPart = slashIndex === -1 ? trimmed : trimmed.slice(0, slashIndex).trim();
  const modelId = slashIndex === -1 ? "" : trimmed.slice(slashIndex + 1).trim();
  const supported = (Object.keys(PROVIDER_SPECS) as ProviderId[]).join(", ");

  if (slashIndex === -1 || !isProviderId(providerPart) || modelId.length === 0) {
    throw new EkaError(
      "VALIDATION_ERROR",
      `Invalid model string "${model}". Expected <provider>/<model>. Supported providers: ${supported}`,
      {
        details: { model, supportedProviders: Object.keys(PROVIDER_SPECS) },
        remediation: `Use a model like "openai/gpt-4.1". Supported providers: ${supported}.`,
      },
    );
  }

  return { provider: providerPart, modelId };
}

export function redactSecret(message: string, secret: string | null | undefined): string {
  if (!secret) return message;
  return message.split(secret).join("[REDACTED]");
}

function baseUrlFor(
  provider: ProviderId,
  env: Record<string, string | undefined>,
  override?: string,
): string | undefined {
  const spec = PROVIDER_SPECS[provider];
  const envValue = spec.baseUrlEnv ? env[spec.baseUrlEnv] : undefined;
  if (envValue !== undefined && envValue.trim().length > 0) return envValue.trim();
  if (override) return override;
  if (provider === "ollama") return spec.defaultBaseUrl;
  return undefined;
}

function buildModel(
  provider: ProviderId,
  modelId: string,
  apiKey: string | null,
  baseUrl: string | undefined,
  fetchImpl: typeof fetch | undefined,
): LanguageModel {
  if (provider === "openai") {
    return createOpenAI({ apiKey: apiKey ?? "", baseURL: baseUrl, fetch: fetchImpl })(modelId);
  }
  if (provider === "anthropic") {
    return createAnthropic({ apiKey: apiKey ?? "", baseURL: baseUrl, fetch: fetchImpl })(modelId);
  }
  if (provider === "google") {
    return createGoogleGenerativeAI({ apiKey: apiKey ?? "", baseURL: baseUrl, fetch: fetchImpl })(
      modelId,
    );
  }

  const spec = PROVIDER_SPECS[provider];
  let compatibleBaseUrl = (baseUrl ?? spec.defaultBaseUrl ?? "").replace(/\/+$/, "");
  if (provider === "ollama" && !/\/v\d+$/.test(compatibleBaseUrl)) {
    compatibleBaseUrl = `${compatibleBaseUrl}/v1`;
  }
  if (compatibleBaseUrl.length === 0) {
    throw new EkaError("VALIDATION_ERROR", `No base URL configured for provider ${provider}`);
  }

  return createOpenAICompatible({
    name: provider,
    apiKey: apiKey ?? "ollama",
    baseURL: compatibleBaseUrl,
    fetch: fetchImpl,
  })(modelId);
}

export function createLlmClient(opts: {
  model: string;
  projectRoot: string;
  env?: Record<string, string | undefined>;
  homeDir?: string;
  fetch?: typeof fetch;
}): LlmClient {
  const { provider, modelId } = parseModelString(opts.model);
  const spec = PROVIDER_SPECS[provider];
  const env = opts.env ?? process.env;
  const resolved = resolveApiKey(provider, {
    projectRoot: opts.projectRoot,
    env: opts.env,
    homeDir: opts.homeDir,
  });

  if (provider !== "ollama" && (resolved.key === null || resolved.key.length === 0)) {
    throw new EkaError("AUTH_MISSING_KEY", `Missing API key for ${provider}`, {
      remediation: `Set it with \`eka config set-key ${provider}\` or export ${spec.envKey}.`,
    });
  }

  const apiKey = resolved.key;
  const baseUrl = baseUrlFor(
    provider,
    env,
    provider === "ollama" ? (apiKey ?? undefined) : undefined,
  );
  const model = buildModel(provider, modelId, apiKey, baseUrl, opts.fetch);

  return {
    async generateText(input): Promise<LlmTextResult> {
      try {
        const result = await generateText({
          model,
          system: input.system,
          prompt: input.prompt,
          maxOutputTokens: input.maxOutputTokens,
          temperature: input.temperature,
          abortSignal: input.signal,
        });
        return {
          text: result.text,
          usage: {
            inputTokens: result.usage.inputTokens ?? 0,
            outputTokens: result.usage.outputTokens ?? 0,
          },
          finishReason: result.finishReason,
        };
      } catch (error) {
        const rawMessage = error instanceof Error ? error.message : String(error);
        const message = redactSecret(rawMessage, apiKey);
        throw new EkaError("LLM_REQUEST_FAILED", message || "LLM request failed", { cause: error });
      }
    },
  };
}
