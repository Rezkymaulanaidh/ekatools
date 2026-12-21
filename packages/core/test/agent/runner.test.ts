import { describe, expect, it } from "vitest";
import { type AgentStepInput, type AgentTool, runAgentStep } from "../../src/agent/runner";

function tool(name: string, output: string): AgentTool {
  return {
    name,
    inputSchema: {} as never,
    async execute() {
      return { ok: true, summary: output, output };
    },
  };
}

function makeInput(overrides: Partial<AgentStepInput> = {}): AgentStepInput {
  return {
    system: "system prompt",
    prompt: "user prompt",
    tools: [tool("read_file", "contents"), tool("finish", "done")],
    llm: {
      async generateText() {
        return { text: "{}", usage: { inputTokens: 1, outputTokens: 1 }, finishReason: "stop" };
      },
    },
    policy: { evaluate: () => ({ decision: "allow", reason: "default" }) },
    ...overrides,
  };
}

describe("runAgentStep", () => {
  it("returns tool calls when the model emits JSON tool calls", async () => {
    const input = makeInput({
      llm: {
        async generateText() {
          return {
            text: '{"tool":"read_file","input":{"path":"a.txt"}}',
            usage: { inputTokens: 10, outputTokens: 5 },
            finishReason: "tool_calls",
          };
        },
      },
    });
    const result = await runAgentStep(input);
    expect(result.toolCalls).toEqual([{ tool: "read_file", input: { path: "a.txt" } }]);
    expect(result.usage).toEqual({ inputTokens: 10, outputTokens: 5 });
  });

  it("returns final text when the model does not emit tool JSON", async () => {
    const input = makeInput({
      llm: {
        async generateText() {
          return {
            text: "All done.",
            usage: { inputTokens: 2, outputTokens: 3 },
            finishReason: "stop",
          };
        },
      },
    });
    const result = await runAgentStep(input);
    expect(result.toolCalls).toEqual([]);
    expect(result.finalText).toBe("All done.");
  });

  it("wraps non-object JSON as final text", async () => {
    const input = makeInput({
      llm: {
        async generateText() {
          return { text: "null", usage: { inputTokens: 1, outputTokens: 1 }, finishReason: "stop" };
        },
      },
    });
    const result = await runAgentStep(input);
    expect(result.toolCalls).toEqual([]);
    expect(result.finalText).toBe("null");
  });

  it("propagates abort signals to the llm", async () => {
    const controller = new AbortController();
    controller.abort();
    let sawSignal: AbortSignal | undefined;
    const input = makeInput({
      signal: controller.signal,
      llm: {
        async generateText(input) {
          sawSignal = input.signal;
          return { text: "{}", usage: { inputTokens: 0, outputTokens: 0 }, finishReason: "stop" };
        },
      },
    });
    await runAgentStep(input);
    expect(sawSignal?.aborted).toBe(true);
  });
});
