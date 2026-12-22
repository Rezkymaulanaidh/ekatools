import type { RunEvent } from "@ekatools/shared";
import { ADAPTER_SPECS } from "./detect";
import { monitorProcess, spawnBinary } from "./opencode";
import { appendAgentLog, redactAdapterSecrets } from "./spawn";
import type { AdapterInfo, AdapterRunInput, AdapterRunResult, AgentAdapter } from "./types";

const CANCEL_KILL_GRACE_MS = 1_000;

export function createClaudeCodeAdapter(opts: {
  binary?: string;
  pathEnv?: string;
  homeEnv?: string;
}): AgentAdapter {
  const binary = opts.binary ?? "claude";
  const id = "claude-code" as const;
  const pathEnv = opts.pathEnv ?? process.env.PATH;
  return {
    id,
    binary,
    async detect(): Promise<AdapterInfo> {
      const which = Bun.which(binary, { PATH: pathEnv ?? "" });
      return {
        id,
        binary,
        available: which !== null,
        version: null,
        flags: [],
        installHint: ADAPTER_SPECS[id].installHint,
      };
    },
    async run(input: AdapterRunInput): Promise<AdapterRunResult> {
      const started = Date.now();
      const { proc } = await spawnBinary(
        [binary, "-p", input.prompt, "--output-format", "stream-json", "--verbose"],
        input,
        pathEnv,
        opts.homeEnv,
      );
      const signal = input.signal;
      const pid = proc.pid;
      const killGroup = (sig: NodeJS.Signals) => {
        try {
          process.kill(-pid, sig);
        } catch {
          // already gone
        }
      };
      signal?.addEventListener(
        "abort",
        () => {
          killGroup("SIGTERM");
          setTimeout(() => killGroup("SIGKILL"), CANCEL_KILL_GRACE_MS).unref();
        },
        { once: true },
      );
      let isErrored = false;
      const outcome = await monitorProcess(proc, {
        ...input,
        onLine: (line: string) => {
          if (line.length === 0) return;
          appendAgentLog(input.logDir, `${redactAdapterSecrets(line)}\n`);
          handleClaudeLine(line, input);
          if (line.includes('"is_error":true') || line.includes('"is_error": true')) {
            isErrored = true;
          }
        },
      });
      if (outcome.cancelled) {
        return {
          status: "cancelled",
          exitCode: outcome.exitCode,
          durationMs: Date.now() - started,
        };
      }
      if (outcome.exitCode !== 0 || isErrored) {
        input.onEvent({
          type: "run.failed",
          runId: input.runId,
          seq: 0,
          at: new Date().toISOString(),
          status: "failed",
          error: outcome.stderrTail.slice(-2000),
        });
        return { status: "failed", exitCode: outcome.exitCode, durationMs: Date.now() - started };
      }
      return { status: "succeeded", exitCode: outcome.exitCode, durationMs: Date.now() - started };
    },
  };
}

interface ClaudeMessage {
  type: string;
  subtype?: string;
  message?: {
    role?: string;
    content?: Array<{
      type: string;
      text?: string;
      name?: string;
      input?: unknown;
    }>;
  };
  is_error?: boolean;
  result?: string;
}

function handleClaudeLine(line: string, input: AdapterRunInput): void {
  let parsed: ClaudeMessage;
  try {
    parsed = JSON.parse(line) as ClaudeMessage;
  } catch {
    input.onEvent({
      type: "command.output",
      runId: input.runId,
      seq: 0,
      at: new Date().toISOString(),
      stream: "stdout",
      chunk: line,
    } satisfies RunEvent);
    return;
  }
  if (parsed.type === "assistant" && parsed.message?.content) {
    for (const block of parsed.message.content) {
      if (block.type === "text" && typeof block.text === "string") {
        input.onEvent({
          type: "agent.message",
          runId: input.runId,
          seq: 0,
          at: new Date().toISOString(),
          text: block.text,
        } satisfies RunEvent);
      } else if (block.type === "tool_use" && typeof block.name === "string") {
        input.onEvent({
          type: "tool.call",
          runId: input.runId,
          seq: 0,
          at: new Date().toISOString(),
          tool: block.name,
          input: block.input ?? {},
        } satisfies RunEvent);
      }
    }
    return;
  }
  if (parsed.type === "result") {
    const summary =
      typeof parsed.result === "string" && parsed.result.length > 0
        ? parsed.result
        : "claude-code finished";
    input.onEvent({
      type: "agent.message",
      runId: input.runId,
      seq: 0,
      at: new Date().toISOString(),
      text: summary,
    } satisfies RunEvent);
    return;
  }
  input.onEvent({
    type: "command.output",
    runId: input.runId,
    seq: 0,
    at: new Date().toISOString(),
    stream: "stdout",
    chunk: line,
  } satisfies RunEvent);
}
