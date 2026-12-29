export interface LlmTextResult {
  text: string;
  usage: { inputTokens: number; outputTokens: number };
  finishReason: string;
}

export interface LlmGenerateInput {
  system: string;
  prompt: string;
  maxOutputTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
}

export interface LlmToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface LlmImagePart {
  data: Uint8Array;
  mediaType: string;
}

export type LlmChatMessage =
  | { role: "user"; content: string; images?: LlmImagePart[] }
  | { role: "assistant"; content: string; thinking?: string; toolCalls?: LlmToolCall[] }
  | { role: "tool"; toolCallId: string; toolName: string; content: string };

export interface LlmToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface LlmStreamInput {
  system: string;
  messages: LlmChatMessage[];
  tools: LlmToolDefinition[];
  maxOutputTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
}

export type LlmStreamEvent =
  | { type: "thinking-delta"; delta: string }
  | { type: "text-delta"; delta: string }
  | { type: "tool-call"; toolCall: LlmToolCall }
  | {
      type: "finish";
      usage: { inputTokens: number; outputTokens: number };
      finishReason: string;
    };

export interface LlmClient {
  generateText(input: LlmGenerateInput): Promise<LlmTextResult>;
  streamChat?(input: LlmStreamInput): AsyncIterable<LlmStreamEvent>;
}

export interface LlmChatClient extends LlmClient {
  streamChat(input: LlmStreamInput): AsyncIterable<LlmStreamEvent>;
}

export type LlmClientFactory = (opts: {
  model: string;
  projectRoot: string;
  env?: Record<string, string | undefined>;
  homeDir?: string;
}) => LlmClient;
