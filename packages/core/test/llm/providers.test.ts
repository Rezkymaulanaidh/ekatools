import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EkaError } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { addCustomProvider, setBuiltinProviderOverride } from "../../src/config/custom-providers";
import { createLlmClient, parseModelString, redactSecret } from "../../src/llm/providers";

const dirs: string[] = [];

function tempDir(prefix = "ekatools-providers-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("parseModelString", () => {
  it("parses provider/model strings", () => {
    expect(parseModelString("openai/gpt-4.1")).toEqual({
      provider: "openai",
      modelId: "gpt-4.1",
    });
  });

  it("splits only on the first slash", () => {
    expect(parseModelString("openrouter/anthropic/claude-3.5")).toEqual({
      provider: "openrouter",
      modelId: "anthropic/claude-3.5",
    });
  });

  it("trims whitespace around parts", () => {
    expect(parseModelString("  openai / gpt-4.1  ")).toEqual({
      provider: "openai",
      modelId: "gpt-4.1",
    });
  });

  it.each(["gpt-4.1", "unknown/x", "openai/", "/gpt-4.1", ""])(
    "rejects invalid model string %j",
    (model) => {
      let caught: unknown;
      try {
        parseModelString(model);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(EkaError);
      const error = caught as EkaError;
      expect(error.code).toBe("VALIDATION_ERROR");
      expect(error.message).toMatch(/openai/);
    },
  );
});

