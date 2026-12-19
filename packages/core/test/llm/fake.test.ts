import { describe, expect, it } from "vitest";
import { createFakeLlmClient } from "../../src/llm/fake";

describe("createFakeLlmClient", () => {
  it("returns queued string responses with default usage and records requests", async () => {
    const client = createFakeLlmClient(["first", "second"]);
    expect(client.remaining()).toBe(2);

    const first = await client.generateText({ system: "sys", prompt: "p1" });
    expect(first).toEqual({
      text: "first",
      usage: { inputTokens: 10, outputTokens: 10 },
      finishReason: "stop",
    });
    expect(client.remaining()).toBe(1);
    expect(client.requests).toEqual([{ system: "sys", prompt: "p1" }]);

    const second = await client.generateText({ system: "sys", prompt: "p2", temperature: 0 });
    expect(second.text).toBe("second");
    expect(client.remaining()).toBe(0);
    expect(client.requests[1]).toEqual({ system: "sys", prompt: "p2", temperature: 0 });
  });

  it("supports object responses with custom usage and finishReason", async () => {
    const client = createFakeLlmClient([
      { text: "{}", usage: { inputTokens: 3, outputTokens: 4 }, finishReason: "length" },
      { text: "x", usage: { inputTokens: 7 } },
    ]);
    const first = await client.generateText({ system: "s", prompt: "p" });
    expect(first).toEqual({
      text: "{}",
      usage: { inputTokens: 3, outputTokens: 4 },
      finishReason: "length",
    });
    const second = await client.generateText({ system: "s", prompt: "p" });
    expect(second.usage).toEqual({ inputTokens: 7, outputTokens: 10 });
    expect(second.finishReason).toBe("stop");
  });

  it("throws scripted errors and continues with the queue", async () => {
    const client = createFakeLlmClient([new Error("boom"), "ok"]);
    await expect(client.generateText({ system: "s", prompt: "p" })).rejects.toThrow("boom");
    expect(client.remaining()).toBe(1);
    const result = await client.generateText({ system: "s", prompt: "p" });
    expect(result.text).toBe("ok");
  });

  it("throws when the queue is exhausted", async () => {
    const client = createFakeLlmClient([]);
    await expect(client.generateText({ system: "s", prompt: "p" })).rejects.toThrow(
      "FakeLlmClient: no scripted responses left",
    );
  });
});
