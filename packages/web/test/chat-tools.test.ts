import { describe, expect, it } from "vitest";
import { describeChatToolCall } from "../src/lib/chat-tools";

describe("describeChatToolCall", () => {
  it("labels git diff with staged and path arguments", () => {
    expect(describeChatToolCall("git_diff", {})).toEqual({
      title: "git diff",
      summary: "Working tree changes",
    });
    expect(describeChatToolCall("git_diff", { staged: true })).toEqual({
      title: "git diff --staged",
      summary: "Staged changes",
    });
    expect(describeChatToolCall("git_diff", { path: "src/app.ts" })).toEqual({
      title: "git diff",
      summary: "src/app.ts",
    });
    expect(
      describeChatToolCall("git_diff", { staged: true, path: "src/app.ts", context: 1 }),
    ).toEqual({
      title: "git diff --staged",
      summary: "src/app.ts",
    });
  });

  it("labels git log with default and explicit limits plus path", () => {
    expect(describeChatToolCall("git_log", {})).toEqual({
      title: "git log -n 10",
      summary: "Recent commits",
    });
    expect(describeChatToolCall("git_log", { limit: 3, path: "packages/core" })).toEqual({
      title: "git log -n 3",
      summary: "packages/core",
    });
  });

  it("labels project summary, artifact, and task tools", () => {
    expect(describeChatToolCall("project_summary", {})).toEqual({
      title: "Project summary",
      summary: "Project overview, artifacts, tasks, and recent runs",
    });
    expect(describeChatToolCall("read_artifact", { kind: "prd" })).toEqual({
      title: "Read artifact: prd",
      summary: "Latest saved prd artifact",
    });
    expect(describeChatToolCall("task_details", { taskId: "T-03" })).toEqual({
      title: "Task details: T-03",
      summary: "Task and run history",
    });
  });

  it("preserves existing tool labels and target summaries", () => {
    expect(describeChatToolCall("read_file", { path: "a.ts" })).toEqual({
      title: "read_file",
      summary: "a.ts",
    });
    expect(describeChatToolCall("search_files", { query: "runner", path: "src" })).toEqual({
      title: "search_files",
      summary: '"runner" in src',
    });
    expect(describeChatToolCall("run_command", { command: "ls -la", cwd: "packages" })).toEqual({
      title: "run_command",
      summary: "ls -la (cwd: packages)",
    });
  });

  it("falls back to the tool name for unknown or malformed input", () => {
    expect(describeChatToolCall("git_diff", null)).toEqual({ title: "git_diff", summary: "" });
    expect(describeChatToolCall("git_diff", "staged")).toEqual({
      title: "git_diff",
      summary: "",
    });
    expect(describeChatToolCall("read_artifact", { kind: 42 })).toEqual({
      title: "read_artifact",
      summary: "",
    });
    expect(describeChatToolCall("task_details", {})).toEqual({
      title: "task_details",
      summary: "",
    });
    expect(describeChatToolCall("unknown_tool" as never, {})).toEqual({
      title: "unknown_tool",
      summary: "",
    });
    expect(describeChatToolCall("git_log", { limit: "5" })).toEqual({
      title: "git log -n 10",
      summary: "Recent commits",
    });
  });
});
