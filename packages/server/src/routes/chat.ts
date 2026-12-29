import {
  archiveChatSession,
  createChatSession,
  deleteChatMessage,
  deleteChatSession,
  exportChatSession,
  getChatSession,
  importChatSession,
  listChatSessions,
  recordAnalyticsEvent,
  restoreChatSession,
} from "@ekatools/core";
import {
  type ChatActiveTurnDto,
  type ChatDecisionResponse,
  type ChatEvent,
  type ChatSessionDto,
  type ChatSnapshot,
  chatToolDecisionRequestSchema,
  createChatSessionRequestSchema,
  EkaError,
  importChatSessionRequestSchema,
  sendChatMessageRequestSchema,
} from "@ekatools/shared";
import type { Hono } from "hono";
import { LIVE_FRAME_MAX_BYTES } from "../chat/live-frames";
import type { ChatRegistry } from "../chat/registry";
import { resolveChatLiveScreenCapability, resolveChatRuntime } from "../chat/runtime";
import type { RouteContext } from "./context";
import { parseJsonBody, requireProjectById } from "./helpers";

const HEARTBEAT_MS = 15_000;

function nowIso(ctx: RouteContext): string {
  return new Date(ctx.now()).toISOString();
}

async function requireChatSession(
  ctx: RouteContext,
  registry: ChatRegistry,
  sessionId: string,
): Promise<ChatSessionDto> {
  await registry.ready;
  const session = await getChatSession(ctx.db, sessionId);
  if (!session) {
    throw new EkaError("NOT_FOUND", `Chat session ${sessionId} not found`, {
      remediation: "List chat sessions with GET /api/chat/sessions.",
    });
  }
  if (session.projectId !== null) {
    await requireProjectById(ctx, session.projectId);
  }
  return session;
}

function assertSessionIdle(registry: ChatRegistry, sessionId: string): void {
  if (!registry.isActive(sessionId)) return;
  throw new EkaError("CONFLICT_CHAT_TURN_ACTIVE", "Chat session has an active turn", {
    remediation: "Wait for the turn to finish or cancel it before changing the chat.",
  });
}

function isDeltaEvent(
  event: ChatEvent,
): event is Extract<ChatEvent, { type: "thinking.delta" | "text.delta" }> {
  return event.type === "thinking.delta" || event.type === "text.delta";
}

