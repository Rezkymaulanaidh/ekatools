import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { RunEvent } from "@ekatools/shared";

const MODEL_KEY_NAMES = [
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "OPENROUTER_API_KEY",
  "GROQ_API_KEY",
  "MISTRAL_API_KEY",
] as const;

const MODEL_KEY_PATTERN = new RegExp(
  `(${MODEL_KEY_NAMES.join("|")})\\s*[=:]\\s*"?[^\\s",}]+"?`,
  "gi",
);

export function buildAdapterEnv(input: {
  taskId: string;
  runId: string;
  worktree: string;
  pathEnv?: string;
  homeEnv?: string;
}): Record<string, string> {
  const env: Record<string, string> = {};
  const path = input.pathEnv ?? process.env.PATH;
  if (path !== undefined) env.PATH = path;
  const home = input.homeEnv ?? process.env.HOME;
  if (home !== undefined) env.HOME = home;
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (MODEL_KEY_NAMES.includes(key as (typeof MODEL_KEY_NAMES)[number])) continue;
    if (key === "PATH" || key === "HOME") continue;
    // Never leak ekatools session/config secrets or deploy/provider tokens.
    if (key.startsWith("EKA_")) continue;
    if (/_API_KEY$/.test(key) || /_(TOKEN|SECRET|PASSWORD)$/.test(key)) continue;
    env[key] = value;
  }
  env.EKA_TASK_ID = input.taskId;
  env.EKA_RUN_ID = input.runId;
  env.EKA_WORKTREE = input.worktree;
  return env;
}

/** Strip model key assignments from text before it touches agent.log. */
export function redactAdapterSecrets(text: string): string {
  return text.replace(MODEL_KEY_PATTERN, (_match, key: string) => `${key}=[REDACTED]`);
}

export function appendAgentLog(logDir: string, chunk: string): void {
  mkdirSync(logDir, { recursive: true });
  appendFileSync(join(logDir, "agent.log"), redactAdapterSecrets(chunk));
}

/** Read a stream, invoking onLine for each complete line; returns the raw text. */
export async function readStreamLines(
  stream: ReadableStream<Uint8Array>,
  onLine: (line: string) => void,
  onChunk: (chunk: string) => void,
): Promise<string> {
  let buffer = "";
  const decoder = new TextDecoder();
  const reader = stream.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const text = decoder.decode(value, { stream: true });
      onChunk(text);
      buffer += text;
      let newlineIndex = buffer.indexOf("\n");
      while (newlineIndex !== -1) {
        const line = buffer.slice(0, newlineIndex);
        buffer = buffer.slice(newlineIndex + 1);
        onLine(line);
        newlineIndex = buffer.indexOf("\n");
      }
    }
  } finally {
    reader.releaseLock();
  }
  buffer += decoder.decode();
  if (buffer.length > 0) {
    onChunk(buffer);
    onLine(buffer);
  }
  return "";
}

export function splitLines(text: string): string[] {
  return text.split("\n");
}

export type { RunEvent };
