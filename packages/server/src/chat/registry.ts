import {
  CHAT_OUTPUT_MAX_BYTES,
  type ChatToolRuntimeContext,
  type ChatTurnAuditEvent,
  capToolOutput,
  createChatMessage,
  getChatToolCall,
  type LlmChatClient,
  listChatMessages,
  listChatToolCalls,
  type RunChatTurnInput,
  type RunChatTurnResult,
  recoverInterruptedChatState,
  redactOutput,
  runChatTurn,
  updateChatMessage,
} from "@ekatools/core";
import {
  type ChatActiveTurnDto,
  type ChatCancelResponse,
  type ChatDecisionResponse,
  type ChatEvent,
  type ChatMessageDto,
  type ChatSessionDto,
  type ChatSnapshot,
  EkaError,
} from "@ekatools/shared";
import type { RouteContext } from "../routes/context";
import { LiveFrameStore } from "./live-frames";
import { resolveChatLiveScreenCapability } from "./runtime";

export type ChatRunner = (input: RunChatTurnInput) => Promise<RunChatTurnResult>;

interface PendingDecision {
  resolve(decision: "approve" | "deny"): void;
  reject(error: Error): void;
}

interface ActiveTurn {
  sessionId: string;
  messageId: string;
  userMessageId: string;
  controller: AbortController;
  startedAt: string;
  status: ChatActiveTurnDto["status"];
  text: string;
  thinking: string;
  pendingToolCallId: string | null;
  terminal: boolean;
  cancelRequested: boolean;
  pendingDecisions: Map<string, PendingDecision>;
  completion: Promise<void>;
}

type Subscriber = (event: ChatEvent) => void;

export interface StartChatTurnInput {
  session: ChatSessionDto;
  content: string;
  runtime: {
    llm: LlmChatClient;
    toolContext: ChatToolRuntimeContext;
    audit: (event: ChatTurnAuditEvent) => Promise<void> | void;
  };
}

function conflictError(message: string, remediation: string): EkaError {
  return new EkaError("CONFLICT_CHAT_TOOL_CALL", message, { remediation });
}

export class ChatRegistry {
  private readonly ctx: RouteContext;
  private readonly active = new Map<string, ActiveTurn>();
  private readonly starting = new Set<string>();
  private readonly subscribers = new Map<string, Set<Subscriber>>();
  private readonly liveFrames: LiveFrameStore;
  private closed = false;
  readonly ready: Promise<void>;

  constructor(ctx: RouteContext) {
    this.ctx = ctx;
    this.liveFrames = new LiveFrameStore({ now: () => this.ctx.now() });
    this.ready = recoverInterruptedChatState(ctx.db, this.nowIso()).then(
      () => undefined,
      (error: unknown) => {
        throw new EkaError("INTERNAL_ERROR", "Failed to recover interrupted chat state", {
          cause: error,
        });
      },
    );
    // Avoid unhandled rejection before the first route awaits `ready`.
    void this.ready.catch(() => undefined);
  }

  private nowIso(): string {
    return new Date(this.ctx.now()).toISOString();
  }

  isActive(sessionId: string): boolean {
    return this.active.has(sessionId) || this.starting.has(sessionId);
  }

  async snapshot(session: ChatSessionDto): Promise<ChatSnapshot> {
    const [messages, toolCalls, liveScreen] = await Promise.all([
      listChatMessages(this.ctx.db, session.id),
      listChatToolCalls(this.ctx.db, session.id),
      resolveChatLiveScreenCapability(this.ctx, session, this.hasLiveFrame(session.id)),
    ]);
    return {
      session,
      messages,
      toolCalls,
      activeTurn: this.activeTurn(session.id),
      liveScreen,
    };
  }

  putLiveFrame(sessionId: string, bytes: Uint8Array) {
    return this.liveFrames.put(sessionId, bytes);
  }

  clearLiveFrame(sessionId: string): void {
    this.liveFrames.clear(sessionId);
  }

  getLiveFrame(sessionId: string): { data: Uint8Array; mediaType: "image/jpeg" } | null {
    const bytes = this.liveFrames.get(sessionId);
    return bytes ? { data: bytes, mediaType: "image/jpeg" } : null;
  }

  hasLiveFrame(sessionId: string): boolean {
    return this.liveFrames.has(sessionId);
  }

  activeTurn(sessionId: string): ChatActiveTurnDto | null {
    const active = this.active.get(sessionId);
    if (!active || active.terminal) return null;
    return {
      sessionId: active.sessionId,
      messageId: active.messageId,
      userMessageId: active.userMessageId,
      status: active.status,
      text: active.text,
      thinking: active.thinking,
      pendingToolCallId: active.pendingToolCallId,
      startedAt: active.startedAt,
    };
  }

