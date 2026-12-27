import type { RunEvent } from "@ekatools/shared";
import {
  createHostProcessExecutor,
  type ProcessExecutor,
  type ProcessHandle,
} from "../sandbox/executor";
import { ADAPTER_SPECS } from "./detect";
import { appendAgentLog, buildAdapterEnv, readStreamLines } from "./spawn";
import type { AdapterInfo, AdapterRunInput, AdapterRunResult, AgentAdapter } from "./types";

const CANCEL_KILL_GRACE_MS = 1_000;

export function createOpencodeAdapter(opts: {
  binary?: string;
  pathEnv?: string;
  homeEnv?: string;
  processExecutor?: ProcessExecutor;
}): AgentAdapter {
  const binary = opts.binary ?? "opencode";
  const id = "opencode" as const;
  const pathEnv = opts.pathEnv ?? process.env.PATH;
  return {
    id,
    binary,
    async detect(): Promise<AdapterInfo> {
      const which = Bun.which(binary, { PATH: pathEnv ?? "" });
      return {
        id,
        binary,
        available: opts.processExecutor !== undefined || which !== null,
        version: null,
        flags: [],
        installHint: ADAPTER_SPECS[id].installHint,
      };
    },
    async run(input: AdapterRunInput): Promise<AdapterRunResult> {
      const started = Date.now();
      const { proc } = await spawnBinary(
        [binary, "run", input.prompt],
        input,
        pathEnv,
        opts.homeEnv,
        opts.processExecutor ?? input.processExecutor,
      );
      const outcome = await monitorProcess(proc, input);
      return { ...reportOutcome(outcome, input), durationMs: Date.now() - started };
    },
  };
}

export async function spawnBinary(
  args: string[],
  input: AdapterRunInput,
  pathEnv: string | undefined,
  homeEnv: string | undefined,
  processExecutor?: ProcessExecutor,
): Promise<{ proc: ProcessHandle; pid: number | null }> {
  const executor = processExecutor ?? input.processExecutor;
  const env = buildAdapterEnv({
    taskId: input.taskId,
    runId: input.runId,
    worktree: input.worktree,
    pathEnv,
    homeEnv,
  });
  const proc = executor
    ? executor.spawn({ argv: args, cwd: input.worktree, env })
    : createHostProcessExecutor().spawn({ argv: args, cwd: input.worktree, env });
  return { proc, pid: proc.pid };
}

export interface ProcessOutcome {
  status: "succeeded" | "failed" | "cancelled";
  exitCode: number;
  cancelled: boolean;
  stderrTail: string;
}

export async function monitorProcess(
  proc: ProcessHandle,
  input: AdapterRunInput & { onLine?: (line: string) => void },
): Promise<ProcessOutcome> {
  const signal = input.signal;
  let cancelled = Boolean(signal?.aborted);
  let forceKillTimer: ReturnType<typeof setTimeout> | undefined;
  const onAbort = () => {
    cancelled = true;
    try {
      proc.kill("SIGTERM");
    } catch {
      // already gone
    }
    forceKillTimer = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {
        // already gone
      }
    }, CANCEL_KILL_GRACE_MS);
    forceKillTimer.unref?.();
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  if (signal?.aborted) onAbort();
  let stderrBuffer = "";
  const handleStdout =
    input.onLine ??
    ((line: string) => {
      if (line.length === 0) return;
      appendAgentLog(input.logDir, `${line}\n`);
      input.onEvent({
        type: "agent.message",
        runId: input.runId,
        seq: 0,
        at: new Date().toISOString(),
        text: line,
      } satisfies RunEvent);
    });
  const readOptional = (
    stream: ReadableStream<Uint8Array> | null,
    onLine: (line: string) => void,
  ): Promise<string> => {
    if (!stream) return Promise.resolve("");
    return readStreamLines(stream, onLine, () => {});
  };
  try {
    await Promise.all([
      readOptional(proc.stdout, handleStdout),
      readOptional(proc.stderr, (line) => {
        if (line.length === 0) return;
        stderrBuffer = `${stderrBuffer}${line}\n`;
        appendAgentLog(input.logDir, `${line}\n`);
        input.onEvent({
          type: "command.output",
          runId: input.runId,
          seq: 0,
          at: new Date().toISOString(),
          stream: "stderr",
          chunk: line,
        } satisfies RunEvent);
      }),
      proc.exited,
    ]);
  } finally {
    signal?.removeEventListener("abort", onAbort);
    if (forceKillTimer) clearTimeout(forceKillTimer);
  }
  const exitCode = (await proc.exited) ?? -1;
  return {
    status: "succeeded",
    exitCode,
    cancelled: cancelled || (signal?.aborted ?? false),
    stderrTail: stderrBuffer,
  };
}

export function reportOutcome(outcome: ProcessOutcome, input: AdapterRunInput): AdapterRunResult {
  if (outcome.cancelled) {
    return { status: "cancelled", exitCode: outcome.exitCode, durationMs: 0 };
  }
  if (outcome.exitCode !== 0) {
    input.onEvent({
      type: "run.failed",
      runId: input.runId,
      seq: 0,
      at: new Date().toISOString(),
      status: "failed",
      error: `adapter_failed: exit code ${outcome.exitCode}`,
    } satisfies RunEvent);
    return { status: "failed", exitCode: outcome.exitCode, durationMs: 0 };
  }
  return { status: "succeeded", exitCode: outcome.exitCode, durationMs: 0 };
}
