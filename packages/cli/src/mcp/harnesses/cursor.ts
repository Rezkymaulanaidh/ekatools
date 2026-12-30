import { join } from "node:path";
import {
  applyFileInstall,
  ensureObjectProperty,
  type HarnessContext,
  type HarnessInstallResult,
  readJsonObject,
  serializeJson,
} from "./types";

export function installCursor(ctx: HarnessContext): HarnessInstallResult {
  const path =
    ctx.scope === "global"
      ? join(ctx.homeDir, ".cursor", "mcp.json")
      : join(ctx.workspaceRoot, ".cursor", "mcp.json");
  const root = readJsonObject(path);
  const servers = ensureObjectProperty(root, "mcpServers", path);
  const entry = {
    command: ctx.command[0] ?? "",
    args: ctx.command.slice(1),
  };
  servers[ctx.name] = entry;
  const applied = applyFileInstall(path, serializeJson(root), ctx.dryRun, ctx.now);
  return {
    path,
    status: applied.status,
    ...(applied.backupPath ? { backupPath: applied.backupPath } : {}),
    snippet: JSON.stringify({ mcpServers: { [ctx.name]: entry } }, null, 2),
  };
}
