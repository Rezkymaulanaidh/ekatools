import { createChatSession, getChatSession, listChatSessions } from "@ekatools/core";
import {
  type ChatActiveTurnDto,
  type ChatDecisionResponse,
  type ChatEvent,
  type ChatSessionDto,
  type ChatSnapshot,
  chatToolDecisionRequestSchema,
  createChatSessionRequestSchema,
  EkaError,
  sendChatMessageRequestSchema,
} from "@ekatools/shared";
import type { Hono } from "hono";
import type { ChatRegistry } from "../chat/registry";
import { resolveChatRuntime } from "../chat/runtime";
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
    const sessions = await listChatSessions(ctx.db, projectId);
    return c.json({ sessions });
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
    return c.json({ session }, 201);
  });

  app.get("/api/chat/sessions/:id", async (c) => {
    await registry.ready;
    const session = await requireChatSession(ctx, registry, c.req.param("id"));
    const snapshot = await registry.snapshot(session);
    return c.json(snapshot);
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
