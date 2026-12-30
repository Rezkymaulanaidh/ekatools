import {
  createBuiltinRegistry,
  type LlmChatClient,
  type LlmClientFactory,
  type LlmImagePart,
  type LlmStreamEvent,
  type LlmStreamInput,
  listAuditEvents,
  listChatMessages,
} from "@ekatools/core";
import type { ChatSessionDto, ChatSnapshot } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  LIVE_FRAME_MAX_BYTES,
  LIVE_FRAME_MIN_INTERVAL_MS,
  LIVE_FRAME_TTL_MS,
  LiveFrameStore,
} from "../src/chat/live-frames";
import { ChatRegistry } from "../src/chat/registry";
import {
  authHeaders,
  cleanupDirs,
  createTestApp,
  jsonRequest,
  readError,
  readHeaders,
  TEST_CSRF,
  TEST_TOKEN,
  type TestApp,
} from "./helpers";

afterEach(() => {
  cleanupDirs();
});

const CHAT_ENV = { EKA_MODEL: "openai/gpt-4.1", OPENAI_API_KEY: "test-key" };
const FRAME_MARKER = "LIVE_SCREEN_MARKER_9f3a";
const encoder = new TextEncoder();

function makeFrame(marker = FRAME_MARKER): Uint8Array {
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...encoder.encode(marker), 0xff, 0xd9]);
}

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

function textStep(text: string): LlmStreamEvent[] {
  return [
    { type: "text-delta", delta: text },
    { type: "finish", usage: { inputTokens: 7, outputTokens: 3 }, finishReason: "stop" },
  ];
}

async function createSession(app: TestApp, projectId?: string): Promise<ChatSessionDto> {
  const response = await jsonRequest(app.app, "/api/chat/sessions", {
    method: "POST",
    body: projectId !== undefined ? { projectId } : {},
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { session: ChatSessionDto }).session;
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
  throw new Error(`Snapshot condition not met: ${JSON.stringify(last)}`);
}

function blobFromBytes(bytes: Uint8Array): Blob {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return new Blob([copy]);
}

function uploadFrame(
  app: TestApp,
  sessionId: string,
  bytes: Uint8Array,
  headers: Record<string, string> = authHeaders({ "Content-Type": "image/jpeg" }),
): Promise<Response> {
  return Promise.resolve(
    app.app.request(`/api/chat/sessions/${sessionId}/live-screen/frame`, {
      method: "PUT",
      headers,
      body: blobFromBytes(bytes),
    }),
  );
}

function clearFrame(app: TestApp, sessionId: string): Promise<Response> {
  return Promise.resolve(
    jsonRequest(app.app, `/api/chat/sessions/${sessionId}/live-screen`, {
      method: "DELETE",
    }),
  );
}

async function readSseSnapshot(app: TestApp, sessionId: string): Promise<ChatSnapshot> {
  const controller = new AbortController();
  const response = await app.app.request(`/api/chat/sessions/${sessionId}/events`, {
    headers: readHeaders(),
    signal: controller.signal,
  });
  expect(response.status).toBe(200);
  const body = response.body;
  if (!body) throw new Error("Missing SSE body");
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const read = await reader.read();
      if (read.done) throw new Error("SSE ended before snapshot");
      buffer += decoder.decode(read.value, { stream: true });
      const boundary = buffer.indexOf("\n\n");
      if (boundary < 0) continue;
      const raw = buffer.slice(0, boundary);
      const event = raw
        .split("\n")
        .find((line) => line.startsWith("event:"))
        ?.slice(6)
        .trim();
      const data = raw
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
        .join("\n");
      expect(event).toBe("snapshot");
      return JSON.parse(data) as ChatSnapshot;
    }
  } finally {
    controller.abort();
    await reader.cancel().catch(() => undefined);
  }
}

function lastUserImage(input: LlmStreamInput | undefined): LlmImagePart | undefined {
  if (!input) return undefined;
  for (let index = input.messages.length - 1; index >= 0; index -= 1) {
    const message = input.messages[index];
    if (message?.role === "user") return message.images?.[0];
  }
  return undefined;
}

