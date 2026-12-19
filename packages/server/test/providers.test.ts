import { statSync } from "node:fs";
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
