import type { LlmClient } from "../llm/types";

export interface AgentToolResult {
  ok: boolean;
  summary: string;
  output?: string;
  exitCode?: number;
}

export interface AgentTool {
  name: string;
  inputSchema: unknown;
  execute(
    input: unknown,
    opts?: { worktree?: string; signal?: AbortSignal },
  ): Promise<AgentToolResult>;
}

export interface PolicyDecision {
  decision: "allow" | "deny" | "ask";
  reason: string;
}

export interface AgentPolicy {
  evaluate(call: { tool: string; input: unknown }): PolicyDecision;
}

export interface AgentStepInput {
  system: string;
  prompt: string;
  tools: AgentTool[];
  llm: LlmClient;
  policy: AgentPolicy;
  signal?: AbortSignal;
}

export interface AgentStepResult {
  toolCalls: Array<{ tool: string; input: unknown }>;
  finalText?: string;
  usage: { inputTokens: number; outputTokens: number };
}

function parseToolCalls(raw: string): Array<{ tool: string; input: unknown }> | undefined {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{")) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const record = parsed as Record<string, unknown>;
  if (typeof record.tool !== "string") return undefined;
  return [{ tool: record.tool, input: record.input ?? {} }];
}

export async function runAgentStep(input: AgentStepInput): Promise<AgentStepResult> {
  const response = await input.llm.generateText({
    system: input.system,
    prompt: input.prompt,
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  });
  const toolCalls = parseToolCalls(response.text);
  if (toolCalls === undefined) {
    return { toolCalls: [], finalText: response.text, usage: response.usage };
  }
  return { toolCalls, usage: response.usage };
}
