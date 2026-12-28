import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createChatMessage,
  createChatSession,
  createChatToolCall,
  insertProject,
  type LlmChatClient,
  type LlmClientFactory,
  type LlmStreamEvent,
  type LlmStreamInput,
  listAuditEvents,
  updateChatToolCall,
} from "@ekatools/core";
import type {
  ChatCancelResponse,
  ChatDecisionResponse,
  ChatEvent,
  ChatMessageDto,
  ChatSessionDto,
  ChatSessionsResponse,
  ChatSnapshot,
  ChatToolCallDto,
  SendChatMessageResponse,
} from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  cleanupDirs,
  createTestApp,
  jsonRequest,
  readError,
  readHeaders,
  type TestApp,
  tempDir,
} from "./helpers";

afterEach(() => {
  cleanupDirs();
});

const CHAT_ENV = { EKA_MODEL: "openai/gpt-4.1", OPENAI_API_KEY: "test-key" };

type ScriptStep = LlmStreamEvent[] | ((input: LlmStreamInput) => AsyncIterable<LlmStreamEvent>);

function eventStream(events: LlmStreamEvent[]): AsyncIterable<LlmStreamEvent> {
  return (async function* () {
    for (const event of events) yield event;
  })();
}

function scriptedFactory(steps: ScriptStep[], requests: LlmStreamInput[] = []): LlmClientFactory {
  const queue = [...steps];
  return () => {
    const client: LlmChatClient = {
      async generateText() {
        return { text: "", usage: { inputTokens: 0, outputTokens: 0 }, finishReason: "stop" };
      },
      streamChat(input) {
        requests.push(input);
        const next = queue.shift();
        if (!next) {
          return eventStream([
            {
              type: "finish",
              usage: { inputTokens: 0, outputTokens: 0 },
              finishReason: "stop",
            },
          ]);
        }
        if (typeof next === "function") return next(input);
        return eventStream(next);
      },
    };
    return client;
  };
}

function hangingFactory(requests: LlmStreamInput[] = []): LlmClientFactory {
  return () => {
    const client: LlmChatClient = {
      async generateText() {
        return { text: "", usage: { inputTokens: 0, outputTokens: 0 }, finishReason: "stop" };
      },
      streamChat(input) {
        requests.push(input);
        return {
          [Symbol.asyncIterator]() {
            return {
              next: () => new Promise<IteratorResult<LlmStreamEvent>>(() => undefined),
              return: async () => ({ done: true, value: undefined }),
            };
          },
        };
      },
    };
    return client;
  };
}

function toolCallStep(
  toolCall: { id: string; name: string; input: Record<string, unknown> },
  options: {
    thinking?: string;
    text?: string;
    usage?: { inputTokens: number; outputTokens: number };
  } = {},
): LlmStreamEvent[] {
  const events: LlmStreamEvent[] = [];
  if (options.thinking) events.push({ type: "thinking-delta", delta: options.thinking });
  if (options.text) events.push({ type: "text-delta", delta: options.text });
  events.push({ type: "tool-call", toolCall });
  events.push({
    type: "finish",
    usage: options.usage ?? { inputTokens: 10, outputTokens: 5 },
    finishReason: "tool-calls",
  });
  return events;
}

function textStep(
  text: string,
  options: { thinking?: string; usage?: { inputTokens: number; outputTokens: number } } = {},
): LlmStreamEvent[] {
  const events: LlmStreamEvent[] = [];
  if (options.thinking) events.push({ type: "thinking-delta", delta: options.thinking });
  events.push({ type: "text-delta", delta: text });
  events.push({
    type: "finish",
    usage: options.usage ?? { inputTokens: 7, outputTokens: 3 },
    finishReason: "stop",
  });
  return events;
}

