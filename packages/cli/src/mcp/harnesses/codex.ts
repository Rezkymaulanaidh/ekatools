import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { EkaError } from "@ekatools/shared";
import { applyFileInstall, type HarnessContext, type HarnessInstallResult } from "./types";

function tomlString(value: string): string {
  return JSON.stringify(value);
}

function codexBlock(name: string, command: string[]): string {
  const header = `[mcp_servers.${name}]`;
  const executable = command[0] ?? "";
  const args = command.slice(1);
  return [
    header,
    `command = ${tomlString(executable)}`,
    `args = [${args.map(tomlString).join(", ")}]`,
    "",
  ].join("\n");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function renderCodexToml(content: string, name: string, blockText: string): string {
  const escaped = escapeRegExp(name);
  const headerPattern = new RegExp(
    `^[ \\t]*\\[mcp_servers\\.(?:${escaped}|"${escaped}"|'${escaped}')\\][^\\r\\n]*(?:\\r?\\n|$)`,
    "m",
  );
  const match = headerPattern.exec(content);
  if (!match || match.index === undefined) {
    if (content.length === 0) return blockText;
    const base = content.endsWith("\n") ? content : `${content}\n`;
    const separator = base.endsWith("\n\n") ? "" : "\n";
    return `${base}${separator}${blockText}`;
  }
  const start = match.index;
  const afterHeader = start + match[0].length;
  const rest = content.slice(afterHeader);
  const nextHeaderOffset = rest.search(/^[ \t]*\[/m);
  const end = nextHeaderOffset === -1 ? content.length : afterHeader + nextHeaderOffset;
  const oldBlock = content.slice(start, end);
  const trailingNewlines = oldBlock.length - oldBlock.replace(/\n+$/, "").length;
  const blockWithoutTrailing = blockText.replace(/\n+$/, "");
  const replacement = `${blockWithoutTrailing}${"\n".repeat(Math.max(1, trailingNewlines))}`;
  return `${content.slice(0, start)}${replacement}${content.slice(end)}`;
}

export function installCodex(ctx: HarnessContext): HarnessInstallResult {
  const path =
    ctx.scope === "global"
      ? join(ctx.homeDir, ".codex", "config.toml")
      : join(ctx.workspaceRoot, ".codex", "config.toml");
  let existing = "";
  if (existsSync(path)) {
    try {
      existing = readFileSync(path, "utf8");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new EkaError("VALIDATION_ERROR", `Cannot read ${path}: ${message}`, {
        details: { path },
        remediation: "Check file permissions, then retry.",
      });
    }
  }
  const blockText = codexBlock(ctx.name, ctx.command);
  const nextContent = renderCodexToml(existing, ctx.name, blockText);
  const applied = applyFileInstall(path, nextContent, ctx.dryRun, ctx.now);
  return {
    path,
    status: applied.status,
    ...(applied.backupPath ? { backupPath: applied.backupPath } : {}),
    snippet: blockText,
  };
}
