import { redactSecrets } from "../export/secret-scan";
import type { ProcessExecutor, ProcessHandle } from "./executor";

export const COMMAND_OUTPUT_CAP_BYTES = 1024 * 1024;
export const COMMAND_TIMEOUT_MAX_SECONDS = 300;
export const COMMAND_TIMEOUT_DEFAULT_SECONDS = 120;

export interface CommandRunInput {
  command: string;
  cwd: string;
  timeoutSeconds?: number;
  signal?: AbortSignal;
}

export interface CommandRunResult {
  ok: boolean;
  exitCode: number | null;
  output: string;
  timedOut: boolean;
}

export type CommandRunner = (input: CommandRunInput) => Promise<CommandRunResult>;

function capBytes(text: string, limit: number): string {
  if (Buffer.byteLength(text, "utf8") <= limit) return text;
  let truncated = Buffer.from(text, "utf8").subarray(0, limit).toString("utf8");
  while (Buffer.byteLength(truncated, "utf8") > limit && truncated.length > 0) {
    truncated = truncated.slice(0, -1);
  }
  return `${truncated}\n...[truncated]`;
}

function readText(stream: ReadableStream<Uint8Array> | null): Promise<string> {
  if (!stream) return Promise.resolve("");
  return new Response(stream).text().catch(() => "");
}

export function createCommandRunner(
  executor: ProcessExecutor,
  opts: { maxOutputBytes?: number } = {},
): CommandRunner {
  const maxOutputBytes = opts.maxOutputBytes ?? COMMAND_OUTPUT_CAP_BYTES;
  return async (input) => {
    if (input.signal?.aborted) {
      return { ok: false, exitCode: null, output: "", timedOut: false };
    }
    const timeoutSeconds = Math.min(
      Math.max(input.timeoutSeconds ?? COMMAND_TIMEOUT_DEFAULT_SECONDS, 0.001),
      COMMAND_TIMEOUT_MAX_SECONDS,
    );
    const timeoutMs = timeoutSeconds * 1000;
    let handle: ProcessHandle;
    try {
      handle = executor.spawn({
        argv: ["/bin/sh", "-c", input.command],
        cwd: input.cwd,
        env: {
          PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
          HOME: process.env.HOME ?? "/tmp",
        },
      });
    } catch (error) {
      const message = `Failed to spawn command: ${error instanceof Error ? error.message : String(error)}`;
      return {
        ok: false,
        exitCode: null,
        output: capBytes(redactSecrets(message), maxOutputBytes),
        timedOut: false,
      };
    }

    let timedOut = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const onTimeout = () => {
      timedOut = true;
      handle.kill("SIGTERM");
      killTimer = setTimeout(() => {
        try {
          handle.kill("SIGKILL");
        } catch {
          // process group already gone
        }
      }, 5000);
      killTimer.unref?.();
    };
    const onAbort = () => {
      try {
        handle.kill("SIGKILL");
      } catch {
        // process group already gone
      }
    };
    const timer = setTimeout(onTimeout, timeoutMs);
    timer.unref?.();
    input.signal?.addEventListener("abort", onAbort, { once: true });
    if (input.signal?.aborted) onAbort();

    try {
      const [stdout, stderr, exitCode] = await Promise.all([
        readText(handle.stdout),
        readText(handle.stderr),
        handle.exited.catch(() => -1),
      ]);
      const raw = `${stdout}${stderr.length > 0 ? `\n${stderr}` : ""}`;
      const output = capBytes(redactSecrets(raw), maxOutputBytes);
      const aborted = input.signal?.aborted ?? false;
      return {
        ok: exitCode === 0 && !timedOut && !aborted,
        exitCode,
        output,
        timedOut,
      };
    } finally {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      input.signal?.removeEventListener("abort", onAbort);
    }
  };
}
