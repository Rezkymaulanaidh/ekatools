import {
  listProviderKeyStatus,
  maskSecret,
  PROVIDER_SPECS,
  type ProviderId,
  redactSecret,
  resolveApiKey,
} from "@ekatools/core";
import { EkaError, type ProviderInfo } from "@ekatools/shared";
import type { Hono } from "hono";
import type { RouteContext } from "./context";

interface ProviderProbe {
  url: string;
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: string;
}

function buildProviderProbe(
  provider: ProviderId,
  key: string | null,
  env: Record<string, string | undefined>,
): ProviderProbe {
  const spec = PROVIDER_SPECS[provider];
  const envBase = spec.baseUrlEnv ? env[spec.baseUrlEnv]?.trim() : undefined;
  const base = ((envBase && envBase.length > 0 ? envBase : spec.defaultBaseUrl) ?? "").replace(
    /\/+$/,
    "",
  );

  if (provider === "ollama") {
    const ollamaBase = base.replace(/\/v1$/, "");
    return { url: `${ollamaBase}/api/tags`, method: "GET", headers: {} };
  }

  if (provider === "anthropic") {
    return {
      url: `${base}/messages`,
      method: "POST",
      headers: {
        "x-api-key": key ?? "",
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: spec.defaultModels[0] ?? "claude-sonnet-4-20250514",
        max_tokens: 1,
        messages: [{ role: "user", content: "ping" }],
      }),
    };
  }

  if (provider === "google") {
    return {
      url: `${base}${spec.validatePath}`,
      method: "GET",
      headers: { "x-goog-api-key": key ?? "" },
    };
  }

  const headers: Record<string, string> = {};
  if (key !== null) headers.Authorization = `Bearer ${key}`;
  return { url: `${base}${spec.validatePath}`, method: "GET", headers };
}

function isProviderId(value: string): value is ProviderId {
  return value in PROVIDER_SPECS;
}

export function registerProviderRoutes(app: Hono, ctx: RouteContext): void {
  app.get("/api/providers", (c) => {
    const statuses = listProviderKeyStatus({
      projectRoot: ctx.projectRoot,
      env: ctx.env,
      homeDir: ctx.homeDir,
    });
    const providers: ProviderInfo[] = statuses.map((status) => {
      const spec = PROVIDER_SPECS[status.provider];
      return {
        id: status.provider,
        envKey: status.envKey,
        configured: status.configured,
        source: status.source,
        masked: status.masked,
        defaultModels: spec.defaultModels,
      };
    });
    return c.json({ providers });
  });

  app.post("/api/providers/:id/test", async (c) => {
    const rawId = c.req.param("id");
    if (!isProviderId(rawId)) {
      throw new EkaError("NOT_FOUND", `Unknown provider ${rawId}`, {
        details: { supportedProviders: Object.keys(PROVIDER_SPECS) },
        remediation: `Use one of: ${Object.keys(PROVIDER_SPECS).join(", ")}.`,
      });
    }
    const provider = rawId;
    const spec = PROVIDER_SPECS[provider];
    const resolved = resolveApiKey(provider, {
      projectRoot: ctx.projectRoot,
      env: ctx.env,
      homeDir: ctx.homeDir,
    });

    if (spec.keyRequired && (resolved.key === null || resolved.key.length === 0)) {
      throw new EkaError("AUTH_MISSING_KEY", `Missing API key for ${provider}`, {
        remediation: `Set it with \`eka config set-key ${provider}\` or export ${spec.envKey}.`,
      });
    }

    const probe = buildProviderProbe(provider, resolved.key, ctx.env);
    const fetchImpl = ctx.fetchImpl ?? fetch;
    let response: Response;
    try {
      response = await fetchImpl(probe.url, {
        method: probe.method,
        headers: probe.headers,
        ...(probe.body !== undefined ? { body: probe.body } : {}),
        signal: AbortSignal.timeout(5000),
      });
    } catch (error) {
      const rawMessage =
        error instanceof Error
          ? error.name === "TimeoutError"
            ? "Provider validation timed out after 5000ms"
            : error.message
          : String(error);
      const message = resolved.key ? redactSecret(rawMessage, resolved.key) : rawMessage;
      throw new EkaError("LLM_REQUEST_FAILED", message || `Could not reach ${provider}`, {
        details: {
          provider,
          masked: resolved.key ? maskSecret(resolved.key) : null,
        },
        remediation: `Check that ${probe.url} is reachable and retry.`,
        cause: error,
      });
    }

    if (!response.ok) {
      let text = "";
      try {
        text = await response.text();
      } catch {
        text = "";
      }
      const rawMessage =
        text.trim().length > 0 ? text.trim() : `Provider returned HTTP ${response.status}`;
      const maskedMessage = resolved.key
        ? rawMessage.split(resolved.key).join(maskSecret(resolved.key))
        : rawMessage;
      throw new EkaError("LLM_REQUEST_FAILED", maskedMessage.slice(0, 1000), {
        details: {
          status: response.status,
          provider,
          masked: resolved.key ? maskSecret(resolved.key) : null,
        },
        remediation: `Verify the ${provider} API key with \`eka config set-key ${provider}\` and retry.`,
      });
    }

    return c.json({ ok: true, provider, source: resolved.source });
  });
}
