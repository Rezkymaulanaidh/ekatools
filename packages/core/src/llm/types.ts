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

export interface LlmClient {
  generateText(input: LlmGenerateInput): Promise<LlmTextResult>;
}

export type LlmClientFactory = (opts: {
  model: string;
  projectRoot: string;
  env?: Record<string, string | undefined>;
  homeDir?: string;
}) => LlmClient;