export function registerChatRoutes(app: Hono, ctx: RouteContext, registry: ChatRegistry): void {
  app.get("/api/chat/sessions", async (c) => {
    await registry.ready;
    const rawProjectId = c.req.query("projectId");
    let projectId: string | null = null;
    if (rawProjectId !== undefined && rawProjectId.length > 0) {
      const project = await requireProjectById(ctx, rawProjectId);
      projectId = project.id;
    }
    const archived = c.req.query("archived") === "true";
    const sessions = await listChatSessions(ctx.db, projectId, { archived });
    return c.json({ sessions });
  });

  app.post("/api/chat/sessions/import", async (c) => {
    await registry.ready;
    const body = await parseJsonBody(c, importChatSessionRequestSchema);
    let projectId: string | null = null;
    if (body.projectId !== undefined) {
      const project = await requireProjectById(ctx, body.projectId);
      projectId = project.id;
    }
    const session = await importChatSession(ctx.db, body.bundle, {
      projectId,
      now: nowIso(ctx),
    });
    return c.json({ session }, 201);
  });

  app.post("/api/chat/sessions", async (c) => {
    await registry.ready;
    const body = await parseJsonBody(c, createChatSessionRequestSchema, { allowEmpty: true });
    let projectId: string | null = null;
    if (body.projectId !== undefined) {
      const project = await requireProjectById(ctx, body.projectId);
      projectId = project.id;
    }
    const session = await createChatSession(ctx.db, {
      projectId,
      title: body.title ?? "New chat",
      now: nowIso(ctx),
    });
    await recordAnalyticsEvent(ctx.db, "chat_session_created");
    return c.json({ session }, 201);
  });

  app.get("/api/chat/sessions/:id", async (c) => {
    await registry.ready;
    const session = await requireChatSession(ctx, registry, c.req.param("id"));
    const snapshot = await registry.snapshot(session);
    return c.json(snapshot);
  });

  app.post("/api/chat/sessions/:id/archive", async (c) => {
    await registry.ready;
    const session = await requireChatSession(ctx, registry, c.req.param("id"));
    assertSessionIdle(registry, session.id);
    const archived = await archiveChatSession(ctx.db, session.id, nowIso(ctx));
    if (!archived) {
      throw new EkaError("NOT_FOUND", `Chat session ${session.id} not found`);
    }
    await recordAnalyticsEvent(ctx.db, "chat_session_archived");
    return c.json({ session: archived });
  });

  app.post("/api/chat/sessions/:id/restore", async (c) => {
    await registry.ready;
    const session = await requireChatSession(ctx, registry, c.req.param("id"));
    assertSessionIdle(registry, session.id);
    const restored = await restoreChatSession(ctx.db, session.id, nowIso(ctx));
    if (!restored) {
      throw new EkaError("NOT_FOUND", `Chat session ${session.id} not found`);
    }
    await recordAnalyticsEvent(ctx.db, "chat_session_restored");
    return c.json({ session: restored });
  });

  app.delete("/api/chat/sessions/:id", async (c) => {
    await registry.ready;
    const session = await requireChatSession(ctx, registry, c.req.param("id"));
    assertSessionIdle(registry, session.id);
    const deleted = await deleteChatSession(ctx.db, session.id);
    if (!deleted) {
      throw new EkaError("NOT_FOUND", `Chat session ${session.id} not found`);
    }
    registry.clearLiveFrame(session.id);
    await recordAnalyticsEvent(ctx.db, "chat_session_deleted");
    return c.json({ deleted: true });
  });

  app.put("/api/chat/sessions/:id/live-screen/frame", async (c) => {
    await registry.ready;
    const session = await requireChatSession(ctx, registry, c.req.param("id"));
    const capability = await resolveChatLiveScreenCapability(
      ctx,
      session,
      registry.hasLiveFrame(session.id),
    );
    if (!capability.supported) {
      throw new EkaError(
        "VALIDATION_ERROR",
        "Live screen is not supported for the selected chat model.",
      );
    }
    const contentType = (c.req.header("content-type") ?? "").split(";")[0]?.trim().toLowerCase();
    if (contentType !== "image/jpeg") {
      throw new EkaError("VALIDATION_ERROR", "Live screen frames must be image/jpeg.");
    }
    const raw = await c.req.arrayBuffer();
    const bytes = new Uint8Array(raw);
    if (bytes.byteLength === 0) {
      throw new EkaError("VALIDATION_ERROR", "Live screen frame is empty.");
    }
    if (bytes.byteLength > LIVE_FRAME_MAX_BYTES) {
      throw new EkaError("VALIDATION_ERROR", "Live screen frame exceeds 512 KiB.", {
        httpStatus: 413,
      });
    }
    if (bytes.byteLength < 3 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
      throw new EkaError("VALIDATION_ERROR", "Live screen frame must be a JPEG image.");
    }
    const result = registry.putLiveFrame(session.id, bytes);
    if (!result.ok) {
      throw new EkaError("RATE_LIMITED", "Live screen frames are being sent too quickly.", {
        details: { retryAfterMs: result.retryAfterMs },
      });
    }
    return c.json({ accepted: true, expiresAt: result.expiresAt });
  });

  app.delete("/api/chat/sessions/:id/live-screen", async (c) => {
    await registry.ready;
    const session = await requireChatSession(ctx, registry, c.req.param("id"));
    registry.clearLiveFrame(session.id);
    return c.json({ cleared: true });
  });

  app.delete("/api/chat/sessions/:id/messages/:messageId", async (c) => {
    await registry.ready;
    const session = await requireChatSession(ctx, registry, c.req.param("id"));
    assertSessionIdle(registry, session.id);
    const deleted = await deleteChatMessage(ctx.db, session.id, c.req.param("messageId"));
    if (!deleted) {
      throw new EkaError("NOT_FOUND", "Chat message not found");
    }
    await recordAnalyticsEvent(ctx.db, "chat_message_deleted");
    return c.json({ deleted: true });
  });

  app.get("/api/chat/sessions/:id/export", async (c) => {
    await registry.ready;
    const session = await requireChatSession(ctx, registry, c.req.param("id"));
    const bundle = await exportChatSession(ctx.db, session.id);
    if (!bundle) {
      throw new EkaError("NOT_FOUND", `Chat session ${session.id} not found`);
    }
    return c.json(bundle);
  });

  app.post("/api/chat/sessions/:id/messages", async (c) => {
    await registry.ready;
    const session = await requireChatSession(ctx, registry, c.req.param("id"));
    const body = await parseJsonBody(c, sendChatMessageRequestSchema);
    const runtime = await resolveChatRuntime(ctx, session);
    const { userMessage, assistantMessage } = await registry.startTurn({
      session,
      content: body.content,
      runtime,
    });
    const activeTurn =
      registry.activeTurn(session.id) ??
      ({
        sessionId: session.id,
        messageId: assistantMessage.id,
        userMessageId: userMessage.id,
        status: "thinking",
        text: "",
        thinking: "",
        pendingToolCallId: null,
        startedAt: assistantMessage.createdAt,
      } satisfies ChatActiveTurnDto);
    return c.json({ userMessage, assistantMessage, activeTurn }, 202);
  });

  app.post("/api/chat/sessions/:id/tool-calls/:toolCallId/decision", async (c) => {
    await registry.ready;
    const session = await requireChatSession(ctx, registry, c.req.param("id"));
    const body = await parseJsonBody(c, chatToolDecisionRequestSchema);
    const decision: ChatDecisionResponse = await registry.decide(
      session.id,
      c.req.param("toolCallId"),
      body.decision,
    );
    return c.json(decision);
  });

  app.post("/api/chat/sessions/:id/cancel", async (c) => {
    await registry.ready;
    const session = await requireChatSession(ctx, registry, c.req.param("id"));
    const result = await registry.cancel(session.id);
    return c.json(result);
  });

  app.get("/api/chat/sessions/:id/events", async (c) => {
    await registry.ready;
    const session = await requireChatSession(ctx, registry, c.req.param("id"));
    const sessionId = session.id;
    const encoder = new TextEncoder();

    let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
    let closed = false;
    let live = false;
    let buffered: ChatEvent[] = [];
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let unsubscribe: () => void = () => {};
    let onAbort: (() => void) | undefined;

    const cleanup = (): void => {
      if (closed) return;
      closed = true;
      if (heartbeat !== undefined) clearInterval(heartbeat);
      unsubscribe();
      if (onAbort) c.req.raw.signal?.removeEventListener("abort", onAbort);
      try {
        controllerRef?.close();
      } catch {
        // The client may have disconnected first.
      }
    };

    const write = (raw: string): void => {
      if (closed || !controllerRef) return;
      try {
        controllerRef.enqueue(encoder.encode(raw));
      } catch {
        cleanup();
      }
    };

    const sendEvent = (event: ChatEvent): void => {
      if (closed || event.sessionId !== sessionId) return;
      write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    };

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        controllerRef = controller;
        try {
          unsubscribe = registry.subscribe(sessionId, (event) => {
            if (event.sessionId !== sessionId) return;
            if (!live) {
              buffered.push(event);
              return;
            }
            sendEvent(event);
          });
          heartbeat = setInterval(() => write(": ping\n\n"), HEARTBEAT_MS);
          const maybeUnref = heartbeat as unknown as { unref?: () => void };
          if (typeof maybeUnref.unref === "function") maybeUnref.unref();

          const snapshot: ChatSnapshot = await registry.snapshot(session);
          live = true;
          write(`event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`);
          for (const event of buffered) {
            // Delta events emitted before the snapshot are already folded into
            // `snapshot.activeTurn` (or superseded by `message.completed`).
            if (isDeltaEvent(event)) continue;
            sendEvent(event);
          }
          buffered = [];
          onAbort = () => cleanup();
          c.req.raw.signal?.addEventListener("abort", onAbort, { once: true });
        } catch {
          cleanup();
        }
      },
      cancel() {
        cleanup();
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      },
    });
  });
}
