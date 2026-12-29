import { describe, expect, it } from "vitest";
import {
  CHAT_MESSAGE_MAX_LENGTH,
  CHAT_TITLE_MAX_LENGTH,
  type ChatEvent,
  type ChatSnapshot,
  chatToolDecisionRequestSchema,
  createChatSessionRequestSchema,
  errorHttpStatus,
  newId,
  sendChatMessageRequestSchema,
} from "../src";

describe("chat schemas", () => {
  it("accepts a session request with optional projectId and title", () => {
    expect(createChatSessionRequestSchema.parse({})).toEqual({});
    expect(
      createChatSessionRequestSchema.parse({ projectId: "prj_1", title: "Debug build" }),
    ).toEqual({
      projectId: "prj_1",
      title: "Debug build",
    });
  });

  it("rejects unknown fields, empty fields, and overlong titles", () => {
    expect(() => createChatSessionRequestSchema.parse({ extra: true })).toThrow();
    expect(() => createChatSessionRequestSchema.parse({ projectId: "" })).toThrow();
    expect(() => createChatSessionRequestSchema.parse({ title: "   " })).toThrow();
    expect(() =>
      createChatSessionRequestSchema.parse({ title: "x".repeat(CHAT_TITLE_MAX_LENGTH + 1) }),
    ).toThrow();
  });

  it("validates chat message content limits", () => {
    expect(sendChatMessageRequestSchema.parse({ content: "hello" })).toEqual({ content: "hello" });
    expect(
      sendChatMessageRequestSchema.parse({ content: "x".repeat(CHAT_MESSAGE_MAX_LENGTH) }).content,
    ).toHaveLength(CHAT_MESSAGE_MAX_LENGTH);
    expect(() => sendChatMessageRequestSchema.parse({ content: "   " })).toThrow();
    expect(() =>
      sendChatMessageRequestSchema.parse({ content: "x".repeat(CHAT_MESSAGE_MAX_LENGTH + 1) }),
    ).toThrow();
    expect(() => sendChatMessageRequestSchema.parse({ content: "hello", extra: 1 })).toThrow();
  });

  it("accepts only approve or deny for tool decisions", () => {
    expect(chatToolDecisionRequestSchema.parse({ decision: "approve" })).toEqual({
      decision: "approve",
    });
    expect(chatToolDecisionRequestSchema.parse({ decision: "deny" })).toEqual({ decision: "deny" });
    expect(() => chatToolDecisionRequestSchema.parse({ decision: "allow" })).toThrow();
    expect(() =>
      chatToolDecisionRequestSchema.parse({ decision: "approve", remember: true }),
    ).toThrow();
  });
});

describe("chat errors and ids", () => {
  it("maps chat conflicts to HTTP 409", () => {
    expect(errorHttpStatus("CONFLICT_CHAT_TURN_ACTIVE")).toBe(409);
    expect(errorHttpStatus("CONFLICT_CHAT_TOOL_CALL")).toBe(409);
  });

  it("generates prefixed chat ids", () => {
    expect(newId("chs")).toMatch(/^chs_/);
    expect(newId("chm")).toMatch(/^chm_/);
    expect(newId("cht")).toMatch(/^cht_/);
  });
});

describe("chat DTO shapes", () => {
  it("typechecks snapshot and events", () => {
    const snapshot: ChatSnapshot = {
      session: {
        id: "chs_1",
        projectId: null,
        title: "New chat",
        archivedAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      messages: [],
      toolCalls: [],
      liveScreen: {
        model: "openai/gpt-4.1",
        supported: true,
        override: "auto",
        reason: "detected",
        frameAvailable: false,
      },
      activeTurn: {
        sessionId: "chs_1",
        messageId: "chm_2",
        userMessageId: "chm_1",
        status: "thinking",
        text: "",
        thinking: "",
        pendingToolCallId: null,
        startedAt: "2026-01-01T00:00:00.000Z",
      },
    };
    const events: ChatEvent[] = [
      {
        type: "turn.started",
        sessionId: "chs_1",
        at: "t",
        messageId: "chm_2",
        userMessageId: "chm_1",
      },
      { type: "thinking.delta", sessionId: "chs_1", at: "t", messageId: "chm_2", delta: "hmm" },
      { type: "text.delta", sessionId: "chs_1", at: "t", messageId: "chm_2", delta: "hello" },
      { type: "tool.call", sessionId: "chs_1", at: "t", messageId: "chm_2", toolCall: {} as never },
      {
        type: "tool.started",
        sessionId: "chs_1",
        at: "t",
        messageId: "chm_2",
        toolCall: {} as never,
      },
      {
        type: "tool.result",
        sessionId: "chs_1",
        at: "t",
        messageId: "chm_2",
        toolCall: {} as never,
      },
      {
        type: "tool.denied",
        sessionId: "chs_1",
        at: "t",
        messageId: "chm_2",
        toolCall: {} as never,
      },
      { type: "message.completed", sessionId: "chs_1", at: "t", message: {} as never },
      { type: "turn.completed", sessionId: "chs_1", at: "t", messageId: "chm_2" },
      { type: "turn.failed", sessionId: "chs_1", at: "t", messageId: "chm_2", error: "boom" },
      { type: "turn.cancelled", sessionId: "chs_1", at: "t", messageId: "chm_2" },
    ];
    expect(snapshot.activeTurn?.status).toBe("thinking");
    expect(events).toHaveLength(11);
  });
});
