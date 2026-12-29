import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createTask,
  type LlmChatClient,
  type LlmClientFactory,
  type LlmStreamEvent,
  type LlmStreamInput,
  listAuditEvents,
} from "@ekatools/core";
import type {
  ChatEvent,
  ChatSessionDto,
  ChatSnapshot,
  ChatToolCallDto,
  SendChatMessageResponse,
} from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  cleanupDirs,
  createTestApp,
  jsonRequest,
  readHeaders,
  type TestApp,
  tempDir,
} from "./helpers";

afterEach(() => {
  cleanupDirs();
});

const SECRET = "server-secret-value-123";
const CHAT_ENV = {
  EKA_MODEL: "openai/gpt-4.1",
  OPENAI_API_KEY: "test-key",
  CUSTOM_SECRET: SECRET,
};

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

function toolCallStep(toolCall: {
  id: string;
  name: string;
  input: Record<string, unknown>;
}): LlmStreamEvent[] {
  return [
    { type: "tool-call", toolCall },
    {
      type: "finish",
      usage: { inputTokens: 10, outputTokens: 5 },
      finishReason: "tool-calls",
    },
  ];
}

function textStep(text: string): LlmStreamEvent[] {
  return [
    { type: "text-delta", delta: text },
    {
      type: "finish",
      usage: { inputTokens: 7, outputTokens: 3 },
      finishReason: "stop",
    },
  ];
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function gatedToolCallStep(
  gate: Promise<void>,
  toolCall: { id: string; name: string; input: Record<string, unknown> },
): ScriptStep {
  return () =>
    (async function* () {
      await gate;
      for (const event of toolCallStep(toolCall)) yield event;
    })();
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

function toolCallFromFrame(frame: SseFrame): ChatToolCallDto | undefined {
  if (frame.event !== "tool.call") return undefined;
  return (frame.data as Extract<ChatEvent, { type: "tool.call" }>).toolCall;
}

function toolResultFromFrame(frame: SseFrame): ChatToolCallDto | undefined {
  if (frame.event !== "tool.result") return undefined;
  return (frame.data as Extract<ChatEvent, { type: "tool.result" }>).toolCall;
}

function runGit(dir: string, args: string[]): string {
  const proc = Bun.spawnSync(["git", "-C", dir, ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${proc.stderr.toString()}`);
  }
  return proc.stdout.toString().trim();
}

function makeRepo(dir: string, message: string): void {
  runGit(dir, ["init", "-b", "main"]);
  runGit(dir, ["config", "user.email", "test@example.com"]);
  runGit(dir, ["config", "user.name", "Test User"]);
  writeFileSync(join(dir, "README.md"), "# test\n");
  runGit(dir, ["add", "."]);
  runGit(dir, ["-c", "commit.gpgsign=false", "commit", "-m", message]);
}

async function seedInspectionTask(app: TestApp): Promise<void> {
  const projectId = app.init?.project.id;
  if (!projectId) throw new Error("Missing project id");
  await createTask(app.handle.db, projectId, {
    id: "T-01",
    title: "Inspect repo",
    description: "Read commit history",
    acceptance: ["logs returned"],
    priority: 2,
    estimateRuns: 1,
    requirementIds: [],
    filesHint: [],
    dependsOn: [],
  });
}

describe("expanded tools in server chat runtime", () => {
  it("approves git_log and task_details with redaction, SSE events, and model tool messages", async () => {
    const dir = tempDir();
    makeRepo(dir, `initial ${SECRET}`);
    const requests: LlmStreamInput[] = [];
    const firstGate = deferred();
    const app = await createTestApp({
      projectRoot: dir,
      env: CHAT_ENV,
      llmFactory: scriptedFactory(
        [
          gatedToolCallStep(firstGate.promise, {
            id: "call_log",
            name: "git_log",
            input: { limit: 1 },
          }),
          toolCallStep({ id: "call_task", name: "task_details", input: { taskId: "T-01" } }),
          textStep("inspection complete"),
        ],
        requests,
      ),
    });
    try {
      await seedInspectionTask(app);
      const session = await createSession(app, app.init?.project.id);
      const post = await jsonRequest(app.app, `/api/chat/sessions/${session.id}/messages`, {
        method: "POST",
        body: { content: "Inspect the repository" },
      });
      expect(post.status).toBe(202);
      expect(((await post.json()) as SendChatMessageResponse).activeTurn).not.toBeNull();

      const sseResponse = await app.app.request(`/api/chat/sessions/${session.id}/events`, {
        headers: readHeaders(),
      });
      expect(sseResponse.status).toBe(200);
      const sse = sseReader(sseResponse);
      const firstFrame = await sse.nextFrame();
      expect(firstFrame.event).toBe("snapshot");
      expect((firstFrame.data as ChatSnapshot).toolCalls).toHaveLength(0);

      firstGate.resolve();
      let logCall: ChatToolCallDto | undefined;
      while (!logCall) {
        logCall = toolCallFromFrame(await sse.nextFrame());
      }
      expect(logCall.toolName).toBe("git_log");
      expect(logCall.scope).toBe("inside_project");
      expect(logCall.decision).toBe("pending");
      expect(logCall.resultText).toBeNull();
      expect(requests).toHaveLength(1);

      const beforeDecision = await getSnapshot(app, session.id);
      expect(pendingCall(beforeDecision)?.id).toBe(logCall.id);
      expect(pendingCall(beforeDecision)?.resultText).toBeNull();

      const approveLog = await jsonRequest(
        app.app,
        `/api/chat/sessions/${session.id}/tool-calls/${logCall.id}/decision`,
        { method: "POST", body: { decision: "approve" } },
      );
      expect(approveLog.status).toBe(200);

      let logResult: ChatToolCallDto | undefined;
      let taskCall: ChatToolCallDto | undefined;
      while (!taskCall) {
        const frame = await sse.nextFrame();
        logResult ??= toolResultFromFrame(frame);
        taskCall = toolCallFromFrame(frame);
      }
      expect(logResult?.id).toBe(logCall.id);
      expect(logResult?.status).toBe("succeeded");
      expect(logResult?.resultText).toContain("initial");
      expect(logResult?.resultText).toContain("[redacted]");
      expect(logResult?.resultText).not.toContain(SECRET);
      expect(taskCall.toolName).toBe("task_details");
      expect(taskCall.scope).toBe("inside_project");
      expect(taskCall.decision).toBe("pending");

      const betweenCalls = await getSnapshot(app, session.id);
      expect(betweenCalls.toolCalls.find((call) => call.id === logCall?.id)?.status).toBe(
        "succeeded",
      );
      expect(requests).toHaveLength(2);
      const logToolMessage = requests[1]?.messages.find((message) => message.role === "tool");
      expect(logToolMessage && "content" in logToolMessage ? logToolMessage.content : "").toContain(
        "[redacted]",
      );
      expect(
        logToolMessage && "content" in logToolMessage ? logToolMessage.content : "",
      ).not.toContain(SECRET);

      const approveTask = await jsonRequest(
        app.app,
        `/api/chat/sessions/${session.id}/tool-calls/${taskCall.id}/decision`,
        { method: "POST", body: { decision: "approve" } },
      );
      expect(approveTask.status).toBe(200);

      let taskResult: ChatToolCallDto | undefined;
      while (true) {
        const frame = await sse.nextFrame();
        taskResult ??= toolResultFromFrame(frame);
        if (frame.event === "turn.completed") break;
      }
      await sse.close();
      expect(taskResult?.id).toBe(taskCall.id);
      expect(taskResult?.status).toBe("succeeded");
      expect(taskResult?.resultText).toContain('"id": "T-01"');
      expect(taskResult?.resultText).toContain('"title": "Inspect repo"');

      const finalSnapshot = await getSnapshot(app, session.id);
      expect(finalSnapshot.activeTurn).toBeNull();
      const assistant = finalSnapshot.messages.find((message) => message.role === "assistant");
      expect(assistant?.status).toBe("complete");
      expect(assistant?.content).toBe("inspection complete");

      expect(requests).toHaveLength(3);
      const taskToolMessage = requests[2]?.messages
        .filter((message) => message.role === "tool")
        .at(-1);
      expect(
        taskToolMessage && "content" in taskToolMessage ? taskToolMessage.content : "",
      ).toContain("T-01");

      const audits = (await listAuditEvents(app.handle.db, app.init?.project.id ?? "")).filter(
        (event) => event.type.startsWith("chat.tool."),
      );
      expect(audits.map((event) => event.type)).toEqual([
        "chat.tool.approved",
        "chat.tool.executed",
        "chat.tool.approved",
        "chat.tool.executed",
      ]);
      const serializedAudits = JSON.stringify(audits);
      expect(serializedAudits).not.toContain(SECRET);
      expect(serializedAudits).not.toContain("Inspect repo");
      expect(serializedAudits).not.toContain("initial");
    } finally {
      app.close();
    }
  });

  it("denies git_log without executing or exposing output to the model", async () => {
    const dir = tempDir();
    makeRepo(dir, `denied commit ${SECRET}`);
    const requests: LlmStreamInput[] = [];
    const app = await createTestApp({
      projectRoot: dir,
      env: CHAT_ENV,
      llmFactory: scriptedFactory(
        [
          toolCallStep({ id: "call_denied", name: "git_log", input: { limit: 5 } }),
          textStep("denial acknowledged"),
        ],
        requests,
      ),
    });
    try {
      const session = await createSession(app, app.init?.project.id);
      const post = await jsonRequest(app.app, `/api/chat/sessions/${session.id}/messages`, {
        method: "POST",
        body: { content: "Show log" },
      });
      expect(post.status).toBe(202);
      const pendingSnapshot = await waitForSnapshot(app, session.id, (value) =>
        Boolean(pendingCall(value)),
      );
      const call = pendingCall(pendingSnapshot);
      if (!call) throw new Error("Missing pending call");
      expect(call.toolName).toBe("git_log");
      expect(requests).toHaveLength(1);

      const sseResponse = await app.app.request(`/api/chat/sessions/${session.id}/events`, {
        headers: readHeaders(),
      });
      const sse = sseReader(sseResponse);
      expect((await sse.nextFrame()).event).toBe("snapshot");

      const deny = await jsonRequest(
        app.app,
        `/api/chat/sessions/${session.id}/tool-calls/${call.id}/decision`,
        { method: "POST", body: { decision: "deny" } },
      );
      expect(deny.status).toBe(200);

      const frames: SseFrame[] = [];
      while (true) {
        const frame = await sse.nextFrame();
        frames.push(frame);
        if (frame.event === "turn.completed") break;
      }
      await sse.close();
      expect(frames.some((frame) => frame.event === "tool.denied")).toBe(true);
      expect(frames.some((frame) => frame.event === "tool.started")).toBe(false);
      expect(frames.some((frame) => frame.event === "tool.result")).toBe(false);

      const finalSnapshot = await getSnapshot(app, session.id);
      expect(finalSnapshot.activeTurn).toBeNull();
      const deniedCall = finalSnapshot.toolCalls.find((row) => row.id === call.id);
      expect(deniedCall?.decision).toBe("denied");
      expect(deniedCall?.status).toBe("denied");
      expect(deniedCall?.errorText).toBe("Denied by user.");
      expect(deniedCall?.resultText).toBeNull();

      expect(requests).toHaveLength(2);
      const toolMessage = requests[1]?.messages.find((message) => message.role === "tool");
      const content = toolMessage && "content" in toolMessage ? toolMessage.content : "";
      expect(content).toContain("Denied by user.");
      expect(content).not.toContain(SECRET);
      expect(content).not.toContain("denied commit");

      const audits = (await listAuditEvents(app.handle.db, app.init?.project.id ?? "")).filter(
        (event) => event.type === "chat.tool.denied",
      );
      expect(audits).toHaveLength(1);
      expect(JSON.stringify(audits)).not.toContain(SECRET);
    } finally {
      app.close();
    }
  });

  it("rejects git_log in a workspace chat before running git", async () => {
    const dir = tempDir();
    makeRepo(dir, "workspace secret commit");
    const requests: LlmStreamInput[] = [];
    const app = await createTestApp({
      projectRoot: dir,
      init: false,
      env: CHAT_ENV,
      llmFactory: scriptedFactory(
        [
          toolCallStep({ id: "call_workspace", name: "git_log", input: {} }),
          textStep("workspace handled"),
        ],
        requests,
      ),
    });
    try {
      const session = await createSession(app);
      expect(session.projectId).toBeNull();
      const post = await jsonRequest(app.app, `/api/chat/sessions/${session.id}/messages`, {
        method: "POST",
        body: { content: "Show git log" },
      });
      expect(post.status).toBe(202);

      const finalSnapshot = await waitForSnapshot(
        app,
        session.id,
        (value) =>
          value.activeTurn === null &&
          value.messages.some(
            (message) => message.role === "assistant" && message.status === "complete",
          ),
      );
      const assistant = finalSnapshot.messages.find(
        (message) => message.role === "assistant" && message.status === "complete",
      );
      expect(assistant?.content).toBe("workspace handled");

      expect(finalSnapshot.toolCalls).toHaveLength(1);
      const rejected = finalSnapshot.toolCalls[0];
      expect(rejected?.toolName).toBe("git_log");
      expect(rejected?.decision).toBe("denied");
      expect(rejected?.status).toBe("denied");
      expect(rejected?.scope).toBe("outside_project");
      expect(rejected?.errorText).toContain("project-scoped chat");
      expect(rejected?.resultText).toBeNull();

      expect(requests).toHaveLength(2);
      const toolMessage = requests[1]?.messages.find((message) => message.role === "tool");
      const content = toolMessage && "content" in toolMessage ? toolMessage.content : "";
      expect(content).toContain("project-scoped chat");
      expect(content).not.toContain("workspace secret commit");
    } finally {
      app.close();
    }
  });
});
