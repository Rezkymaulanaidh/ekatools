import {
  addCustomProvider,
  type BuiltinProviderId,
  clearBuiltinProviderOverride,
  getProviderSpec,
  getProviderSpecs,
  listProviderKeyStatus,
  maskSecret,
  type ProviderSpec,
  redactSecret,
  removeCustomProvider,
  removeProviderKey,
  resolveApiKey,
  setBuiltinProviderOverride,
  setProviderKey,
  updateCustomProvider,
} from "@ekatools/core";
import {
  builtinProviderOverrideSchema,
  customProviderInputSchema,
  EkaError,
  type ProviderInfo,
  setProviderKeyRequestSchema,
} from "@ekatools/shared";
import type { Context, Hono } from "hono";
import type { RouteContext } from "./context";
import { parseJsonBody, requireProjectById } from "./helpers";

interface ProviderProbe {
  url: string;
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: string;
}

function buildProviderProbe(
  provider: ProviderSpec,
  key: string | null,
  env: Record<string, string | undefined>,
): ProviderProbe {
  const envBase = provider.baseUrlEnv ? env[provider.baseUrlEnv]?.trim() : undefined;
  const base = (
    (envBase && envBase.length > 0 ? envBase : provider.defaultBaseUrl) ??
    (provider.custom ? "" : "")
  ).replace(/\/+$/, "");

  if (provider.id === "ollama") {
    const ollamaBase = base.replace(/\/v1$/, "");
    return { url: `${ollamaBase}/api/tags`, method: "GET", headers: {} };
  }

  if (provider.id === "anthropic" || provider.protocol === "anthropic") {
    return {
      url: `${base}/messages`,
      method: "POST",
      headers: {
        "x-api-key": key ?? "",
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: provider.defaultModels[0] ?? "claude-sonnet-4-20250514",
        max_tokens: 1,
        messages: [{ role: "user", content: "ping" }],
      }),
    };
  }

  if (provider.id === "google") {
    return {
      url: `${base}${provider.validatePath}`,
      method: "GET",
      headers: { "x-goog-api-key": key ?? "" },
    };
  }

  const headers: Record<string, string> = {};
  if (key !== null) headers.Authorization = `Bearer ${key}`;
  return { url: `${base}${provider.validatePath}`, method: "GET", headers };
}

function toProviderInfo(
  spec: ProviderSpec,
  status: ReturnType<typeof listProviderKeyStatus>[number],
): ProviderInfo {
  return {
    id: spec.id,
    label: spec.label,
    envKey: status.envKey,
    configured: status.configured,
    source: status.source,
    masked: status.masked,
    defaultModels: spec.defaultModels,
    custom: spec.custom === true,
    protocol: spec.protocol ?? (spec.id === "anthropic" ? "anthropic" : "openai-compatible"),
    overridden: spec.overridden === true,
    keyRequired: spec.keyRequired,
    baseUrl: spec.custom ? (spec.baseUrl ?? null) : (spec.defaultBaseUrl ?? null),
    validatePath: spec.validatePath,
  };
}

function listProviders(ctx: RouteContext, projectRoot: string = ctx.projectRoot): ProviderInfo[] {
  const specs = getProviderSpecs(ctx.homeDir);
  const statuses = listProviderKeyStatus({
    projectRoot,
    env: ctx.env,
    homeDir: ctx.homeDir,
  });
  return statuses.flatMap((status) => {
    const spec = specs[status.provider];
    return spec ? [toProviderInfo(spec, status)] : [];
  });
}

async function resolveProjectRoot(c: Context, ctx: RouteContext): Promise<string> {
  const projectId = c.req.query("projectId");
  if (!projectId) return ctx.projectRoot;
  const project = await requireProjectById(ctx, projectId);
  return project.rootPath;
}

