import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EkaError } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createLlmClient, toSdkChatMessages, toSdkChatTools } from "../../src/llm/providers";
import type { LlmChatMessage, LlmToolDefinition } from "../../src/llm/types";

const dirs: string[] = [];

function tempDir(prefix = "ekatools-chat-stream-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("streaming LLM client", () => {
  it("returns a client with streamChat without network calls", () => {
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
    expect(typeof client.streamChat).toBe("function");
  });

  it("keeps invalid model errors unchanged", () => {
    const dir = tempDir();
    const home = tempDir();
    let caught: unknown;
    try {
      createLlmClient({ model: "not-a-model", projectRoot: dir, env: {}, homeDir: home });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EkaError);
    expect((caught as EkaError).code).toBe("VALIDATION_ERROR");
  });

  it("wraps stream provider errors and redacts the API key", async () => {
    const dir = tempDir();
    const home = tempDir();
    const secret = "sk-test-super-secret-stream-0123456789";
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
      for await (const event of client.streamChat({
        system: "system",
        messages: [{ role: "user", content: "hello" }],
        tools: [],
      })) {
        void event;
      }
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EkaError);
    const error = caught as EkaError;
    expect(error.code).toBe("LLM_REQUEST_FAILED");
    expect(error.message).toContain("[REDACTED]");
    expect(error.message).not.toContain(secret);
  });

  it("maps neutral chat messages to AI SDK model messages", () => {
    const messages: LlmChatMessage[] = [
      { role: "user", content: "Read the README" },
      {
        role: "assistant",
        content: "Reading now.",
        thinking: "hidden chain",
        toolCalls: [{ id: "call_1", name: "read_file", input: { path: "README.md" } }],
      },
      { role: "tool", toolCallId: "call_1", toolName: "read_file", content: "# Readme" },
    ];
    expect(toSdkChatMessages(messages)).toEqual([
      { role: "user", content: "Read the README" },
      {
        role: "assistant",
        content: [
          { type: "text", text: "Reading now." },
          {
            type: "tool-call",
            toolCallId: "call_1",
            toolName: "read_file",
            input: { path: "README.md" },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call_1",
            toolName: "read_file",
            output: { type: "text", value: "# Readme" },
          },
        ],
      },
    ]);
  });

  it("maps assistant tool calls without text and default empty content", () => {
    expect(
      toSdkChatMessages([
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "call_2", name: "list_dir", input: { path: "." } }],
        },
        { role: "assistant", content: "Done." },
      ]),
    ).toEqual([
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "call_2",
            toolName: "list_dir",
            input: { path: "." },
          },
        ],
      },
      { role: "assistant", content: "Done." },
    ]);
  });

  it("maps tool definitions to executable-free AI SDK tools", () => {
    const definitions: LlmToolDefinition[] = [
      {
        name: "read_file",
        description: "Read a file",
        parameters: {
          type: "object",
          properties: { path: { type: "string" } },
          required: ["path"],
        },
      },
    ];
    const tools = toSdkChatTools(definitions);
    expect(Object.keys(tools)).toEqual(["read_file"]);
    const tool = tools.read_file as { description?: string; execute?: unknown };
    expect(tool.description).toBe("Read a file");
    expect(tool.execute).toBeUndefined();
  });
});
