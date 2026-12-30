import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { EkaError } from "@ekatools/shared";
import {
  applyFileInstall,
  ensureObjectProperty,
  type HarnessContext,
  type HarnessInstallResult,
  readJsonObject,
  serializeJson,
} from "./types";

function opencodeConfigDir(homeDir: string, env: Record<string, string | undefined>): string {
  const xdg = env.XDG_CONFIG_HOME?.trim();
  if (xdg && isAbsolute(xdg)) return join(xdg, "opencode");
  return join(homeDir, ".config", "opencode");
}

function opencodePaths(ctx: HarnessContext): { jsonPath: string; jsoncPath: string } {
  const base = ctx.scope === "global" ? opencodeConfigDir(ctx.homeDir, ctx.env) : ctx.workspaceRoot;
  return {
    jsonPath: join(base, "opencode.json"),
    jsoncPath: join(base, "opencode.jsonc"),
  };
}

export function installOpenCode(ctx: HarnessContext): HarnessInstallResult {
  const { jsonPath, jsoncPath } = opencodePaths(ctx);
  const jsonExists = existsSync(jsonPath);
  const jsoncExists = existsSync(jsoncPath);
  const cli = ctx.whichCommand("opencode", ctx.env);

  if (cli) {
    const targetPath = jsonExists ? jsonPath : jsoncExists ? jsoncPath : jsonPath;
    const args = [
      "mcp",
      "add",
      ctx.name,
      ...(ctx.scope === "global" ? ["--global"] : []),
      "--",
      ...ctx.command,
    ];
    const commandLine = [cli, ...args].join(" ");
    const status = jsonExists || jsoncExists ? "update" : "create";
    if (!ctx.dryRun) {
      let result: ReturnType<HarnessContext["commandRunner"]>;
      try {
        result = ctx.commandRunner(cli, args, {
          cwd: ctx.workspaceRoot,
          env: ctx.env,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new EkaError("VALIDATION_ERROR", `OpenCode MCP install failed: ${message}`, {
          details: { harness: "opencode", command: cli, args },
          remediation: "Run `opencode --version` to verify the CLI, or install manually.",
        });
      }
      if (result.status !== 0) {
        throw new EkaError(
          "VALIDATION_ERROR",
          `OpenCode MCP install failed (exit ${result.status ?? "unknown"})${result.stderr.trim() ? `: ${result.stderr.trim()}` : ""}`,
          {
            details: { harness: "opencode", command: cli, args },
            remediation:
              "Check the OpenCode CLI output, or add the server manually under mcp.servers in your OpenCode config.",
          },
        );
      }
    }
    return { path: targetPath, status, snippet: commandLine };
  }

  if (jsoncExists && !jsonExists) {
    throw new EkaError(
      "VALIDATION_ERROR",
      `OpenCode config ${jsoncPath} uses JSONC; the OpenCode CLI is not available to update it safely`,
      {
        details: { path: jsoncPath },
        remediation:
          "Install the OpenCode CLI (so `opencode mcp add` can preserve comments), or add mcp.servers manually to opencode.jsonc.",
      },
    );
  }

  const root = readJsonObject(jsonPath);
  const mcp = ensureObjectProperty(root, "mcp", jsonPath);
  const servers = ensureObjectProperty(mcp, "servers", jsonPath);
  const entry = { type: "local", command: ctx.command };
  servers[ctx.name] = entry;
  const nextContent = serializeJson(root);
  const applied = applyFileInstall(jsonPath, nextContent, ctx.dryRun, ctx.now);
  return {
    path: jsonPath,
    status: applied.status,
    ...(applied.backupPath ? { backupPath: applied.backupPath } : {}),
    snippet: JSON.stringify({ mcp: { servers: { [ctx.name]: entry } } }, null, 2),
  };
}