describe("LiveFrameStore", () => {
  it("stores the latest frame, expires it, isolates sessions, and rate limits", () => {
    let now = 1_000;
    const store = new LiveFrameStore({ now: () => now });
    const first = new Uint8Array([1, 2, 3]);
    const second = new Uint8Array([4, 5, 6]);
    const put = store.put("s1", first);
    expect(put).toEqual({ ok: true, expiresAt: new Date(now + LIVE_FRAME_TTL_MS).toISOString() });
    expect(store.get("s1")).toBe(first);
    expect(store.has("s2")).toBe(false);

    expect(store.put("s1", second)).toEqual({
      ok: false,
      reason: "rate_limited",
      retryAfterMs: LIVE_FRAME_MIN_INTERVAL_MS,
    });
    expect(store.get("s1")).toBe(first);

    now += LIVE_FRAME_MIN_INTERVAL_MS;
    expect(store.put("s1", second).ok).toBe(true);
    expect(store.get("s1")).toBe(second);
    expect(store.put("s2", first).ok).toBe(true);
    expect(store.get("s2")).toBe(first);

    now += LIVE_FRAME_TTL_MS;
    expect(store.get("s1")).toBeNull();
    expect(store.has("s2")).toBe(false);

    store.put("s1", first);
    store.clear("s1");
    expect(store.has("s1")).toBe(false);
    store.put("s1", first);
    store.clearAll();
    expect(store.has("s1")).toBe(false);
  });

  it("clears frames when the chat registry closes", async () => {
    const app = await createTestApp({ env: CHAT_ENV });
    try {
      const registry = new ChatRegistry({
        db: app.handle.db,
        projectRoot: app.dir,
        env: CHAT_ENV,
        homeDir: app.homeDir,
        now: () => Date.now(),
        token: TEST_TOKEN,
        csrfToken: TEST_CSRF,
        version: "test",
        pluginRegistry: createBuiltinRegistry(),
      });
      await registry.ready;
      expect(registry.putLiveFrame("s1", makeFrame()).ok).toBe(true);
      expect(registry.hasLiveFrame("s1")).toBe(true);
      registry.close();
      expect(registry.hasLiveFrame("s1")).toBe(false);
    } finally {
      app.close();
    }
  });
});

describe("live screen capability", () => {
  it("reports detected vision support, config overrides, and project/workspace scope", async () => {
    const app = await createTestApp({ env: CHAT_ENV });
    try {
      const projectId = app.init?.project.id ?? "";
      const projectSession = await createSession(app, projectId);
      const workspaceSession = await createSession(app);
      expect((await getSnapshot(app, projectSession.id)).liveScreen).toEqual({
        model: "openai/gpt-4.1",
        supported: true,
        override: "auto",
        reason: "detected",
        frameAvailable: false,
      });

      const disable = await jsonRequest(app.app, "/api/config", {
        method: "PUT",
        body: { liveScreen: { visionOverride: "disabled" } },
      });
      expect(disable.status).toBe(200);
      expect((await getSnapshot(app, projectSession.id)).liveScreen).toMatchObject({
        supported: false,
        override: "disabled",
        reason: "override_disabled",
      });
      expect((await getSnapshot(app, workspaceSession.id)).liveScreen).toMatchObject({
        supported: true,
        override: "auto",
        reason: "detected",
      });

      const enable = await jsonRequest(app.app, `/api/projects/${projectId}`, {
        method: "PATCH",
        body: { liveScreen: { visionOverride: "enabled" } },
      });
      expect(enable.status).toBe(200);
      expect((await getSnapshot(app, projectSession.id)).liveScreen).toMatchObject({
        supported: true,
        override: "enabled",
        reason: "override_enabled",
      });

      const unknown = await jsonRequest(app.app, "/api/config", {
        method: "PUT",
        body: {
          model: { executor: "openai/custom-model" },
          liveScreen: { visionOverride: "auto" },
        },
      });
      expect(unknown.status).toBe(200);
      expect((await getSnapshot(app, projectSession.id)).liveScreen).toEqual({
        model: "openai/custom-model",
        supported: false,
        override: "auto",
        reason: "unsupported_model",
        frameAvailable: false,
      });
    } finally {
      app.close();
    }
  });

  it("reports unresolved model when no model can be resolved", async () => {
    const app = await createTestApp({ env: {} });
    try {
      const projectId = app.init?.project.id ?? "";
      const session = await createSession(app, projectId);
      expect((await getSnapshot(app, session.id)).liveScreen).toEqual({
        model: null,
        supported: false,
        override: "auto",
        reason: "unresolved_model",
        frameAvailable: false,
      });
      const rejected = await uploadFrame(app, session.id, makeFrame());
      expect(rejected.status).toBe(400);
      expect((await readError(rejected)).error.code).toBe("VALIDATION_ERROR");
    } finally {
      app.close();
    }
  });
});

