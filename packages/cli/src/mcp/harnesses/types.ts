import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { EkaError } from "@ekatools/shared";

export type McpHarness = "opencode" | "claude" | "codex" | "cursor";
export type McpInstallScope = "global" | "project";

export const MCP_HARNESSES: readonly McpHarness[] = ["opencode", "claude", "codex", "cursor"];

export const MCP_INSTALL_SCOPES: readonly McpInstallScope[] = ["global", "project"];

export interface CommandResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export interface CommandRunOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
}

export type CommandRunner = (
  command: string,
  args: string[],
  options?: CommandRunOptions,
) => CommandResult;

export type WhichCommand = (name: string, env: Record<string, string | undefined>) => string | null;

export interface HarnessContext {
  harness: McpHarness;
  scope: McpInstallScope;
  name: string;
  workspaceRoot: string;
  homeDir: string;
  env: Record<string, string | undefined>;
  command: string[];
  dryRun: boolean;
  whichCommand: WhichCommand;
  commandRunner: CommandRunner;
  now: () => Date;
}

export type InstallStatus = "create" | "update" | "unchanged";

export interface HarnessInstallResult {
  path: string;
  status: InstallStatus;
  backupPath?: string;
  snippet: string;
}

export interface AppliedFileInstall {
  status: InstallStatus;
  backupPath?: string;
}

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

function atomicWrite(path: string, content: string, existingMode: number | undefined): void {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true });
  const tempPath = join(
    dir,
    `.${basename(path)}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`,
  );
  try {
    writeFileSync(tempPath, content, "utf8");
    if (existingMode !== undefined) chmodSync(tempPath, existingMode & 0o7777);
    renameSync(tempPath, path);
  } catch (error) {
    try {
      unlinkSync(tempPath);
    } catch {
      // Temp file may not have been created.
    }
    throw error;
  }
}

function backupTimestamp(now: () => Date): string {
  return now().toISOString().replace(/[:.]/g, "-");
}

function backupFile(path: string, now: () => Date): string {
  const base = `${path}.bak.${backupTimestamp(now)}`;
  let candidate = base;
  let suffix = 1;
  while (existsSync(candidate)) {
    candidate = `${base}.${suffix}`;
    suffix += 1;
  }
  try {
    copyFileSync(path, candidate);
    const mode = statSync(path).mode;
    chmodSync(candidate, mode & 0o7777);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new EkaError("VALIDATION_ERROR", `Could not back up ${path}: ${message}`, {
      details: { path },
      remediation: "Check file permissions and free disk space, then retry.",
    });
  }
  return candidate;
}

export function applyFileInstall(
  path: string,
  nextContent: string,
  dryRun: boolean,
  now: () => Date,
): AppliedFileInstall {
  let previous: string | undefined;
  let existingMode: number | undefined;
  try {
    previous = readFileSync(path, "utf8");
    existingMode = statSync(path).mode;
  } catch (error) {
    if (!isErrnoException(error) || error.code !== "ENOENT") {
      const message = error instanceof Error ? error.message : String(error);
      throw new EkaError("VALIDATION_ERROR", `Cannot read ${path}: ${message}`, {
        details: { path },
        remediation: "Check file permissions, then retry.",
      });
    }
  }

  if (previous === undefined) {
    if (!dryRun) {
      try {
        atomicWrite(path, nextContent, undefined);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new EkaError("VALIDATION_ERROR", `Cannot write ${path}: ${message}`, {
          details: { path },
          remediation: "Check directory permissions, then retry.",
        });
      }
    }
    return { status: "create" };
  }

  if (previous === nextContent) return { status: "unchanged" };
  if (dryRun) return { status: "update" };

  const backupPath = backupFile(path, now);
  try {
    atomicWrite(path, nextContent, existingMode);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new EkaError("VALIDATION_ERROR", `Cannot write ${path}: ${message}`, {
      details: { path, backupPath },
      remediation: "Check directory permissions, then retry.",
    });
  }
  return { status: "update", backupPath };
}

export function readJsonObject(path: string): Record<string, unknown> {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if (isErrnoException(error) && error.code === "ENOENT") return {};
    const message = error instanceof Error ? error.message : String(error);
    throw new EkaError("VALIDATION_ERROR", `Cannot read ${path}: ${message}`, {
      details: { path },
      remediation: "Check file permissions, then retry.",
    });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new EkaError("VALIDATION_ERROR", `Cannot update ${path}: invalid JSON (${message})`, {
      details: { path },
      remediation: "Fix or remove the invalid JSON file, then retry.",
    });
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new EkaError("VALIDATION_ERROR", `Cannot update ${path}: expected a JSON object`, {
      details: { path },
      remediation: "Fix the config file so its root is a JSON object, then retry.",
    });
  }
  return parsed as Record<string, unknown>;
}

export function serializeJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export function ensureObjectProperty(
  root: Record<string, unknown>,
  key: string,
  path: string,
): Record<string, unknown> {
  const current = root[key];
  if (current === undefined) {
    const created: Record<string, unknown> = {};
    root[key] = created;
    return created;
  }
  if (current === null || typeof current !== "object" || Array.isArray(current)) {
    throw new EkaError("VALIDATION_ERROR", `Cannot update ${path}: "${key}" must be an object`, {
      details: { path, key },
      remediation: `Fix "${key}" in the config file, then retry.`,
    });
  }
  return current as Record<string, unknown>;
}
