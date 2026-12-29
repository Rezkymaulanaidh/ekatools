import type {
  ChatActiveTurnDto,
  ChatMessageDto,
  ChatSessionDto,
  ChatSnapshot,
  ChatToolCallDto,
} from "@ekatools/shared";
import { describe, expect, it } from "vitest";
import {
  applyChatEvent,
  CHAT_MINIMIZED_STORAGE_KEY,
  CHAT_POSITION_STORAGE_KEY,
  type ChatStorage,
  chatExportFilename,
  chatScopeKey,
  clampChatPanelPosition,
  computeLargeChatPanelRect,
  formatChatToolTarget,
  loadChatMinimized,
  loadChatPanelPosition,
  parseChatPanelPosition,
  saveChatMinimized,
  saveChatPanelPosition,
} from "../src/lib/chat";

const NOW = "2026-01-01T00:00:00.000Z";

function makeStorage(
  initial: Record<string, string> = {},
): ChatStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

function session(overrides: Partial<ChatSessionDto> = {}): ChatSessionDto {
  return {
    id: "chs_test",
    projectId: "prj_test",
    title: "Chat",
    archivedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function message(overrides: Partial<ChatMessageDto> = {}): ChatMessageDto {
  return {
    id: "msg_1",
    sessionId: "chs_test",
    role: "assistant",
    content: "",
    thinking: null,
    status: "streaming",
    usage: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function activeTurn(overrides: Partial<ChatActiveTurnDto> = {}): ChatActiveTurnDto {
  return {
    sessionId: "chs_test",
    messageId: "msg_1",
    userMessageId: "msg_user",
    status: "thinking",
    text: "",
    thinking: "",
    pendingToolCallId: null,
    startedAt: NOW,
    ...overrides,
  };
}

function toolCall(overrides: Partial<ChatToolCallDto> = {}): ChatToolCallDto {
  return {
    id: "cht_1",
    sessionId: "chs_test",
    messageId: "msg_1",
    toolName: "read_file",
    input: { path: "src/index.ts" },
    scope: "inside_project",
    riskWarning: null,
    decision: "pending",
    status: "pending",
    resultText: null,
    errorText: null,
    createdAt: NOW,
    decidedAt: null,
    finishedAt: null,
    ...overrides,
  };
}

function snapshot(overrides: Partial<ChatSnapshot> = {}): ChatSnapshot {
  return {
    session: session(),
    messages: [
      message({ id: "msg_user", role: "user", content: "Hi", status: "complete" }),
      message(),
    ],
    toolCalls: [],
    activeTurn: activeTurn(),
    liveScreen: {
      model: "openai/gpt-4.1",
      supported: true,
      override: "auto",
      reason: "detected",
      frameAvailable: false,
    },
    ...overrides,
  };
}

describe("chatExportFilename", () => {
  it("builds a safe filename from the session title or id", () => {
    expect(chatExportFilename({ id: "chs_1", title: "Fix API / UI!" })).toBe(
      "ekatools-chat-fix-api-ui.json",
    );
    expect(chatExportFilename({ id: "chs_1", title: "!!!" })).toBe("ekatools-chat-chs_1.json");
  });
});

describe("chat panel position helpers", () => {
  const panel = { width: 320, height: 480 };
  const viewport = { width: 1000, height: 800 };

  it("clamps positions inside the viewport margin", () => {
    expect(clampChatPanelPosition({ x: -100, y: -20 }, panel, viewport)).toEqual({ x: 8, y: 8 });
    expect(clampChatPanelPosition({ x: 900, y: 700 }, panel, viewport)).toEqual({
      x: 672,
      y: 312,
    });
    expect(clampChatPanelPosition({ x: 120, y: 140 }, panel, viewport)).toEqual({
      x: 120,
      y: 140,
    });
  });

  it("clamps positions again when the viewport shrinks", () => {
    expect(clampChatPanelPosition({ x: 672, y: 312 }, panel, { width: 360, height: 600 })).toEqual({
      x: 32,
      y: 112,
    });
    expect(
      clampChatPanelPosition({ x: 50, y: 50 }, panel, { width: 200, height: 200 }, 12),
    ).toEqual({ x: 12, y: 12 });
  });

  it("parses only finite numeric positions", () => {
    expect(parseChatPanelPosition('{"x":10,"y":20}')).toEqual({ x: 10, y: 20 });
    expect(parseChatPanelPosition(null)).toBeNull();
    expect(parseChatPanelPosition("")).toBeNull();
    expect(parseChatPanelPosition("not json")).toBeNull();
    expect(parseChatPanelPosition("[1,2]")).toBeNull();
    expect(parseChatPanelPosition('{"x":"10","y":20}')).toBeNull();
    expect(parseChatPanelPosition('{"x":1e999,"y":0}')).toBeNull();
  });

  it("round-trips position and minimized preferences through storage", () => {
    const storage = makeStorage();
    expect(loadChatPanelPosition(storage)).toBeNull();
    saveChatPanelPosition(storage, { x: 40, y: 60 });
    expect(loadChatPanelPosition(storage)).toEqual({ x: 40, y: 60 });
    expect(storage.data.get(CHAT_POSITION_STORAGE_KEY)).toBe('{"x":40,"y":60}');

    expect(loadChatMinimized(storage)).toBe(false);
    saveChatMinimized(storage, true);
    expect(loadChatMinimized(storage)).toBe(true);
    expect(storage.data.get(CHAT_MINIMIZED_STORAGE_KEY)).toBe("true");
    saveChatMinimized(storage, false);
    expect(loadChatMinimized(storage)).toBe(false);
  });

  it("tolerates storage failures", () => {
    const broken: ChatStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(loadChatPanelPosition(broken)).toBeNull();
    expect(loadChatMinimized(broken)).toBe(false);
    expect(() => saveChatPanelPosition(broken, { x: 0, y: 0 })).not.toThrow();
    expect(() => saveChatMinimized(broken, true)).not.toThrow();
  });

  it("computes a centered large panel rect within the viewport", () => {
    expect(computeLargeChatPanelRect({ width: 1440, height: 900 })).toEqual({
      left: 280,
      top: 40,
      width: 880,
      height: 820,
    });
    expect(computeLargeChatPanelRect({ width: 390, height: 844 })).toEqual({
      left: 8,
      top: 12,
      width: 374,
      height: 820,
    });
    expect(computeLargeChatPanelRect({ width: 640, height: 360 })).toEqual({
      left: 24,
      top: 24,
      width: 592,
      height: 312,
    });
  });

  it("separates workspace and project scopes", () => {
    expect(chatScopeKey(null)).toBe("workspace");
    expect(chatScopeKey("prj_a")).toBe("project:prj_a");
    expect(chatScopeKey("prj_b")).toBe("project:prj_b");
    expect(chatScopeKey(null)).not.toBe(chatScopeKey("prj_a"));
  });
});

describe("formatChatToolTarget", () => {
  it("summarizes file, search, and command targets", () => {
    expect(formatChatToolTarget(toolCall({ toolName: "read_file", input: { path: "a.ts" } }))).toBe(
      "a.ts",
    );
    expect(
      formatChatToolTarget(
        toolCall({
          toolName: "search_files",
          input: { query: "runner", path: "src", glob: "*.ts" },
        }),
      ),
    ).toBe('"runner" in src (*.ts)');
    expect(
      formatChatToolTarget(
        toolCall({ toolName: "run_command", input: { command: "ls -la", cwd: "packages" } }),
      ),
    ).toBe("ls -la (cwd: packages)");
    expect(
      formatChatToolTarget(toolCall({ toolName: "run_command", input: { command: "pwd" } })),
    ).toBe("pwd");
  });
});

describe("applyChatEvent", () => {
  it("applies turn start, deltas, tool lifecycle, completion, and terminal events", () => {
    let state = snapshot({ activeTurn: null, messages: [] });
    state = applyChatEvent(state, {
      type: "turn.started",
      sessionId: "chs_test",
      at: NOW,
      messageId: "msg_1",
      userMessageId: "msg_user",
    });
    expect(state.activeTurn).toMatchObject({
      messageId: "msg_1",
      userMessageId: "msg_user",
      status: "thinking",
      text: "",
      thinking: "",
    });

    state = {
      ...state,
      messages: [
        message({ id: "msg_user", role: "user", content: "Hi", status: "complete" }),
        message(),
      ],
    };
    state = applyChatEvent(state, {
      type: "thinking.delta",
      sessionId: "chs_test",
      at: NOW,
      messageId: "msg_1",
      delta: "plan",
    });
    state = applyChatEvent(state, {
      type: "text.delta",
      sessionId: "chs_test",
      at: NOW,
      messageId: "msg_1",
      delta: "Hello",
    });
    expect(state.activeTurn).toMatchObject({
      thinking: "plan",
      text: "Hello",
      status: "streaming",
    });
    expect(state.messages[1]).toMatchObject({ thinking: "plan", content: "Hello" });

    const call = toolCall();
    state = applyChatEvent(state, {
      type: "tool.call",
      sessionId: "chs_test",
      at: NOW,
      messageId: "msg_1",
      toolCall: call,
    });
    expect(state.toolCalls).toEqual([call]);
    expect(state.activeTurn).toMatchObject({
      status: "waiting_approval",
      pendingToolCallId: "cht_1",
    });

    state = applyChatEvent(state, {
      type: "tool.started",
      sessionId: "chs_test",
      at: NOW,
      messageId: "msg_1",
      toolCall: { ...call, decision: "approved", status: "running" },
    });
    expect(state.toolCalls[0]).toMatchObject({ decision: "approved", status: "running" });
    expect(state.activeTurn).toMatchObject({
      status: "running_tool",
      pendingToolCallId: "cht_1",
    });

    state = applyChatEvent(state, {
      type: "tool.result",
      sessionId: "chs_test",
      at: NOW,
      messageId: "msg_1",
      toolCall: { ...call, decision: "approved", status: "succeeded", resultText: "ok" },
    });
    expect(state.toolCalls).toHaveLength(1);
    expect(state.toolCalls[0]).toMatchObject({ status: "succeeded", resultText: "ok" });
    expect(state.activeTurn?.pendingToolCallId).toBeNull();

    state = applyChatEvent(state, {
      type: "message.completed",
      sessionId: "chs_test",
      at: NOW,
      message: message({ content: "Hello done", status: "complete" }),
    });
    expect(state.messages[1]).toMatchObject({ content: "Hello done", status: "complete" });

    state = applyChatEvent(state, {
      type: "turn.completed",
      sessionId: "chs_test",
      at: NOW,
      messageId: "msg_1",
    });
    expect(state.activeTurn).toBeNull();
  });

  it("upserts tool cards by id and processes denied tool events", () => {
    const pending = toolCall();
    const state = snapshot({ toolCalls: [pending] });
    const denied = toolCall({
      decision: "denied",
      status: "denied",
      errorText: "Denied by user.",
      decidedAt: NOW,
      finishedAt: NOW,
    });
    const next = applyChatEvent(state, {
      type: "tool.denied",
      sessionId: "chs_test",
      at: NOW,
      messageId: "msg_1",
      toolCall: denied,
    });
    expect(next.toolCalls).toEqual([denied]);
    expect(next.activeTurn?.pendingToolCallId).toBeNull();
  });

  it("keeps completed, cancelled, and error messages visible and ignores late deltas", () => {
    for (const status of ["complete", "cancelled", "error"] as const) {
      const state = snapshot({
        messages: [message({ content: "final", status })],
        activeTurn: null,
      });
      const next = applyChatEvent(state, {
        type: "text.delta",
        sessionId: "chs_test",
        at: NOW,
        messageId: "msg_1",
        delta: " late",
      });
      expect(next.messages[0]).toMatchObject({ content: "final", status });
      expect(next.activeTurn).toBeNull();
    }
  });

  it("ignores events for a different session", () => {
    const state = snapshot();
    const next = applyChatEvent(state, {
      type: "text.delta",
      sessionId: "chs_other",
      at: NOW,
      messageId: "msg_1",
      delta: "wrong",
    });
    expect(next).toBe(state);
  });

  it("clears only the active turn matching a terminal event", () => {
    const state = snapshot({ activeTurn: activeTurn({ messageId: "msg_other" }) });
    const next = applyChatEvent(state, {
      type: "turn.failed",
      sessionId: "chs_test",
      at: NOW,
      messageId: "msg_1",
      error: "boom",
    });
    expect(next.activeTurn).toBe(state.activeTurn);
  });
});