describe("live screen frame endpoints", () => {
  it("accepts JPEG frames, updates snapshots and SSE, clears idempotently, and validates input", async () => {
    let nowMs = Date.parse("2026-01-01T00:00:00.000Z");
    const app = await createTestApp({ env: CHAT_ENV, now: () => nowMs });
    try {
      const projectId = app.init?.project.id ?? "";
      const session = await createSession(app, projectId);
      const frame = makeFrame();

      const ok = await uploadFrame(app, session.id, frame);
      expect(ok.status).toBe(200);
      const okBody = (await ok.json()) as { accepted: boolean; expiresAt: string };
      expect(okBody).toEqual({
        accepted: true,
        expiresAt: new Date(nowMs + LIVE_FRAME_TTL_MS).toISOString(),
      });
      expect(JSON.stringify(okBody)).not.toContain(FRAME_MARKER);

      const snapshot = await getSnapshot(app, session.id);
      expect(snapshot.liveScreen.frameAvailable).toBe(true);
      expect(JSON.stringify(snapshot)).not.toContain(FRAME_MARKER);
      expect(JSON.stringify(snapshot)).not.toContain(Buffer.from(frame).toString("base64"));
      expect((await readSseSnapshot(app, session.id)).liveScreen.frameAvailable).toBe(true);

      const rapid = await uploadFrame(app, session.id, makeFrame("RAPID"));
      expect(rapid.status).toBe(429);
      const rapidError = await readError(rapid);
      expect(rapidError.error.code).toBe("RATE_LIMITED");
      expect((rapidError.error.details as { retryAfterMs?: number }).retryAfterMs).toBeGreaterThan(
        0,
      );

      nowMs += LIVE_FRAME_MIN_INTERVAL_MS;
      const afterWait = await uploadFrame(app, session.id, makeFrame("SECOND"));
      expect(afterWait.status).toBe(200);

      const cleared = await clearFrame(app, session.id);
      expect(cleared.status).toBe(200);
      expect(await cleared.json()).toEqual({ cleared: true });
      expect((await getSnapshot(app, session.id)).liveScreen.frameAvailable).toBe(false);
      const clearedAgain = await clearFrame(app, session.id);
      expect(clearedAgain.status).toBe(200);
      expect(await clearedAgain.json()).toEqual({ cleared: true });

      const valid = makeFrame();
      const badType = await uploadFrame(
        app,
        session.id,
        valid,
        authHeaders({ "Content-Type": "image/png" }),
      );
      expect(badType.status).toBe(400);
      expect((await readError(badType)).error.message).toContain("image/jpeg");

      const notJpeg = await uploadFrame(app, session.id, new Uint8Array([1, 2, 3, 4]));
      expect(notJpeg.status).toBe(400);
      expect((await readError(notJpeg)).error.message).toContain("JPEG");

      const empty = await app.app.request(`/api/chat/sessions/${session.id}/live-screen/frame`, {
        method: "PUT",
        headers: authHeaders({ "Content-Type": "image/jpeg" }),
        body: new Blob([]),
      });
      expect(empty.status).toBe(400);
      expect((await readError(empty)).error.message).toContain("empty");

      const oversized = new Uint8Array(LIVE_FRAME_MAX_BYTES + 1);
      oversized.set([0xff, 0xd8, 0xff], 0);
      const tooBig = await uploadFrame(app, session.id, oversized);
      expect(tooBig.status).toBe(413);
      expect((await readError(tooBig)).error.code).toBe("VALIDATION_ERROR");

      const noAuth = await uploadFrame(app, session.id, valid, {
        "Content-Type": "image/jpeg",
        Cookie: `eka_csrf=${TEST_CSRF}`,
        "X-EKA-CSRF": TEST_CSRF,
      });
      expect(noAuth.status).toBe(401);
      const noCsrf = await uploadFrame(app, session.id, valid, {
        Authorization: `Bearer ${TEST_TOKEN}`,
        "Content-Type": "image/jpeg",
      });
      expect(noCsrf.status).toBe(403);
    } finally {
      app.close();
    }
  });

  it("rejects frames for disabled capability and clears frames when a session is deleted", async () => {
    const nowMs = Date.parse("2026-01-01T00:00:00.000Z");
    const app = await createTestApp({ env: CHAT_ENV, now: () => nowMs });
    try {
      const projectId = app.init?.project.id ?? "";
      const session = await createSession(app, projectId);
      const frame = makeFrame();
      expect((await uploadFrame(app, session.id, frame)).status).toBe(200);
      expect((await getSnapshot(app, session.id)).liveScreen.frameAvailable).toBe(true);

      const deleted = await jsonRequest(app.app, `/api/chat/sessions/${session.id}`, {
        method: "DELETE",
      });
      expect(deleted.status).toBe(200);
      const iso = new Date(nowMs).toISOString();
      await app.handle.db
        .insertInto("chatSessions")
        .values({
          id: session.id,
          projectId: session.projectId,
          title: "Reinserted",
          archivedAt: null,
          createdAt: iso,
          updatedAt: iso,
        })
        .execute();
      expect((await getSnapshot(app, session.id)).liveScreen.frameAvailable).toBe(false);

      await jsonRequest(app.app, "/api/projects/" + projectId, {
        method: "PATCH",
        body: { liveScreen: { visionOverride: "disabled" } },
      });
      const nowDisabled = await uploadFrame(
        app,
        session.id,
        makeFrame(),
        authHeaders({
          "Content-Type": "image/jpeg",
        }),
      );
      expect(nowDisabled.status).toBe(400);
      expect((await readError(nowDisabled)).error.message).toContain("not supported");
    } finally {
      app.close();
    }
  });
});

