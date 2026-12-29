import { describe, expect, it } from "vitest";
import { CHAT_TOOL_NAMES, chatSessionExportBundleSchema } from "../src";

const exportedCall = (toolName: unknown) => ({
  id: "cht_1",
  sessionId: "chs_1",
  messageId: "chm_1",
  toolName,
  input: {},
  scope: "inside_project" as const,
  riskWarning: null,
  decision: "approved" as const,
  status: "succeeded" as const,
  resultText: "ok",
  errorText: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  decidedAt: "2026-01-01T00:00:00.000Z",
  finishedAt: "2026-01-01T00:00:00.000Z",
});

const bundle = (toolName: unknown) => ({
  schemaVersion: 1,
  exportedAt: "2026-01-01T00:00:00.000Z",
  session: {
    title: "Chat",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  messages: [],
  toolCalls: [exportedCall(toolName)],
});

describe("shared chat tool names", () => {
  it("lists all eleven tools in order", () => {
    expect(CHAT_TOOL_NAMES).toEqual([
      "read_file",
      "list_dir",
      "search_files",
      "write_file",
      "edit_file",
      "run_command",
      "git_diff",
      "git_log",
      "project_summary",
      "read_artifact",
      "task_details",
    ]);
  });

  it("accepts every known tool name in export bundles and rejects unknown names", () => {
    for (const toolName of CHAT_TOOL_NAMES) {
      expect(chatSessionExportBundleSchema.safeParse(bundle(toolName)).success).toBe(true);
    }
    expect(chatSessionExportBundleSchema.safeParse(bundle("exec_shell")).success).toBe(false);
  });
});
