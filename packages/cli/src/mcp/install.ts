import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { EkaError } from "@ekatools/shared";
import { installClaude } from "./harnesses/claude";
import { installCodex } from "./harnesses/codex";
import { installCursor } from "./harnesses/cursor";
import { installOpenCode } from "./harnesses/opencode";
import {
  type CommandResult,
  type CommandRunner,
  type CommandRunOptions,
  type HarnessContext,
  type HarnessInstallResult,
  MCP_HARNESSES,
  MCP_INSTALL_SCOPES,
  type McpHarness,
  type McpInstallScope,
  type WhichCommand,
} from "./harnesses/types";

export type {
  CommandResult,
  CommandRunner,
  CommandRunOptions,
  McpHarness,
  McpInstallScope,
  WhichCommand,
};
export { MCP_HARNESSES, MCP_INSTALL_SCOPES };

export interface McpInstallOptions {
  harness: McpHarness | "all";
  scope: McpInstallScope;
  name: string;
  workspaceRoot: string;
  project?: string;
  readOnly: boolean;
  dryRun: boolean;
  ekaPath?: string;
  homeDir: string;
  env: Record<string, string | undefined>;
  cwd?: string;
  now?: () => Date;
  whichCommand?: WhichCommand;
  commandRunner?: CommandRunner;
  execPath?: string;
  entryScript?: string | null;
}

export interface McpInstallRecord {
  harness: McpHarness;
  scope: McpInstallScope;
  path: string;
  status: HarnessInstallResult["status"];
  backupPath?: string;
  command: string[];
}

export interface McpInstallResult {
  installs: McpInstallRecord[];
  snippets: string[];
}

export interface ResolveEkaCommandOptions {
  ekaPath?: string;
  cwd?: string;
  execPath?: string;
  entryScript?: string | null;
}

const HARNESS_ADAPTERS: Record<McpHarness, (ctx: HarnessContext) => HarnessInstallResult> = {
  opencode: installOpenCode,
  claude: installClaude,
  codex: installCodex,
  cursor: installCursor,
};

function isScriptEntry(value: string): boolean {
  return /\.[cm]?[jt]sx?$/i.test(value);
}

export function resolveEkaCommand(options: ResolveEkaCommandOptions = {}): string[] {
  const execPath = options.execPath ?? process.execPath;
  if (options.ekaPath !== undefined && options.ekaPath.trim().length > 0) {
    const raw = options.ekaPath.trim();
    const candidate = isAbsolute(raw) ? raw : resolve(options.cwd ?? process.cwd(), raw);
    let valid = false;
    try {
      valid = existsSync(candidate) && statSync(candidate).isFile();
    } catch {
      valid = false;
    }
    if (!valid) {
      throw new EkaError("VALIDATION_ERROR", `eka executable not found at ${candidate}`, {
        details: { ekaPath: options.ekaPath },
        remediation: "Pass --eka with the absolute path to an existing eka executable.",
      });
    }
    return [candidate];
  }

  let entryScript: string | null | undefined;
  if (options.entryScript !== undefined) {
    entryScript = options.entryScript;
  } else {
    const argvEntry = process.argv[1];
    const bunMain = typeof Bun !== "undefined" ? (Bun as { main?: string }).main : undefined;
    const candidate = argvEntry ?? bunMain;
    if (candidate && isScriptEntry(candidate)) {
      const absolute = resolve(candidate);
      entryScript = existsSync(absolute) ? absolute : null;
    } else {
      entryScript = null;
    }
  }

  if (entryScript && isScriptEntry(entryScript)) {
    const absolute = resolve(entryScript);
    if (existsSync(absolute)) return [execPath, absolute];
  }
  return [execPath];
}