describe("createLlmClient", () => {
  it("throws AUTH_MISSING_KEY when a required provider key is missing", () => {
    const dir = tempDir();
    const home = tempDir();
    let caught: unknown;
    try {
      createLlmClient({
        model: "openai/gpt-4.1",
        projectRoot: dir,
        env: {},
        homeDir: home,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EkaError);
    const error = caught as EkaError;
    expect(error.code).toBe("AUTH_MISSING_KEY");
    expect(error.message).toContain("openai");
    expect(error.remediation).toContain("eka config set-key openai");
    expect(error.remediation).toContain("OPENAI_API_KEY");
  });

  it("constructs a client with an env key without touching the network", () => {
    const dir = tempDir();
    const home = tempDir();
    const fakeFetch = (() => {
      throw new Error("network must not be called on construction");
    }) as unknown as typeof fetch;
    const client = createLlmClient({
      model: "openai/gpt-4.1",
      projectRoot: dir,
      env: { OPENAI_API_KEY: "sk-test-0123456789" },
      homeDir: home,
      fetch: fakeFetch,
    });
    expect(typeof client.generateText).toBe("function");
  });

  it("constructs an ollama client without a key", () => {
    const dir = tempDir();
    const home = tempDir();
    const client = createLlmClient({
      model: "ollama/llama3.2",
      projectRoot: dir,
      env: {},
      homeDir: home,
    });
    expect(typeof client.generateText).toBe("function");
  });

  it("constructs openai-compatible provider clients without network", () => {
    const dir = tempDir();
    const home = tempDir();
    for (const model of [
      "anthropic/claude-sonnet-4-20250514",
      "google/gemini-2.5-flash",
      "openrouter/openai/gpt-4.1",
      "groq/llama-3.3-70b-versatile",
      "mistral/mistral-large-latest",
    ]) {
      const client = createLlmClient({
        model,
        projectRoot: dir,
        env: {
          ANTHROPIC_API_KEY: "ant-test-0123456789",
          GOOGLE_GENERATIVE_AI_API_KEY: "goog-test-0123456789",
          OPENROUTER_API_KEY: "or-test-0123456789",
          GROQ_API_KEY: "groq-test-0123456789",
          MISTRAL_API_KEY: "mis-test-0123456789",
        },
        homeDir: home,
      });
      expect(typeof client.generateText).toBe("function");
    }
  });

  it("uses persisted built-in base URL overrides and lets env override them", async () => {
    const dir = tempDir();
    const home = tempDir();
    const requests: string[] = [];
    const fakeFetch = (async (input: RequestInfo | URL) => {
      requests.push(
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
      );
      return new Response(
        JSON.stringify({
          id: "msg_1",
          type: "message",
          role: "assistant",
          model: "claude-proxy",
          content: [{ type: "text", text: "ok" }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    setBuiltinProviderOverride(home, "anthropic", {
      baseUrl: "https://proxy.anthropic.test/v1",
      defaultModels: ["claude-proxy"],
    });
    const client = createLlmClient({
      model: "anthropic/claude-proxy",
      projectRoot: dir,
      env: { ANTHROPIC_API_KEY: "ant-test-0123456789" },
      homeDir: home,
      fetch: fakeFetch,
    });
    const result = await client.generateText({ system: "sys", prompt: "hello" });
    expect(result.text).toBe("ok");
    expect(requests[0]).toBe("https://proxy.anthropic.test/v1/messages");

    const envClient = createLlmClient({
      model: "anthropic/claude-proxy",
      projectRoot: dir,
      env: {
        ANTHROPIC_API_KEY: "ant-test-0123456789",
        ANTHROPIC_BASE_URL: "https://env.anthropic.test/v1",
      },
      homeDir: home,
      fetch: fakeFetch,
    });
    await envClient.generateText({ system: "sys", prompt: "hello" });
    expect(requests[1]).toBe("https://env.anthropic.test/v1/messages");
  });

  it("routes Anthropic-protocol custom providers through the Anthropic SDK", async () => {
    const dir = tempDir();
    const home = tempDir();
    addCustomProvider(home, {
      id: "claude-proxy",
      label: "Claude Proxy",
      baseUrl: "https://claude.example.test/v1",
      envKey: "CLAUDE_PROXY_API_KEY",
      keyRequired: true,
      defaultModels: ["claude-custom"],
      protocol: "anthropic",
    });
    let capturedUrl = "";
    let capturedHeaders: Headers | undefined;
    const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      capturedHeaders = new Headers(init?.headers);
      return new Response(
        JSON.stringify({
          id: "msg_1",
          type: "message",
          role: "assistant",
          model: "claude-custom",
          content: [{ type: "text", text: "ok" }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;
    const client = createLlmClient({
      model: "claude-proxy/claude-custom",
      projectRoot: dir,
      env: { CLAUDE_PROXY_API_KEY: "ant-test-0123456789" },
      homeDir: home,
      fetch: fakeFetch,
    });
    const result = await client.generateText({ system: "sys", prompt: "hello" });
    expect(result.text).toBe("ok");
    expect(capturedUrl).toBe("https://claude.example.test/v1/messages");
    expect(capturedHeaders?.get("x-api-key")).toBe("ant-test-0123456789");
  });

  it("redacts secrets from messages", () => {
    expect(redactSecret("failed with sk-secret-123 twice sk-secret-123", "sk-secret-123")).toBe(
      "failed with [REDACTED] twice [REDACTED]",
    );
    expect(redactSecret("no secret here", "")).toBe("no secret here");
  });

  it("wraps provider errors and redacts the API key", async () => {
    const dir = tempDir();
    const home = tempDir();
    const secret = "sk-test-super-secret-0123456789";
    const fakeFetch = (async () =>
      new Response(
        JSON.stringify({ error: { message: `Incorrect API key provided: ${secret}` } }),
        { status: 401, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch;

    const client = createLlmClient({
      model: "openai/gpt-4.1",
      projectRoot: dir,
      env: { OPENAI_API_KEY: secret },
      homeDir: home,
      fetch: fakeFetch,
    });

    let caught: unknown;
    try {
      await client.generateText({ system: "sys", prompt: "hello" });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EkaError);
    const error = caught as EkaError;
    expect(error.code).toBe("LLM_REQUEST_FAILED");
    expect(error.message).not.toContain(secret);
    expect(error.message).toContain("[REDACTED]");
  });
});