describe("live screen runner integration", () => {
  it("injects transient frames per step without persistence and stops after expiry or clear", async () => {
    let nowMs = Date.parse("2026-01-01T00:00:00.000Z");
    const requests: LlmStreamInput[] = [];
    const llmFactory = scriptedFactory(
      [textStep("I see the tab."), textStep("No frame now."), textStep("Still no frame.")],
      requests,
    );
    const app = await createTestApp({ env: CHAT_ENV, llmFactory, now: () => nowMs });
    try {
      const projectId = app.init?.project.id ?? "";
      const session = await createSession(app, projectId);
      const frame = makeFrame();
      expect((await uploadFrame(app, session.id, frame)).status).toBe(200);

      const sent = await jsonRequest(app.app, `/api/chat/sessions/${session.id}/messages`, {
        method: "POST",
        body: { content: "What's on screen?" },
      });
      expect(sent.status).toBe(202);
      await waitForSnapshot(
        app,
        session.id,
        (snapshot) =>
          snapshot.activeTurn === null &&
          snapshot.messages.some(
            (message) => message.role === "assistant" && message.content === "I see the tab.",
          ),
      );
      expect(requests).toHaveLength(1);
      const firstImage = lastUserImage(requests[0]);
      expect(firstImage?.mediaType).toBe("image/jpeg");
      expect(Array.from(firstImage?.data ?? [])).toEqual(Array.from(frame));
      const firstUser = requests[0]?.messages.filter((message) => message.role === "user").at(-1);
      expect(firstUser?.content).toContain(
        "[Live screen frame from the shared browser tab, captured just now.]",
      );

      const persisted = await getSnapshot(app, session.id);
      const persistedUser = persisted.messages.find((message) => message.role === "user");
      expect(persistedUser?.content).toBe("What's on screen?");
      const persistedText = JSON.stringify(persisted);
      expect(persistedText).not.toContain(FRAME_MARKER);
      expect(persistedText).not.toContain(Buffer.from(frame).toString("base64"));
      expect(persistedText).not.toContain("[Live screen frame");
      const rows = await app.handle.db.selectFrom("chatMessages").selectAll().execute();
      const rowText = JSON.stringify(rows);
      expect(rowText).not.toContain(FRAME_MARKER);
      expect(rowText).not.toContain(Buffer.from(frame).toString("base64"));
      expect(rowText).not.toContain("[Live screen frame");
      const messages = JSON.stringify(await listChatMessages(app.handle.db, session.id));
      expect(messages).not.toContain(FRAME_MARKER);
      expect(messages).not.toContain(Buffer.from(frame).toString("base64"));
      const exportResponse = await jsonRequest(app.app, `/api/chat/sessions/${session.id}/export`, {
        headers: readHeaders(),
      });
      expect(exportResponse.status).toBe(200);
      const exportText = await exportResponse.text();
      expect(exportText).not.toContain(FRAME_MARKER);
      expect(exportText).not.toContain(Buffer.from(frame).toString("base64"));
      const audits = JSON.stringify(await listAuditEvents(app.handle.db, projectId));
      expect(audits).not.toContain(FRAME_MARKER);
      expect(audits).not.toContain(Buffer.from(frame).toString("base64"));

      nowMs += LIVE_FRAME_TTL_MS + 1;
      expect((await getSnapshot(app, session.id)).liveScreen.frameAvailable).toBe(false);
      await jsonRequest(app.app, `/api/chat/sessions/${session.id}/messages`, {
        method: "POST",
        body: { content: "Second turn" },
      });
      await waitForSnapshot(
        app,
        session.id,
        (snapshot) =>
          snapshot.activeTurn === null &&
          snapshot.messages.some(
            (message) => message.role === "assistant" && message.content === "No frame now.",
          ),
      );
      expect(requests).toHaveLength(2);
      expect(lastUserImage(requests[1])).toBeUndefined();

      expect((await uploadFrame(app, session.id, makeFrame("CLEARED"))).status).toBe(200);
      expect((await clearFrame(app, session.id)).status).toBe(200);
      await jsonRequest(app.app, `/api/chat/sessions/${session.id}/messages`, {
        method: "POST",
        body: { content: "Third turn" },
      });
      await waitForSnapshot(
        app,
        session.id,
        (snapshot) =>
          snapshot.activeTurn === null &&
          snapshot.messages.some(
            (message) => message.role === "assistant" && message.content === "Still no frame.",
          ),
      );
      expect(requests).toHaveLength(3);
      expect(lastUserImage(requests[2])).toBeUndefined();
    } finally {
      app.close();
    }
  });
});