export function defaultWhichCommand(
  name: string,
  env: Record<string, string | undefined>,
): string | null {
  const pathValue = env.PATH ?? env.Path ?? "";
  if (!pathValue) return null;
  const extensions =
    process.platform === "win32"
      ? (env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean)
      : [""];
  for (const dir of pathValue.split(delimiter)) {
    if (!dir) continue;
    for (const extension of extensions) {
      const candidate = join(dir, `${name}${extension}`);
      try {
        if (!statSync(candidate).isFile()) continue;
        accessSync(candidate, process.platform === "win32" ? constants.F_OK : constants.X_OK);
        return candidate;
      } catch {
        // Not in this directory.
      }
    }
  }
  return null;
}

export function defaultCommandRunner(
  command: string,
  args: string[],
  options: CommandRunOptions = {},
): CommandResult {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: { ...process.env, ...(options.env ?? {}) },
    encoding: "utf8",
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? (result.error ? result.error.message : ""),
  };
}

function validateName(name: string): string {
  const trimmed = name.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/.test(trimmed)) {
    throw new EkaError("VALIDATION_ERROR", `Invalid server name "${name}"`, {
      details: { name },
      remediation: "Use letters, numbers, dashes, or underscores (max 48 characters).",
    });
  }
  return trimmed;
}

export function buildMcpCommand(
  ekaCommand: string[],
  options: { workspaceRoot: string; project?: string; readOnly: boolean },
): string[] {
  return [
    ...ekaCommand,
    "mcp",
    "--workspace",
    options.workspaceRoot,
    ...(options.project !== undefined ? ["--project", options.project] : []),
    ...(options.readOnly ? ["--read-only"] : []),
  ];
}

export function installMcpConfigs(options: McpInstallOptions): McpInstallResult {
  if (options.harness !== "all" && !MCP_HARNESSES.includes(options.harness as McpHarness)) {
    throw new EkaError("VALIDATION_ERROR", `Unknown harness "${String(options.harness)}"`, {
      details: { harness: options.harness },
      remediation: `Use one of: ${MCP_HARNESSES.join(", ")}, or all.`,
    });
  }
  if (!MCP_INSTALL_SCOPES.includes(options.scope)) {
    throw new EkaError("VALIDATION_ERROR", `Unknown scope "${String(options.scope)}"`, {
      details: { scope: options.scope },
      remediation: "Use --scope global or --scope project.",
    });
  }
  if (options.scope === "project") {
    // Project scope intentionally writes only inside the selected workspace.
  }
  const name = validateName(options.name);
  const cwd = options.cwd ?? process.cwd();
  const workspaceRoot = resolve(cwd, options.workspaceRoot);
  const homeDir = resolve(options.homeDir);
  const command = buildMcpCommand(
    resolveEkaCommand({
      ...(options.ekaPath !== undefined ? { ekaPath: options.ekaPath } : {}),
      cwd,
      ...(options.execPath !== undefined ? { execPath: options.execPath } : {}),
      ...(options.entryScript !== undefined ? { entryScript: options.entryScript } : {}),
    }),
    {
      workspaceRoot,
      ...(options.project !== undefined ? { project: options.project } : {}),
      readOnly: options.readOnly,
    },
  );
  const whichCommand = options.whichCommand ?? defaultWhichCommand;
  const commandRunner = options.commandRunner ?? defaultCommandRunner;
  const now = options.now ?? (() => new Date());
  const harnesses: McpHarness[] =
    options.harness === "all" ? [...MCP_HARNESSES] : [options.harness];
  const installs: McpInstallRecord[] = [];
  const snippets: string[] = [];

  for (const harness of harnesses) {
    const ctx: HarnessContext = {
      harness,
      scope: options.scope,
      name,
      workspaceRoot,
      homeDir,
      env: options.env,
      command,
      dryRun: options.dryRun,
      whichCommand,
      commandRunner,
      now,
    };
    const result = HARNESS_ADAPTERS[harness](ctx);
    installs.push({
      harness,
      scope: options.scope,
      path: result.path,
      status: result.status,
      ...(result.backupPath ? { backupPath: result.backupPath } : {}),
      command,
    });
    snippets.push(result.snippet);
  }

  return { installs, snippets };
}