  subscribe(sessionId: string, listener: Subscriber): () => void {
    let set = this.subscribers.get(sessionId);
    if (!set) {
      set = new Set<Subscriber>();
      this.subscribers.set(sessionId, set);
    }
    set.add(listener);
    return () => {
      const current = this.subscribers.get(sessionId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) this.subscribers.delete(sessionId);
    };
  }

  private emitEvent(sessionId: string, event: ChatEvent): void {
    if (event.sessionId !== sessionId) return;
    const active = this.active.get(sessionId);
    if (active && event.type !== "turn.started" && "messageId" in event) {
      if (event.messageId !== active.messageId) return;
    }
    if (active) this.applyEventToActive(active, event);
    const listeners = this.subscribers.get(sessionId);
    if (!listeners) return;
    for (const listener of [...listeners]) {
      try {
        listener(event);
      } catch {
        // A broken SSE subscriber must not abort the turn.
      }
    }
  }

  private applyEventToActive(active: ActiveTurn, event: ChatEvent): void {
    switch (event.type) {
      case "thinking.delta":
        active.thinking += event.delta;
        if (active.status !== "waiting_approval" && active.status !== "running_tool") {
          active.status = "thinking";
        }
        break;
      case "text.delta":
        active.text += event.delta;
        active.status = "streaming";
        break;
      case "tool.call":
        active.status = "waiting_approval";
        active.pendingToolCallId = event.toolCall.id;
        break;
      case "tool.started":
        active.status = "running_tool";
        active.pendingToolCallId = event.toolCall.id;
        break;
      case "tool.result":
      case "tool.denied":
        if (active.pendingToolCallId === event.toolCall.id) {
          active.pendingToolCallId = null;
        }
        active.status = "thinking";
        break;
      case "turn.completed":
      case "turn.failed":
      case "turn.cancelled":
        active.terminal = true;
        active.pendingToolCallId = null;
        break;
      case "turn.started":
      case "message.completed":
        break;
    }
  }

  async startTurn(
    input: StartChatTurnInput,
  ): Promise<{ userMessage: ChatMessageDto; assistantMessage: ChatMessageDto }> {
    const { session } = input;
    if (this.closed) {
      throw new EkaError("INTERNAL_ERROR", "Chat registry is closed");
    }
    if (this.active.has(session.id) || this.starting.has(session.id)) {
      throw new EkaError(
        "CONFLICT_CHAT_TURN_ACTIVE",
        `Chat session ${session.id} already has an active turn`,
        {
          details: { sessionId: session.id },
          remediation: "Wait for the active turn to finish or cancel it first.",
        },
      );
    }
    this.starting.add(session.id);
    try {
      const startedAt = this.nowIso();
      const userMessage = await createChatMessage(this.ctx.db, {
        sessionId: session.id,
        role: "user",
        content: input.content,
        status: "complete",
        now: startedAt,
      });
      const assistantMessage = await createChatMessage(this.ctx.db, {
        sessionId: session.id,
        role: "assistant",
        content: "",
        status: "streaming",
        now: startedAt,
      });

      const controller = new AbortController();
      const active: ActiveTurn = {
        sessionId: session.id,
        messageId: assistantMessage.id,
        userMessageId: userMessage.id,
        controller,
        startedAt,
        status: "thinking",
        text: "",
        thinking: "",
        pendingToolCallId: null,
        terminal: false,
        cancelRequested: false,
        pendingDecisions: new Map<string, PendingDecision>(),
        completion: Promise.resolve(),
      };
      this.active.set(session.id, active);

      this.emitEvent(session.id, {
        type: "turn.started",
        sessionId: session.id,
        at: startedAt,
        messageId: assistantMessage.id,
        userMessageId: userMessage.id,
      });

      const run = this.ctx.chatRunner ?? runChatTurn;
      const completion = (async () => {
        try {
          await run({
            db: this.ctx.db,
            session,
            userMessage,
            assistantMessage,
            llm: input.runtime.llm,
            toolContext: input.runtime.toolContext,
            signal: controller.signal,
            now: () => this.nowIso(),
            emit: (event) => this.emitEvent(session.id, event),
            requestToolDecision: ({ toolCall, signal }) =>
              this.requestToolDecision(session.id, toolCall.id, signal),
            audit: input.runtime.audit,
            getLiveFrame: () => this.getLiveFrame(session.id),
          });
        } catch (error) {
          await this.handleUnexpectedFailure(
            session.id,
            assistantMessage,
            active,
            error,
            input.runtime.toolContext.knownSecrets ?? [],
          );
        } finally {
          for (const pending of active.pendingDecisions.values()) {
            const abortError = new Error("Chat turn cancelled");
            abortError.name = "AbortError";
            pending.reject(abortError);
          }
          active.pendingDecisions.clear();
          if (this.active.get(session.id) === active) this.active.delete(session.id);
        }
      })();
      active.completion = completion;
      return { userMessage, assistantMessage };
    } finally {
      this.starting.delete(session.id);
    }
  }

