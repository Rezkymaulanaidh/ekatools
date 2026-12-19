import type { LlmClient, LlmGenerateInput, LlmTextResult } from "./types";

export type FakeResponse =
  | string
  | {
      text: string;
      usage?: { inputTokens?: number; outputTokens?: number };
      finishReason?: string;
    }
  | Error;

export interface FakeLlmClient extends LlmClient {
  requests: LlmGenerateInput[];
  remaining(): number;
}

export function createFakeLlmClient(responses: FakeResponse[]): FakeLlmClient {
  const queue = [...responses];
  const requests: LlmGenerateInput[] = [];

  return {
    requests,
    remaining(): number {
      return queue.length;
    },
    async generateText(input: LlmGenerateInput): Promise<LlmTextResult> {
      requests.push(input);
      if (input.signal?.aborted) {
        throw new Error("FakeLlmClient: request aborted");
      }
      if (queue.length === 0) {
        throw new Error("FakeLlmClient: no scripted responses left");
      }
      const next = queue.shift() as FakeResponse;
      if (next instanceof Error) {
        throw next;
      }
      if (typeof next === "string") {
        return {
          text: next,
          usage: { inputTokens: 10, outputTokens: 10 },
          finishReason: "stop",
        };
      }
      return {
        text: next.text,
        usage: {
          inputTokens: next.usage?.inputTokens ?? 10,
          outputTokens: next.usage?.outputTokens ?? 10,
        },
        finishReason: next.finishReason ?? "stop",
      };
    },
  };
}