export function registerProviderRoutes(app: Hono, ctx: RouteContext): void {
  app.get("/api/providers", async (c) => {
    const projectRoot = await resolveProjectRoot(c, ctx);
    return c.json({ providers: listProviders(ctx, projectRoot) });
  });

  app.post("/api/providers/custom", async (c) => {
    const body = await parseJsonBody(c, customProviderInputSchema);
    addCustomProvider(ctx.homeDir, body);
    const providers = listProviders(ctx, await resolveProjectRoot(c, ctx));
    const provider = providers.find((item) => item.id === body.id);
    if (!provider) {
      throw new EkaError("VALIDATION_ERROR", `Could not create provider ${body.id}`);
    }
    return c.json({ provider, providers }, 201);
  });

  app.put("/api/providers/custom/:id", async (c) => {
    const id = c.req.param("id");
    const body = await parseJsonBody(c, customProviderInputSchema);
    updateCustomProvider(ctx.homeDir, id, body);
    const providers = listProviders(ctx, await resolveProjectRoot(c, ctx));
    const provider = providers.find((item) => item.id === id);
    if (!provider) {
      throw new EkaError("NOT_FOUND", `Unknown provider "${id}"`);
    }
    return c.json({ provider, providers });
  });

  app.delete("/api/providers/custom/:id", async (c) => {
    const id = c.req.param("id");
    const removed = removeCustomProvider(ctx.homeDir, id);
    if (!removed) {
      throw new EkaError("NOT_FOUND", `Unknown provider "${id}"`, {
        remediation: "List providers with GET /api/providers.",
      });
    }
    return c.json({
      removed: true,
      providers: listProviders(ctx, await resolveProjectRoot(c, ctx)),
    });
  });

  app.put("/api/providers/:id/config", async (c) => {
    const id = c.req.param("id");
    const body = await parseJsonBody(c, builtinProviderOverrideSchema);
    setBuiltinProviderOverride(ctx.homeDir, id as BuiltinProviderId, body);
    const providers = listProviders(ctx, await resolveProjectRoot(c, ctx));
    const provider = providers.find((item) => item.id === id);
    if (!provider) {
      throw new EkaError("NOT_FOUND", `Unknown provider "${id}"`);
    }
    return c.json({ provider, providers });
  });

  app.delete("/api/providers/:id/config", async (c) => {
    const id = c.req.param("id");
    clearBuiltinProviderOverride(ctx.homeDir, id as BuiltinProviderId);
    const providers = listProviders(ctx, await resolveProjectRoot(c, ctx));
    const provider = providers.find((item) => item.id === id);
    if (!provider) {
      throw new EkaError("NOT_FOUND", `Unknown provider "${id}"`);
    }
    return c.json({ provider, providers });
  });

  app.put("/api/providers/:id/key", async (c) => {
    const id = c.req.param("id");
    const body = await parseJsonBody(c, setProviderKeyRequestSchema);
    const projectRoot = await resolveProjectRoot(c, ctx);
    setProviderKey(id, body.key, { projectRoot, homeDir: ctx.homeDir });
    const providers = listProviders(ctx, projectRoot);
    const provider = providers.find((item) => item.id === id);
    if (!provider) {
      throw new EkaError("NOT_FOUND", `Unknown provider "${id}"`);
    }
    return c.json({ provider, providers });
  });

  app.delete("/api/providers/:id/key", async (c) => {
    const id = c.req.param("id");
    const projectRoot = await resolveProjectRoot(c, ctx);
    const removed = removeProviderKey(id, { projectRoot, homeDir: ctx.homeDir });
    return c.json({ removed, providers: listProviders(ctx, projectRoot) });
  });

  app.post("/api/providers/:id/test", async (c) => {
    const providerId = c.req.param("id");
    const spec = getProviderSpec(providerId, ctx.homeDir);
    if (!spec) {
      const supported = Object.keys(getProviderSpecs(ctx.homeDir));
      throw new EkaError("NOT_FOUND", `Unknown provider ${providerId}`, {
        details: { supportedProviders: supported },
        remediation: `Use one of: ${supported.join(", ")}.`,
      });
    }
    const projectRoot = await resolveProjectRoot(c, ctx);
    const resolved = resolveApiKey(providerId, {
      projectRoot,
      env: ctx.env,
      homeDir: ctx.homeDir,
    });

    if (spec.keyRequired && (resolved.key === null || resolved.key.length === 0)) {
      throw new EkaError("AUTH_MISSING_KEY", `Missing API key for ${providerId}`, {
        remediation: `Set it with \`eka config set-key ${providerId}\` or export ${spec.envKey}.`,
      });
    }

    const probe = buildProviderProbe(spec, resolved.key, ctx.env);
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
      throw new EkaError("LLM_REQUEST_FAILED", message || `Could not reach ${providerId}`, {
        details: {
          provider: providerId,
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
          provider: providerId,
          masked: resolved.key ? maskSecret(resolved.key) : null,
        },
        remediation: `Verify the ${providerId} API key with \`eka config set-key ${providerId}\` and retry.`,
      });
    }

    return c.json({ ok: true, provider: providerId, source: resolved.source });
  });
}
