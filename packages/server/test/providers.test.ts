import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { setProviderKey } from "@ekatools/core";
import type { ProviderInfo } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupDirs, createTestApp, jsonRequest, readError } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

const OPENAI_KEY = "sk-test-0123456789abcdef";

interface CapturedRequest {
  url: string;
  init?: RequestInit;
}

function stubFetch(
  requests: CapturedRequest[],
  respond: (url: string, init?: RequestInit) => Response | Promise<Response>,
): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    requests.push({ url, init });
    return respond(url, init);
  }) as unknown as typeof fetch;
}

describe("provider routes", () => {
  it("lists providers with masked keys and never exposes plaintext", async () => {
    const { app, dir, close } = await createTestApp({ env: {} });
    try {
      setProviderKey("openai", OPENAI_KEY, { projectRoot: dir });
      const envPath = join(dir, ".ekatools", ".env.local");
      expect(statSync(envPath).mode & 0o777).toBe(0o600);

      const response = await jsonRequest(app, "/api/providers");
      expect(response.status).toBe(200);
      const raw = await response.text();
      expect(raw).not.toContain(OPENAI_KEY);
      const body = JSON.parse(raw) as { providers: ProviderInfo[] };
      expect(body.providers).toHaveLength(7);
      const openai = body.providers.find((provider) => provider.id === "openai");
      expect(openai).toMatchObject({
        id: "openai",
        envKey: "OPENAI_API_KEY",
        configured: true,
        source: "project",
        defaultModels: ["gpt-4.1"],
      });
      expect(openai?.masked).toContain("sk-t");
      expect(openai?.masked).toContain("(len 24)");
      const anthropic = body.providers.find((provider) => provider.id === "anthropic");
      expect(anthropic?.configured).toBe(false);
      expect(anthropic?.masked).toBeNull();
    } finally {
      close();
    }
  });

  it("validates an OpenAI key with the injected fetch", async () => {
    const requests: CapturedRequest[] = [];
    const fetchImpl = stubFetch(
      requests,
      () => new Response(JSON.stringify({ data: [] }), { status: 200 }),
    );
    const { app, dir, close } = await createTestApp({ env: {}, fetchImpl });
    try {
      setProviderKey("openai", OPENAI_KEY, { projectRoot: dir });
      const response = await jsonRequest(app, "/api/providers/openai/test", {
        method: "POST",
        body: {},
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        ok: boolean;
        provider: string;
        source: string;
      };
      expect(body).toEqual({ ok: true, provider: "openai", source: "project" });
      expect(requests).toHaveLength(1);
      expect(requests[0]?.url).toBe("https://api.openai.com/v1/models");
      const headers = new Headers(requests[0]?.init?.headers);
      expect(headers.get("authorization")).toBe(`Bearer ${OPENAI_KEY}`);
    } finally {
      close();
    }
  });

  it("surfaces provider failures with the key masked and status 422", async () => {
    const requests: CapturedRequest[] = [];
    const fetchImpl = stubFetch(requests, (url) => {
      if (url.includes("anthropic")) {
        return new Response(
          JSON.stringify({
            error: { message: `invalid x-api-key ${OPENAI_KEY}` },
          }),
          { status: 401 },
        );
      }
      return new Response(
        JSON.stringify({
          error: { message: `Incorrect API key provided: ${OPENAI_KEY}` },
        }),
        { status: 401 },
      );
    });
    const { app, dir, close } = await createTestApp({ env: {}, fetchImpl });
    try {
      setProviderKey("openai", OPENAI_KEY, { projectRoot: dir });
      const response = await jsonRequest(app, "/api/providers/openai/test", {
        method: "POST",
        body: {},
      });
      expect(response.status).toBe(422);
      const raw = await response.text();
      expect(raw).not.toContain(OPENAI_KEY);
      const body = JSON.parse(raw) as {
        error: {
          code: string;
          message: string;
          details?: { status?: number; provider?: string };
          remediation?: string;
        };
      };
      expect(body.error.code).toBe("LLM_REQUEST_FAILED");
      expect(body.error.details).toMatchObject({ status: 401, provider: "openai" });
      expect(body.error.message).toContain("Incorrect API key provided");
      expect(body.error.message).toContain("sk-t");
      expect(typeof body.error.remediation).toBe("string");

      setProviderKey("anthropic", OPENAI_KEY, { projectRoot: dir });
      const anthropic = await jsonRequest(app, "/api/providers/anthropic/test", {
        method: "POST",
        body: {},
      });
      expect(anthropic.status).toBe(422);
      const anthropicReq = requests[1];
      expect(anthropicReq?.url).toBe("https://api.anthropic.com/v1/messages");
      expect(anthropicReq?.init?.method).toBe("POST");
      const anthropicHeaders = new Headers(anthropicReq?.init?.headers);
      expect(anthropicHeaders.get("x-api-key")).toBe(OPENAI_KEY);
    } finally {
      close();
    }
  });

  it("returns AUTH_MISSING_KEY for providers that require a key", async () => {
    const { app, close } = await createTestApp({ env: {} });
    try {
      const response = await jsonRequest(app, "/api/providers/anthropic/test", {
        method: "POST",
        body: {},
      });
      expect(response.status).toBe(401);
      const body = await readError(response);
      expect(body.error.code).toBe("AUTH_MISSING_KEY");
      expect(body.error.remediation).toContain("set-key anthropic");
    } finally {
      close();
    }
  });

  it("returns 404 for an unknown provider", async () => {
    const { app, close } = await createTestApp({ env: {} });
    try {
      const response = await jsonRequest(app, "/api/providers/nope/test", {
        method: "POST",
        body: {},
      });
      expect(response.status).toBe(404);
      expect((await readError(response)).error.code).toBe("NOT_FOUND");
    } finally {
      close();
    }
  });

  it("sets and removes a provider key in the project env file", async () => {
    const { app, dir, close } = await createTestApp({ env: {} });
    try {
      const saved = await jsonRequest(app, "/api/providers/openai/key", {
        method: "PUT",
        body: { key: OPENAI_KEY },
      });
      expect(saved.status).toBe(200);
      const savedRaw = await saved.text();
      expect(savedRaw).not.toContain(OPENAI_KEY);
      const savedBody = JSON.parse(savedRaw) as {
        provider: ProviderInfo;
        providers: ProviderInfo[];
      };
      expect(savedBody.provider).toMatchObject({
        id: "openai",
        configured: true,
        source: "project",
      });
      expect(savedBody.provider.masked).toContain("sk-t");
      expect(savedBody.providers.find((p) => p.id === "openai")?.configured).toBe(true);

      const envPath = join(dir, ".ekatools", ".env.local");
      expect(statSync(envPath).mode & 0o777).toBe(0o600);

      const removed = await jsonRequest(app, "/api/providers/openai/key", { method: "DELETE" });
      expect(removed.status).toBe(200);
      const removedBody = (await removed.json()) as {
        removed: boolean;
        providers: ProviderInfo[];
      };
      expect(removedBody.removed).toBe(true);
      expect(removedBody.providers.find((p) => p.id === "openai")).toMatchObject({
        configured: false,
        source: "missing",
        masked: null,
      });
    } finally {
      close();
    }
  });

  it("creates, updates, lists and deletes custom providers in the user config file", async () => {
    const { app, homeDir, close } = await createTestApp({ env: {} });
    try {
      const input = {
        id: "acme",
        label: "Acme AI",
        baseUrl: "https://api.acme.test/v1/",
        envKey: "ACME_API_KEY",
        keyRequired: true,
        defaultModels: ["acme-1"],
      };
      const created = await jsonRequest(app, "/api/providers/custom", {
        method: "POST",
        body: input,
      });
      expect(created.status).toBe(201);
      const createdBody = (await created.json()) as {
        provider: ProviderInfo;
        providers: ProviderInfo[];
      };
      expect(createdBody.provider).toMatchObject({
        id: "acme",
        label: "Acme AI",
        custom: true,
        baseUrl: "https://api.acme.test/v1",
        validatePath: "/models",
        keyRequired: true,
        configured: false,
      });
      expect(createdBody.providers).toHaveLength(8);

      const file = join(homeDir, ".config", "ekatools", "providers.json");
      expect(existsSync(file)).toBe(true);
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
        schemaVersion: 1,
        providers: [{ id: "acme" }],
      });

      const duplicate = await jsonRequest(app, "/api/providers/custom", {
        method: "POST",
        body: input,
      });
      expect(duplicate.status).toBe(400);
      expect((await readError(duplicate)).error.code).toBe("VALIDATION_ERROR");

      const bad = await jsonRequest(app, "/api/providers/custom", {
        method: "POST",
        body: { ...input, id: "openai" },
      });
      expect(bad.status).toBe(400);
      expect((await readError(bad)).error.code).toBe("VALIDATION_ERROR");

      const updated = await jsonRequest(app, "/api/providers/custom/acme", {
        method: "PUT",
        body: { ...input, label: "Acme Labs" },
      });
      expect(updated.status).toBe(200);
      expect(((await updated.json()) as { provider: ProviderInfo }).provider.label).toBe(
        "Acme Labs",
      );

      const removed = await jsonRequest(app, "/api/providers/custom/acme", { method: "DELETE" });
      expect(removed.status).toBe(200);
      const listed = (await (await jsonRequest(app, "/api/providers")).json()) as {
        providers: ProviderInfo[];
      };
      expect(listed.providers).toHaveLength(7);
      expect(listed.providers.some((p) => p.id === "acme")).toBe(false);
    } finally {
      close();
    }
  });

  it("tests a custom provider with its saved key and masks failures", async () => {
    const requests: CapturedRequest[] = [];
    const fetchImpl = stubFetch(
      requests,
      (url) =>
        new Response(JSON.stringify(url.includes("fail") ? { error: OPENAI_KEY } : { data: [] }), {
          status: url.includes("fail") ? 401 : 200,
        }),
    );
    const { app, close } = await createTestApp({ env: {}, fetchImpl });
    try {
      await jsonRequest(app, "/api/providers/custom", {
        method: "POST",
        body: {
          id: "acme",
          label: "Acme AI",
          baseUrl: "https://api.acme.test/v1",
          envKey: "ACME_API_KEY",
          keyRequired: true,
          defaultModels: ["acme-1"],
        },
      });
      await jsonRequest(app, "/api/providers/acme/key", {
        method: "PUT",
        body: { key: OPENAI_KEY },
      });
      const tested = await jsonRequest(app, "/api/providers/acme/test", {
        method: "POST",
        body: {},
      });
      expect(tested.status).toBe(200);
      expect(await tested.json()).toEqual({ ok: true, provider: "acme", source: "project" });
      expect(requests[0]?.url).toBe("https://api.acme.test/v1/models");
      expect(new Headers(requests[0]?.init?.headers).get("authorization")).toBe(
        `Bearer ${OPENAI_KEY}`,
      );

      await jsonRequest(app, "/api/providers/custom", {
        method: "POST",
        body: {
          id: "fail-acme",
          label: "Fail AI",
          baseUrl: "https://fail.acme.test/v1",
          envKey: "FAIL_ACME_API_KEY",
          keyRequired: true,
          defaultModels: ["fail-1"],
        },
      });
      await jsonRequest(app, "/api/providers/fail-acme/key", {
        method: "PUT",
        body: { key: OPENAI_KEY },
      });
      const failed = await jsonRequest(app, "/api/providers/fail-acme/test", {
        method: "POST",
        body: {},
      });
      expect(failed.status).toBe(422);
      const raw = await failed.text();
      expect(raw).not.toContain(OPENAI_KEY);
      expect((JSON.parse(raw) as { error: { code: string } }).error.code).toBe(
        "LLM_REQUEST_FAILED",
      );
    } finally {
      close();
    }
  });

  it("supports custom Anthropic protocol probes and built-in endpoint overrides", async () => {
    const requests: CapturedRequest[] = [];
    const fetchImpl = stubFetch(requests, (url) => {
      if (url.endsWith("/messages")) {
        return new Response(JSON.stringify({ content: [{ type: "text", text: "pong" }] }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    });
    const { app, close } = await createTestApp({ env: {}, fetchImpl });
    try {
      const created = await jsonRequest(app, "/api/providers/custom", {
        method: "POST",
        body: {
          id: "claude-proxy",
          label: "Claude Proxy",
          baseUrl: "https://claude.example.test/v1",
          envKey: "CLAUDE_PROXY_API_KEY",
          keyRequired: true,
          defaultModels: ["claude-proxy-1"],
          protocol: "anthropic",
        },
      });
      expect(created.status).toBe(201);
      const createdBody = (await created.json()) as { provider: ProviderInfo };
      expect(createdBody.provider).toMatchObject({
        id: "claude-proxy",
        protocol: "anthropic",
        baseUrl: "https://claude.example.test/v1",
      });
      await jsonRequest(app, "/api/providers/claude-proxy/key", {
        method: "PUT",
        body: { key: OPENAI_KEY },
      });
      const testedCustom = await jsonRequest(app, "/api/providers/claude-proxy/test", {
        method: "POST",
        body: {},
      });
      expect(testedCustom.status).toBe(200);
      expect(requests[0]?.url).toBe("https://claude.example.test/v1/messages");
      expect(requests[0]?.init?.method).toBe("POST");
      expect(new Headers(requests[0]?.init?.headers).get("x-api-key")).toBe(OPENAI_KEY);

      const override = await jsonRequest(app, "/api/providers/openai/config", {
        method: "PUT",
        body: {
          baseUrl: "https://proxy.openai.test/v1",
          defaultModels: ["gpt-proxy"],
        },
      });
      expect(override.status).toBe(200);
      const overrideBody = (await override.json()) as { provider: ProviderInfo };
      expect(overrideBody.provider).toMatchObject({
        id: "openai",
        protocol: "openai-compatible",
        overridden: true,
        baseUrl: "https://proxy.openai.test/v1",
        defaultModels: ["gpt-proxy"],
      });
      await jsonRequest(app, "/api/providers/openai/key", {
        method: "PUT",
        body: { key: OPENAI_KEY },
      });
      const testedOverride = await jsonRequest(app, "/api/providers/openai/test", {
        method: "POST",
        body: {},
      });
      expect(testedOverride.status).toBe(200);
      expect(requests[1]?.url).toBe("https://proxy.openai.test/v1/models");

      const reset = await jsonRequest(app, "/api/providers/openai/config", {
        method: "DELETE",
      });
      expect(reset.status).toBe(200);
      const resetBody = (await reset.json()) as { provider: ProviderInfo };
      expect(resetBody.provider).toMatchObject({
        id: "openai",
        overridden: false,
        baseUrl: "https://api.openai.com/v1",
        defaultModels: ["gpt-4.1"],
      });

      const invalid = await jsonRequest(app, "/api/providers/claude-proxy/config", {
        method: "PUT",
        body: { baseUrl: "https://not-builtin.example.test" },
      });
      expect(invalid.status).toBe(400);
    } finally {
      close();
    }

    const envRequests: CapturedRequest[] = [];
    const envFetch = stubFetch(
      envRequests,
      () => new Response(JSON.stringify({ data: [] }), { status: 200 }),
    );
    const envApp = await createTestApp({
      env: {
        OPENAI_API_KEY: OPENAI_KEY,
        OPENAI_BASE_URL: "https://env.openai.test/v1",
      },
      fetchImpl: envFetch,
    });
    try {
      await jsonRequest(envApp.app, "/api/providers/openai/config", {
        method: "PUT",
        body: { baseUrl: "https://proxy.openai.test/v1" },
      });
      const tested = await jsonRequest(envApp.app, "/api/providers/openai/test", {
        method: "POST",
        body: {},
      });
      expect(tested.status).toBe(200);
      expect(envRequests[0]?.url).toBe("https://env.openai.test/v1/models");
    } finally {
      envApp.close();
    }
  });

  it("rejects invalid custom provider details", async () => {
    const { app, close } = await createTestApp({ env: {} });
    try {
      for (const patch of [
        { id: "Bad_ID" },
        { envKey: "bad-key" },
        { baseUrl: "ftp://example.com" },
      ]) {
        const response = await jsonRequest(app, "/api/providers/custom", {
          method: "POST",
          body: {
            id: "acme",
            label: "Acme AI",
            baseUrl: "https://api.acme.test/v1",
            envKey: "ACME_API_KEY",
            keyRequired: true,
            defaultModels: ["acme-1"],
            ...patch,
          },
        });
        expect(response.status).toBe(400);
      }
    } finally {
      close();
    }
  });

  it("probes Ollama at /api/tags and handles network failures", async () => {
    const requests: CapturedRequest[] = [];
    const okFetch = stubFetch(requests, () => new Response("{}", { status: 200 }));
    const okApp = await createTestApp({ env: {}, fetchImpl: okFetch });
    try {
      const response = await jsonRequest(okApp.app, "/api/providers/ollama/test", {
        method: "POST",
        body: {},
      });
      expect(response.status).toBe(200);
      expect(requests[0]?.url).toBe("http://127.0.0.1:11434/api/tags");
      const headers = new Headers(requests[0]?.init?.headers);
      expect(headers.get("authorization")).toBeNull();
    } finally {
      okApp.close();
    }

    const failingFetch = (async () => {
      throw new TypeError("connect ECONNREFUSED 127.0.0.1:11434");
    }) as unknown as typeof fetch;
    const failApp = await createTestApp({ env: {}, fetchImpl: failingFetch });
    try {
      const response = await jsonRequest(failApp.app, "/api/providers/ollama/test", {
        method: "POST",
        body: {},
      });
      expect(response.status).toBe(422);
      const body = await readError(response);
      expect(body.error.code).toBe("LLM_REQUEST_FAILED");
      expect(body.error.message).toContain("ECONNREFUSED");
    } finally {
      failApp.close();
    }
  });
});
