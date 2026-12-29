import type { ChatToolName } from "@ekatools/shared";

export interface ChatToolDescription {
  title: string;
  summary: string;
}

const EXISTING_TOOL_NAMES: ReadonlySet<ChatToolName> = new Set([
  "read_file",
  "list_dir",
  "search_files",
  "write_file",
  "edit_file",
  "run_command",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringValue(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  return typeof value === "string" ? value : "";
}

function nonEmptyString(input: Record<string, unknown>, key: string): string | null {
  const value = stringValue(input, key);
  return value.length > 0 ? value : null;
}

function describeExistingTool(
  toolName: ChatToolName,
  input: Record<string, unknown>,
): ChatToolDescription {
  switch (toolName) {
    case "read_file":
    case "list_dir":
    case "write_file":
    case "edit_file":
      return { title: toolName, summary: nonEmptyString(input, "path") ?? "." };
    case "search_files": {
      const query = stringValue(input, "query");
      const path = nonEmptyString(input, "path") ?? ".";
      const glob = nonEmptyString(input, "glob");
      return {
        title: toolName,
        summary: glob ? `"${query}" in ${path} (${glob})` : `"${query}" in ${path}`,
      };
    }
    case "run_command": {
      const command = stringValue(input, "command");
      const cwd = nonEmptyString(input, "cwd");
      return {
        title: toolName,
        summary: cwd ? `${command} (cwd: ${cwd})` : command,
      };
    }
    default:
      return { title: toolName, summary: "" };
  }
}

export function describeChatToolCall(toolName: ChatToolName, input: unknown): ChatToolDescription {
  if (!isRecord(input)) return { title: toolName, summary: "" };
  if (EXISTING_TOOL_NAMES.has(toolName)) return describeExistingTool(toolName, input);

  switch (toolName) {
    case "git_diff": {
      const staged = input.staged === true;
      const path = nonEmptyString(input, "path");
      return {
        title: staged ? "git diff --staged" : "git diff",
        summary: path ?? (staged ? "Staged changes" : "Working tree changes"),
      };
    }
    case "git_log": {
      const rawLimit = input.limit;
      const limit =
        typeof rawLimit === "number" &&
        Number.isInteger(rawLimit) &&
        rawLimit >= 1 &&
        rawLimit <= 20
          ? rawLimit
          : 10;
      const path = nonEmptyString(input, "path");
      return {
        title: `git log -n ${limit}`,
        summary: path ?? "Recent commits",
      };
    }
    case "project_summary":
      return {
        title: "Project summary",
        summary: "Project overview, artifacts, tasks, and recent runs",
      };
    case "read_artifact": {
      const kind = nonEmptyString(input, "kind");
      if (kind === null) return { title: toolName, summary: "" };
      return {
        title: `Read artifact: ${kind}`,
        summary: `Latest saved ${kind} artifact`,
      };
    }
    case "task_details": {
      const taskId = nonEmptyString(input, "taskId");
      if (taskId === null) return { title: toolName, summary: "" };
      return {
        title: `Task details: ${taskId}`,
        summary: "Task and run history",
      };
    }
    default:
      return { title: toolName, summary: "" };
  }
}
