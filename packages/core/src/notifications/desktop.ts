import { findOnPath } from "../deploy/providers";

export type DesktopNotificationKind = "awaiting_review" | "run_failed" | "run_cancelled";

export interface DesktopNotificationInput {
  kind: DesktopNotificationKind;
  taskId: string;
  filesChanged?: number;
}

export interface DesktopNotificationMessage {
  title: string;
  body: string;
}

export interface DesktopNotificationResult {
  delivered: boolean;
  reason?: "unsupported_platform" | "missing_binary" | "failed" | "timeout";
}

export interface DesktopNotifierOptions {
  platform?: NodeJS.Platform;
  pathEnv?: string;
  env?: Record<string, string | undefined>;
  spawnImpl?: typeof Bun.spawn;
  timeoutMs?: number;
}

const MAX_BODY_LENGTH = 180;

function sanitizeText(value: string): string {
  let result = "";
  for (const char of value) {
    const code = char.charCodeAt(0);
    result += code < 0x20 || code === 0x7f ? " " : char;
  }
  return result.replace(/\s+/g, " ").trim();
}

function truncate(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, maxLength - 1)}…`;
}

export function formatDesktopNotification(
  input: DesktopNotificationInput,
): DesktopNotificationMessage {
  const taskId = truncate(sanitizeText(input.taskId), 40) || "Task";
  let body: string;
  if (input.kind === "run_failed") {
    body = `${taskId} failed — open ekatools for details.`;
  } else if (input.kind === "run_cancelled") {
    body = `${taskId} run cancelled.`;
  } else if (input.filesChanged !== undefined && input.filesChanged > 0) {
    const files = `${input.filesChanged} file${input.filesChanged === 1 ? "" : "s"} changed`;
    body = `${taskId} finished — ${files}, awaiting review.`;
  } else {
    body = `${taskId} finished — awaiting review.`;
  }
  return {
    title: "ekatools",
    body: truncate(sanitizeText(body), MAX_BODY_LENGTH),
  };
}

function appleScriptString(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export async function sendDesktopNotification(
  input: DesktopNotificationInput,
  options: DesktopNotifierOptions = {},
): Promise<DesktopNotificationResult> {
  const platform = options.platform ?? process.platform;
  const pathEnv = options.pathEnv ?? options.env?.PATH ?? process.env.PATH ?? "";
  const message = formatDesktopNotification(input);
  let command: string[];
  if (platform === "darwin") {
    const binary = findOnPath("osascript", pathEnv) ?? "/usr/bin/osascript";
    const script = `display notification ${appleScriptString(message.body)} with title ${appleScriptString(message.title)}`;
    command = [binary, "-e", script];
  } else if (platform === "linux") {
    const binary = findOnPath("notify-send", pathEnv);
    if (binary === null) return { delivered: false, reason: "missing_binary" };
    command = [binary, "--app-name=ekatools", message.title, message.body];
  } else {
    return { delivered: false, reason: "unsupported_platform" };
  }

  const spawn = options.spawnImpl ?? Bun.spawn;
  const timeoutMs = options.timeoutMs ?? 3000;
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = spawn(command, {
      stdout: "ignore",
      stderr: "ignore",
      stdin: "ignore",
    });
  } catch {
    return { delivered: false, reason: "failed" };
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      proc.kill("SIGKILL");
    } catch {
      // The process may have exited already.
    }
  }, timeoutMs);
  timer.unref?.();
  try {
    const exitCode = await proc.exited;
    if (timedOut) return { delivered: false, reason: "timeout" };
    return exitCode === 0 ? { delivered: true } : { delivered: false, reason: "failed" };
  } catch {
    return { delivered: false, reason: timedOut ? "timeout" : "failed" };
  } finally {
    clearTimeout(timer);
  }
}