  private async handleUnexpectedFailure(
    sessionId: string,
    assistantMessage: ChatMessageDto,
    active: ActiveTurn,
    error: unknown,
    knownSecrets: string[],
  ): Promise<void> {
    const raw = error instanceof Error ? error.message : String(error);
    const redacted = redactOutput(raw, knownSecrets);
    const safeError = capToolOutput(redacted || "Chat turn failed", CHAT_OUTPUT_MAX_BYTES);
    if (this.closed) return;
    try {
      const updated = (await updateChatMessage(
        this.ctx.db,
        assistantMessage.id,
        {
          status: "error",
          content:
            active.text.length > 0
              ? `${active.text}\n\nError: ${safeError}`
              : `Error: ${safeError}`,
        },
        this.nowIso(),
      )) ?? {
        ...assistantMessage,
        status: "error" as const,
        content:
          active.text.length > 0 ? `${active.text}\n\nError: ${safeError}` : `Error: ${safeError}`,
      };
      this.emitEvent(sessionId, {
        type: "message.completed",
        sessionId,
        at: this.nowIso(),
        message: updated,
      });
      this.emitEvent(sessionId, {
        type: "turn.failed",
        sessionId,
        at: this.nowIso(),
        messageId: assistantMessage.id,
        error: safeError,
      });
    } catch {
      // Best-effort failure reporting; the registry may be closing.
    }
  }

  private requestToolDecision(
    sessionId: string,
    toolCallId: string,
    signal: AbortSignal,
  ): Promise<"approve" | "deny"> {
    const active = this.active.get(sessionId);
    if (!active || active.terminal) {
      return Promise.reject(
        new EkaError("CONFLICT_CHAT_TURN_ACTIVE", "Chat turn is no longer active", {
          remediation: "Start a new message and approve the tool call again.",
        }),
      );
    }
    return new Promise<"approve" | "deny">((resolve, reject) => {
      const onAbort = () => {
        active.pendingDecisions.delete(toolCallId);
        const error = new Error("Chat turn cancelled");
        error.name = "AbortError";
        reject(error);
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
      active.pendingDecisions.set(toolCallId, {
        resolve: (decision) => {
          signal.removeEventListener("abort", onAbort);
          active.pendingDecisions.delete(toolCallId);
          resolve(decision);
        },
        reject: (error) => {
          signal.removeEventListener("abort", onAbort);
          active.pendingDecisions.delete(toolCallId);
          reject(error);
        },
      });
    });
  }

  async decide(
    sessionId: string,
    toolCallId: string,
    decision: "approve" | "deny",
  ): Promise<ChatDecisionResponse> {
    const row = await getChatToolCall(this.ctx.db, toolCallId);
    if (!row || row.sessionId !== sessionId) {
      throw new EkaError("NOT_FOUND", `Tool call ${toolCallId} not found`, {
        remediation: "Refresh the chat snapshot to see current tool calls.",
      });
    }
    const active = this.active.get(sessionId);
    if (!active || active.terminal) {
      throw conflictError(
        `Tool call ${toolCallId} is no longer awaiting approval`,
        "Refresh the chat or start a new message.",
      );
    }
    const pending = active.pendingDecisions.get(toolCallId);
    if (!pending || row.decision !== "pending" || row.status !== "pending") {
      throw conflictError(
        `Tool call ${toolCallId} has already been decided or is stale`,
        "Refresh the chat or start a new message.",
      );
    }
    pending.resolve(decision);
    return { toolCallId, decision };
  }

  async cancel(sessionId: string): Promise<ChatCancelResponse> {
    const active = this.active.get(sessionId);
    if (!active || active.terminal || active.cancelRequested) {
      return { cancelled: false };
    }
    active.cancelRequested = true;
    active.controller.abort();
    await active.completion.catch(() => undefined);
    return { cancelled: true };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const active of this.active.values()) {
      active.cancelRequested = true;
      active.controller.abort();
      for (const pending of active.pendingDecisions.values()) {
        const error = new Error("Chat registry closed");
        error.name = "AbortError";
        pending.reject(error);
      }
      active.pendingDecisions.clear();
    }
    this.active.clear();
    this.subscribers.clear();
    this.liveFrames.clearAll();
  }
}