interface SseFrame {
  event: string;
  data: unknown;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function sseReader(response: Response): {
  nextFrame(timeoutMs?: number): Promise<SseFrame>;
  close(): Promise<void>;
} {
  const body = response.body;
  if (!body) throw new Error("Missing SSE response body");
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  return {
    async nextFrame(timeoutMs = 4000): Promise<SseFrame> {
      while (true) {
        const boundary = buffer.indexOf("\n\n");
        if (boundary >= 0) {
          const raw = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          let event = "message";
          const dataLines: string[] = [];
          for (const line of raw.split("\n")) {
            if (line.startsWith(":")) continue;
            if (line.startsWith("event:")) event = line.slice(6).trim();
            else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
          }
          if (dataLines.length === 0) continue;
          return { event, data: JSON.parse(dataLines.join("\n")) as unknown };
        }
        const read = await withTimeout(reader.read(), timeoutMs, "SSE frame");
        if (read.done) throw new Error("SSE stream ended unexpectedly");
        buffer += decoder.decode(read.value, { stream: true });
      }
    },
    async close(): Promise<void> {
      try {
        await reader.cancel();
      } catch {
        // Stream already closed.
      }
    },
  };
}

async function createSession(app: TestApp, projectId?: string): Promise<ChatSessionDto> {
  const response = await jsonRequest(app.app, "/api/chat/sessions", {
    method: "POST",
    body: projectId !== undefined ? { projectId } : {},
  });
  expect(response.status).toBe(201);
  const body = (await response.json()) as { session: ChatSessionDto };
  return body.session;
}

async function getSnapshot(app: TestApp, sessionId: string): Promise<ChatSnapshot> {
  const response = await jsonRequest(app.app, `/api/chat/sessions/${sessionId}`, {
    headers: readHeaders(),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as ChatSnapshot;
}

async function waitForSnapshot(
  app: TestApp,
  sessionId: string,
  predicate: (snapshot: ChatSnapshot) => boolean,
  timeoutMs = 4000,
): Promise<ChatSnapshot> {
  const deadline = Date.now() + timeoutMs;
  let last: ChatSnapshot | null = null;
  while (Date.now() < deadline) {
    last = await getSnapshot(app, sessionId);
    if (predicate(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`Snapshot condition not met; last snapshot: ${JSON.stringify(last)}`);
}

function pendingCall(snapshot: ChatSnapshot): ChatToolCallDto | undefined {
  return snapshot.toolCalls.find((call) => call.status === "pending");
}

describe("chat API", () => {
  it("requires bearer auth and CSRF for chat routes", async () => {
    const app = await createTestApp({ env: CHAT_ENV });
    try {
      const noAuth = await jsonRequest(app.app, "/api/chat/sessions", { auth: false });
      expect(noAuth.status).toBe(401);
      expect((await readError(noAuth)).error.code).toBe("AUTH_MISSING_TOKEN");

      const noCsrf = await jsonRequest(app.app, "/api/chat/sessions", {
        method: "POST",
        body: {},
        csrf: false,
      });
      expect(noCsrf.status).toBe(403);
      expect((await readError(noCsrf)).error.code).toBe("AUTH_CSRF_INVALID");
    } finally {
      app.close();
    }
  });

  it("returns configuration errors without creating messages or starting a turn", async () => {
    const unconfigured = await createTestApp({ env: {} });
    try {
      const session = await createSession(unconfigured);
      const response = await jsonRequest(
        unconfigured.app,
        `/api/chat/sessions/${session.id}/messages`,
        { method: "POST", body: { content: "Hello" } },
      );
      expect(response.status).toBe(401);
      expect((await readError(response)).error.code).toBe("AUTH_NO_MODEL_CONFIGURED");
      const snapshot = await getSnapshot(unconfigured, session.id);
      expect(snapshot.messages).toHaveLength(0);
      expect(snapshot.activeTurn).toBeNull();
    } finally {
      unconfigured.close();
    }

    const missingKey = await createTestApp({ env: { EKA_MODEL: "openai/gpt-4.1" } });
    try {
      const session = await createSession(missingKey);
      const response = await jsonRequest(
        missingKey.app,
        `/api/chat/sessions/${session.id}/messages`,
        { method: "POST", body: { content: "Hello" } },
      );
      expect(response.status).toBe(401);
      expect((await readError(response)).error.code).toBe("AUTH_MISSING_KEY");
      const snapshot = await getSnapshot(missingKey, session.id);
      expect(snapshot.messages).toHaveLength(0);
      expect(snapshot.activeTurn).toBeNull();
    } finally {
      missingKey.close();
    }
  });

  it("isolates project and workspace sessions and validates project scope", async () => {
    const app = await createTestApp({ env: CHAT_ENV });
    try {
      const projectId = app.init?.project.id;
      expect(projectId).toBeDefined();
      const projectSession = await createSession(app, projectId);
      const workspaceSession = await createSession(app);
      const otherWorkspaceSession = await createSession(app);
      expect(projectSession.projectId).toBe(projectId);
      expect(workspaceSession.projectId).toBeNull();

      const projectList = await jsonRequest(
        app.app,
        `/api/chat/sessions?projectId=${encodeURIComponent(projectId ?? "")}`,
        { headers: readHeaders() },
      );
      expect(projectList.status).toBe(200);
      const projectSessions = (await projectList.json()) as ChatSessionsResponse;
      expect(projectSessions.sessions.map((session) => session.id)).toEqual([projectSession.id]);

      const workspaceList = await jsonRequest(app.app, "/api/chat/sessions", {
        headers: readHeaders(),
      });
      expect(workspaceList.status).toBe(200);
      const workspaceSessions = (await workspaceList.json()) as ChatSessionsResponse;
      const workspaceIds = workspaceSessions.sessions.map((session) => session.id);
      expect(workspaceIds).toEqual(
        expect.arrayContaining([workspaceSession.id, otherWorkspaceSession.id]),
      );
      expect(workspaceIds).not.toContain(projectSession.id);

      const emptyQueryList = await jsonRequest(app.app, "/api/chat/sessions?projectId=", {
        headers: readHeaders(),
      });
      expect(emptyQueryList.status).toBe(200);
      const emptyQuerySessions = (await emptyQueryList.json()) as ChatSessionsResponse;
      expect(emptyQuerySessions.sessions.map((session) => session.id)).toEqual(workspaceIds);

      const wrongCreate = await jsonRequest(app.app, "/api/chat/sessions", {
        method: "POST",
        body: { projectId: "prj_missing" },
      });
      expect(wrongCreate.status).toBe(404);
      expect((await readError(wrongCreate)).error.code).toBe("NOT_FOUND");

      const foreignProject = await insertProject(app.handle.db, {
        id: "prj_foreign",
        name: "Foreign",
        rootPath: tempDir("ekatools-foreign-"),
        baseBranch: "main",
        outputLanguage: "en",
        agentDefault: "builtin",
        modelDefault: null,
        budgetTokens: 100000,
        autoApprove: false,
      });
      const foreignSession = await createChatSession(app.handle.db, {
        projectId: foreignProject.id,
        title: "Foreign chat",
      });

      const foreignGet = await jsonRequest(app.app, `/api/chat/sessions/${foreignSession.id}`, {
        headers: readHeaders(),
      });
      expect(foreignGet.status).toBe(404);
      expect((await readError(foreignGet)).error.code).toBe("NOT_FOUND");

      const foreignList = await jsonRequest(
        app.app,
        `/api/chat/sessions?projectId=${foreignProject.id}`,
        { headers: readHeaders() },
      );
      expect(foreignList.status).toBe(404);
    } finally {
      app.close();
    }
  });

  it("streams SSE events, supports mid-turn reconnect, approval, audit, and duplicate decisions", async () => {
    writeFileSync(join(app0Dir(), "placeholder"), "");
    const app = await createTestApp({ env: CHAT_ENV });
    try {
      const requests: LlmStreamInput[] = [];
      const projectId = app.init?.project.id;
      if (!projectId) throw new Error("Missing project id");
      writeFileSync(join(app.dir, "note.txt"), "file content alpha");
      const factory = scriptedFactory(
        [
          toolCallStep(
            { id: "call_1", name: "read_file", input: { path: "note.txt" } },
            { thinking: "plan ", text: "Reading" },
          ),
          textStep(" done", {
            thinking: "after",
            usage: { inputTokens: 7, outputTokens: 3 },
          }),
        ],
        requests,
      );
      app.close();
      const live = await createTestApp({
        projectRoot: app.dir,
        homeDir: app.homeDir,
        init: false,
        env: CHAT_ENV,
        llmFactory: factory,
      });
      try {
        const session = await createSession(live, projectId);
        const post = await jsonRequest(live.app, `/api/chat/sessions/${session.id}/messages`, {
          method: "POST",
          body: { content: "Read note" },
        });
        expect(post.status).toBe(202);
        const posted = (await post.json()) as SendChatMessageResponse;
        expect(posted.userMessage.content).toBe("Read note");
        expect(posted.assistantMessage.status).toBe("streaming");
        expect(posted.activeTurn).not.toBeNull();

        const eventsResponse = await live.app.request(`/api/chat/sessions/${session.id}/events`, {
          headers: readHeaders(),
        });
        expect(eventsResponse.status).toBe(200);
        expect(eventsResponse.headers.get("content-type")).toContain("text/event-stream");
        const sse = sseReader(eventsResponse);
        const firstFrame = await sse.nextFrame();
        expect(firstFrame.event).toBe("snapshot");
        const initialSnapshot = firstFrame.data as ChatSnapshot;
        expect(initialSnapshot.session.id).toBe(session.id);
        expect(initialSnapshot.messages.length).toBeGreaterThanOrEqual(2);
        expect(Array.isArray(initialSnapshot.toolCalls)).toBe(true);

        let pending = pendingCall(initialSnapshot);
        const observed: string[] = [];
        while (!pending) {
          const frame = await sse.nextFrame();
          observed.push(frame.event);
          if (frame.event === "tool.call") {
            pending = (frame.data as Extract<ChatEvent, { type: "tool.call" }>).toolCall;
          }
        }
        expect(pending.toolName).toBe("read_file");
        expect(pending.scope).toBe("inside_project");
        expect(pending.decision).toBe("pending");

        const reconnectResponse = await live.app.request(
          `/api/chat/sessions/${session.id}/events`,
          { headers: readHeaders() },
        );
        const reconnectSse = sseReader(reconnectResponse);
        const reconnectFrame = await reconnectSse.nextFrame();
        expect(reconnectFrame.event).toBe("snapshot");
        const reconnectSnapshot = reconnectFrame.data as ChatSnapshot;
        expect(reconnectSnapshot.activeTurn?.status).toBe("waiting_approval");
        expect(reconnectSnapshot.activeTurn?.pendingToolCallId).toBe(pending.id);
        expect(reconnectSnapshot.activeTurn?.text).toContain("Reading");
        expect(reconnectSnapshot.activeTurn?.thinking).toContain("plan");
        await reconnectSse.close();

        const approve = await jsonRequest(
          live.app,
          `/api/chat/sessions/${session.id}/tool-calls/${pending.id}/decision`,
          { method: "POST", body: { decision: "approve" } },
        );
        expect(approve.status).toBe(200);
        expect((await approve.json()) as ChatDecisionResponse).toEqual({
          toolCallId: pending.id,
          decision: "approve",
        });

        const terminalFrames: SseFrame[] = [];
        while (true) {
          const frame = await sse.nextFrame();
          terminalFrames.push(frame);
          if (frame.event === "turn.completed") break;
        }
        await sse.close();
        const allEvents = [...observed, ...terminalFrames.map((frame) => frame.event)];
        expect(allEvents).toEqual(
          expect.arrayContaining([
            "tool.started",
            "tool.result",
            "message.completed",
            "turn.completed",
          ]),
        );

        const snapshot = await getSnapshot(live, session.id);
        expect(snapshot.activeTurn).toBeNull();
        const assistant = snapshot.messages.find((message) => message.role === "assistant");
        expect(assistant?.status).toBe("complete");
        expect(assistant?.content).toBe("Reading done");
        expect(assistant?.thinking).toBe("plan after");
        expect(assistant?.usage).toEqual({ inputTokens: 17, outputTokens: 8 });
        const completedCall = snapshot.toolCalls.find((call) => call.id === pending.id);
        expect(completedCall?.decision).toBe("approved");
        expect(completedCall?.status).toBe("succeeded");
        expect(completedCall?.resultText).toContain("file content alpha");

        expect(requests).toHaveLength(2);
        const secondMessages = requests[1]?.messages ?? [];
        expect(secondMessages.some((message) => message.role === "tool")).toBe(true);
        const toolMessage = secondMessages.find((message) => message.role === "tool");
        expect(toolMessage && "content" in toolMessage ? toolMessage.content : "").toContain(
          "file content alpha",
        );

        const audits = (await listAuditEvents(live.handle.db, projectId)).filter((event) =>
          event.type.startsWith("chat.tool."),
        );
        expect(audits.map((event) => event.type)).toEqual([
          "chat.tool.approved",
          "chat.tool.executed",
        ]);
        expect(JSON.stringify(audits)).not.toContain("file content alpha");

        const duplicate = await jsonRequest(
          live.app,
          `/api/chat/sessions/${session.id}/tool-calls/${pending.id}/decision`,
          { method: "POST", body: { decision: "approve" } },
        );
        expect(duplicate.status).toBe(409);
        expect((await readError(duplicate)).error.code).toBe("CONFLICT_CHAT_TOOL_CALL");
      } finally {
        live.close();
      }
    } finally {
      // `app` was closed to reopen with the injected factory; closing again is safe.
      app.close();
    }
  });

  it("denies tools without writing, emits tool.denied, and sends the denial to the model", async () => {
    const app = await createTestApp({
      env: CHAT_ENV,
      llmFactory: (() => {
        const queue: ScriptStep[] = [
          toolCallStep({
            id: "call_write",
            name: "write_file",
            input: { path: "blocked.txt", content: "should not write" },
          }),
          textStep("Okay, not written."),
        ];
        return scriptedFactory(queue);
      })(),
    });
    try {
      const session = await createSession(app, app.init?.project.id);
      const post = await jsonRequest(app.app, `/api/chat/sessions/${session.id}/messages`, {
        method: "POST",
        body: { content: "Write blocked" },
      });
      expect(post.status).toBe(202);
      const snapshot = await waitForSnapshot(app, session.id, (value) =>
        Boolean(pendingCall(value)),
      );
      const call = pendingCall(snapshot);
      if (!call) throw new Error("Missing pending call");

      const sseResponse = await app.app.request(`/api/chat/sessions/${session.id}/events`, {
        headers: readHeaders(),
      });
      const sse = sseReader(sseResponse);
      const first = await sse.nextFrame();
      expect(first.event).toBe("snapshot");

      const deny = await jsonRequest(
        app.app,
        `/api/chat/sessions/${session.id}/tool-calls/${call.id}/decision`,
        { method: "POST", body: { decision: "deny" } },
      );
      expect(deny.status).toBe(200);
      expect((await deny.json()) as ChatDecisionResponse).toEqual({
        toolCallId: call.id,
        decision: "deny",
      });

      const frames: SseFrame[] = [];
      while (true) {
        const frame = await sse.nextFrame();
        frames.push(frame);
        if (frame.event === "turn.completed") break;
      }
      await sse.close();
      expect(frames.some((frame) => frame.event === "tool.denied")).toBe(true);
      expect(
        frames.some(
          (frame) =>
            frame.event === "tool.result" &&
            (frame.data as Extract<ChatEvent, { type: "tool.result" }>).toolCall.id === call.id,
        ),
      ).toBe(false);

      const finalSnapshot = await getSnapshot(app, session.id);
      const assistant = finalSnapshot.messages.find((message) => message.role === "assistant");
      expect(assistant?.status).toBe("complete");
      expect(assistant?.content).toContain("Okay, not written.");
      const deniedCall = finalSnapshot.toolCalls.find((row) => row.id === call.id);
      expect(deniedCall?.decision).toBe("denied");
      expect(deniedCall?.status).toBe("denied");
      expect(deniedCall?.errorText).toBe("Denied by user.");
      expect(existsSync(join(app.dir, "blocked.txt"))).toBe(false);

      const audits = (await listAuditEvents(app.handle.db, app.init?.project.id ?? "")).filter(
        (event) => event.type === "chat.tool.denied",
      );
      expect(audits).toHaveLength(1);
    } finally {
      app.close();
    }
  });

  it("returns NOT_FOUND for cross-session tool decisions and rejects invalid requests", async () => {
    writeFileSync(join(tempDir(), "unused"), "");
    const app = await createTestApp({
      env: CHAT_ENV,
      llmFactory: scriptedFactory([
        toolCallStep({ id: "call_cross", name: "read_file", input: { path: "note.txt" } }),
        textStep("cross done"),
      ]),
    });
    try {
      writeFileSync(join(app.dir, "note.txt"), "cross session note");
      const sessionA = await createSession(app, app.init?.project.id);
      const sessionB = await createSession(app, app.init?.project.id);

      const invalidCreate = await jsonRequest(app.app, "/api/chat/sessions", {
        method: "POST",
        body: { title: "" },
      });
      expect(invalidCreate.status).toBe(400);
      expect((await readError(invalidCreate)).error.code).toBe("VALIDATION_ERROR");

      const badMessage = await jsonRequest(app.app, `/api/chat/sessions/${sessionA.id}/messages`, {
        method: "POST",
        body: { content: "   " },
      });
      expect(badMessage.status).toBe(400);
      expect((await readError(badMessage)).error.code).toBe("VALIDATION_ERROR");

      const unknownSession = await jsonRequest(app.app, "/api/chat/sessions/chs_missing", {
        headers: readHeaders(),
      });
      expect(unknownSession.status).toBe(404);

      const unknownTool = await jsonRequest(
        app.app,
        `/api/chat/sessions/${sessionA.id}/tool-calls/cht_missing/decision`,
        { method: "POST", body: { decision: "approve" } },
      );
      expect(unknownTool.status).toBe(404);
      expect((await readError(unknownTool)).error.code).toBe("NOT_FOUND");

      const post = await jsonRequest(app.app, `/api/chat/sessions/${sessionA.id}/messages`, {
        method: "POST",
        body: { content: "Read note" },
      });
      expect(post.status).toBe(202);
      const snapshot = await waitForSnapshot(app, sessionA.id, (value) =>
        Boolean(pendingCall(value)),
      );
      const call = pendingCall(snapshot);
      if (!call) throw new Error("Missing pending call");

      const invalidDecision = await jsonRequest(
        app.app,
        `/api/chat/sessions/${sessionA.id}/tool-calls/${call.id}/decision`,
        { method: "POST", body: { decision: "maybe" } },
      );
      expect(invalidDecision.status).toBe(400);
      expect((await readError(invalidDecision)).error.code).toBe("VALIDATION_ERROR");

      const crossSession = await jsonRequest(
        app.app,
        `/api/chat/sessions/${sessionB.id}/tool-calls/${call.id}/decision`,
        { method: "POST", body: { decision: "approve" } },
      );
      expect(crossSession.status).toBe(404);
      expect((await readError(crossSession)).error.code).toBe("NOT_FOUND");

      const untouched = await getSnapshot(app, sessionA.id);
      expect(pendingCall(untouched)?.id).toBe(call.id);

      const approve = await jsonRequest(
        app.app,
        `/api/chat/sessions/${sessionA.id}/tool-calls/${call.id}/decision`,
        { method: "POST", body: { decision: "approve" } },
      );
      expect(approve.status).toBe(200);
      const completed = await waitForSnapshot(
        app,
        sessionA.id,
        (value) =>
          value.activeTurn === null && value.toolCalls.some((row) => row.status === "succeeded"),
      );
      expect(completed.toolCalls.find((row) => row.id === call.id)?.resultText).toContain(
        "cross session note",
      );

      const badCancel = await jsonRequest(app.app, "/api/chat/sessions/chs_missing/cancel", {
        method: "POST",
        body: {},
      });
      expect(badCancel.status).toBe(404);
    } finally {
      app.close();
    }
  });

  it("resolves workspace chat paths against the home directory and marks outside_project", async () => {
    writeFileSync(join(tempDir(), "unused"), "");
    const app = await createTestApp({
      env: CHAT_ENV,
      llmFactory: scriptedFactory([
        toolCallStep({ id: "call_home", name: "read_file", input: { path: "home-note.txt" } }),
        textStep("home read"),
      ]),
    });
    try {
      writeFileSync(join(app.homeDir, "home-note.txt"), "home content beta");
      const session = await createSession(app);
      const post = await jsonRequest(app.app, `/api/chat/sessions/${session.id}/messages`, {
        method: "POST",
        body: { content: "Read home note" },
      });
      expect(post.status).toBe(202);
      const snapshot = await waitForSnapshot(app, session.id, (value) =>
        Boolean(pendingCall(value)),
      );
      const call = pendingCall(snapshot);
      if (!call) throw new Error("Missing pending call");
      expect(call.scope).toBe("outside_project");
      const approve = await jsonRequest(
        app.app,
        `/api/chat/sessions/${session.id}/tool-calls/${call.id}/decision`,
        { method: "POST", body: { decision: "approve" } },
      );
      expect(approve.status).toBe(200);
      const completed = await waitForSnapshot(
        app,
        session.id,
        (value) =>
          value.activeTurn === null && value.toolCalls.some((row) => row.status === "succeeded"),
      );
      expect(completed.toolCalls.find((row) => row.id === call.id)?.resultText).toContain(
        "home content beta",
      );
    } finally {
      app.close();
    }
  });

  it("rejects concurrent turns and cancels active streaming turns", async () => {
    const app = await createTestApp({ env: CHAT_ENV, llmFactory: hangingFactory() });
    try {
      const session = await createSession(app);
      const first = await jsonRequest(app.app, `/api/chat/sessions/${session.id}/messages`, {
        method: "POST",
        body: { content: "Wait" },
      });
      expect(first.status).toBe(202);

      const second = await jsonRequest(app.app, `/api/chat/sessions/${session.id}/messages`, {
        method: "POST",
        body: { content: "Again" },
      });
      expect(second.status).toBe(409);
      expect((await readError(second)).error.code).toBe("CONFLICT_CHAT_TURN_ACTIVE");

      const cancel = await jsonRequest(app.app, `/api/chat/sessions/${session.id}/cancel`, {
        method: "POST",
        body: {},
      });
      expect(cancel.status).toBe(200);
      expect((await cancel.json()) as ChatCancelResponse).toEqual({ cancelled: true });

      const snapshot = await getSnapshot(app, session.id);
      expect(snapshot.activeTurn).toBeNull();
      expect(snapshot.messages.find((message) => message.role === "assistant")?.status).toBe(
        "cancelled",
      );

      const cancelAgain = await jsonRequest(app.app, `/api/chat/sessions/${session.id}/cancel`, {
        method: "POST",
        body: {},
      });
      expect(cancelAgain.status).toBe(200);
      expect((await cancelAgain.json()) as ChatCancelResponse).toEqual({ cancelled: false });
    } finally {
      app.close();
    }
  });

  it("cancels a pending tool approval and marks the tool call cancelled", async () => {
    const app = await createTestApp({
      env: CHAT_ENV,
      llmFactory: scriptedFactory([
        toolCallStep({
          id: "call_cancel",
          name: "write_file",
          input: { path: "cancelled.txt", content: "nope" },
        }),
      ]),
    });
    try {
      const session = await createSession(app);
      const post = await jsonRequest(app.app, `/api/chat/sessions/${session.id}/messages`, {
        method: "POST",
        body: { content: "Write" },
      });
      expect(post.status).toBe(202);
      const pendingSnapshot = await waitForSnapshot(app, session.id, (value) =>
        Boolean(pendingCall(value)),
      );
      const call = pendingCall(pendingSnapshot);
      if (!call) throw new Error("Missing pending call");

      const cancel = await jsonRequest(app.app, `/api/chat/sessions/${session.id}/cancel`, {
        method: "POST",
        body: {},
      });
      expect(cancel.status).toBe(200);
      expect((await cancel.json()) as ChatCancelResponse).toEqual({ cancelled: true });

      const snapshot = await getSnapshot(app, session.id);
      expect(snapshot.activeTurn).toBeNull();
      expect(snapshot.messages.find((message) => message.role === "assistant")?.status).toBe(
        "cancelled",
      );
      expect(snapshot.toolCalls.find((row) => row.id === call.id)?.status).toBe("cancelled");
      expect(existsSync(join(app.dir, "cancelled.txt"))).toBe(false);

      const lateDecision = await jsonRequest(
        app.app,
        `/api/chat/sessions/${session.id}/tool-calls/${call.id}/decision`,
        { method: "POST", body: { decision: "approve" } },
      );
      expect(lateDecision.status).toBe(409);
      expect((await readError(lateDecision)).error.code).toBe("CONFLICT_CHAT_TOOL_CALL");
    } finally {
      app.close();
    }
  });

  it("recovers interrupted chat state on startup and never executes stale tools", async () => {
    const first = await createTestApp({ env: CHAT_ENV });
    const projectId = first.init?.project.id;
    if (!projectId) throw new Error("Missing project id");
    const session = await createSession(first, projectId);
    const db = first.handle.db;
    await createChatMessage(db, {
      sessionId: session.id,
      role: "user",
      content: "Previous request",
      status: "complete",
    });
    const streaming = await createChatMessage(db, {
      sessionId: session.id,
      role: "assistant",
      content: "partial",
      status: "streaming",
    });
    const pending = await createChatToolCall(db, {
      sessionId: session.id,
      messageId: streaming.id,
      toolName: "write_file",
      input: { path: "stale.txt", content: "stale" },
      scope: "inside_project",
    });
    const running = await createChatToolCall(db, {
      sessionId: session.id,
      messageId: streaming.id,
      toolName: "read_file",
      input: { path: "note.txt" },
      scope: "inside_project",
    });
    await updateChatToolCall(db, running.id, {
      decision: "approved",
      status: "running",
      decidedAt: new Date().toISOString(),
    });
    const complete = await createChatMessage(db, {
      sessionId: session.id,
      role: "assistant",
      content: "already done",
      status: "complete",
    });
    const dir = first.dir;
    const homeDir = first.homeDir;
    first.close();

    const restarted = await createTestApp({
      projectRoot: dir,
      homeDir,
      init: false,
      env: CHAT_ENV,
    });
    try {
      const snapshot = await getSnapshot(restarted, session.id);
      const recovered = snapshot.messages.find((message) => message.id === streaming.id);
      expect(recovered?.status).toBe("error");
      expect(recovered?.content).toBe("partial");
      expect(snapshot.messages.find((message) => message.id === complete.id)?.status).toBe(
        "complete",
      );
      expect(snapshot.toolCalls.find((row) => row.id === pending.id)?.status).toBe("cancelled");
      expect(snapshot.toolCalls.find((row) => row.id === running.id)?.status).toBe("cancelled");
      expect(snapshot.toolCalls.find((row) => row.id === pending.id)?.finishedAt).not.toBeNull();

      const staleDecision = await jsonRequest(
        restarted.app,
        `/api/chat/sessions/${session.id}/tool-calls/${pending.id}/decision`,
        { method: "POST", body: { decision: "approve" } },
      );
      expect(staleDecision.status).toBe(409);
      expect((await readError(staleDecision)).error.code).toBe("CONFLICT_CHAT_TOOL_CALL");
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(existsSync(join(dir, "stale.txt"))).toBe(false);
    } finally {
      restarted.close();
    }
  });

  it("archives, restores, exports, imports, and deletes chat sessions and messages", async () => {
    const app = await createTestApp({ init: false, env: CHAT_ENV });
    try {
      const session = await createSession(app);
      const db = app.handle.db;
      const user = await createChatMessage(db, {
        sessionId: session.id,
        role: "user",
        content: "hello",
      });
      const assistant = await createChatMessage(db, {
        sessionId: session.id,
        role: "assistant",
        content: "hi",
        status: "complete",
      });

      const exported = await jsonRequest(app.app, `/api/chat/sessions/${session.id}/export`);
      expect(exported.status).toBe(200);
      const bundle = (await exported.json()) as Record<string, unknown> & {
        messages: ChatMessageDto[];
      };
      expect(bundle.messages.map((message) => message.content)).toEqual(["hello", "hi"]);

      const imported = await jsonRequest(app.app, "/api/chat/sessions/import", {
        method: "POST",
        body: { bundle },
      });
      expect(imported.status).toBe(201);
      const importedBody = (await imported.json()) as { session: ChatSessionDto };
      expect(importedBody.session.id).not.toBe(session.id);
      const importedSnapshot = await getSnapshot(app, importedBody.session.id);
      expect(importedSnapshot.messages.map((message) => message.content)).toEqual(["hello", "hi"]);

      const deletedMessage = await jsonRequest(
        app.app,
        `/api/chat/sessions/${session.id}/messages/${assistant.id}`,
        { method: "DELETE" },
      );
      expect(deletedMessage.status).toBe(200);
      expect(await deletedMessage.json()).toEqual({ deleted: true });
      expect((await getSnapshot(app, session.id)).messages.map((message) => message.id)).toEqual([
        user.id,
      ]);

      const archived = await jsonRequest(app.app, `/api/chat/sessions/${session.id}/archive`, {
        method: "POST",
        body: {},
      });
      expect(archived.status).toBe(200);
      const active = await jsonRequest(app.app, "/api/chat/sessions");
      expect(
        ((await active.json()) as ChatSessionsResponse).sessions.map((item) => item.id),
      ).not.toContain(session.id);
      const archivedList = await jsonRequest(app.app, "/api/chat/sessions?archived=true");
      expect(
        ((await archivedList.json()) as ChatSessionsResponse).sessions.map((item) => item.id),
      ).toContain(session.id);

      const restored = await jsonRequest(app.app, `/api/chat/sessions/${session.id}/restore`, {
        method: "POST",
        body: {},
      });
      expect(restored.status).toBe(200);
      const activeAgain = await jsonRequest(app.app, "/api/chat/sessions");
      expect(
        ((await activeAgain.json()) as ChatSessionsResponse).sessions.map((item) => item.id),
      ).toContain(session.id);

      const removed = await jsonRequest(app.app, `/api/chat/sessions/${session.id}`, {
        method: "DELETE",
      });
      expect(removed.status).toBe(200);
      expect(await removed.json()).toEqual({ deleted: true });
      expect((await jsonRequest(app.app, `/api/chat/sessions/${session.id}`)).status).toBe(404);
    } finally {
      app.close();
    }
  });

  it("rejects chat deletion and archive while a turn is active", async () => {
    const app = await createTestApp({
      init: false,
      env: CHAT_ENV,
      llmFactory: hangingFactory(),
    });
    try {
      const session = await createSession(app);
      const started = await jsonRequest(app.app, `/api/chat/sessions/${session.id}/messages`, {
        method: "POST",
        body: { content: "hold on" },
      });
      expect(started.status).toBe(202);

      const archive = await jsonRequest(app.app, `/api/chat/sessions/${session.id}/archive`, {
        method: "POST",
        body: {},
      });
      expect(archive.status).toBe(409);
      expect((await readError(archive)).error.code).toBe("CONFLICT_CHAT_TURN_ACTIVE");
      const remove = await jsonRequest(app.app, `/api/chat/sessions/${session.id}`, {
        method: "DELETE",
      });
      expect(remove.status).toBe(409);
      expect((await readError(remove)).error.code).toBe("CONFLICT_CHAT_TURN_ACTIVE");

      await jsonRequest(app.app, `/api/chat/sessions/${session.id}/cancel`, {
        method: "POST",
        body: {},
      });
    } finally {
      app.close();
    }
  });
});

function app0Dir(): string {
  return tempDir("ekatools-dummy-");
}
