import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChatEvent, ChatMessageDto, ChatSessionDto, ChatToolCallDto } from "@ekatools/shared";
import { defaultProjectConfig } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { CHAT_MAX_MODEL_STEPS } from "../../src/chat/constants";
import {
  buildChatLlmMessages,
  CHAT_SYSTEM_PROMPT,
  type ChatTurnAuditEvent,
  runChatTurn,
} from "../../src/chat/runner";
import type { ChatToolRuntimeContext } from "../../src/chat/tool-broker";
import { createDb, type DbHandle } from "../../src/db/client";
import { runMigrations } from "../../src/db/migrations";
import {
  createChatMessage,
  createChatSession,
  createChatToolCall,
  getChatToolCall,
  listChatMessages,
  listChatToolCalls,
  updateChatMessage,
} from "../../src/db/repositories/chat";
import { insertProject } from "../../src/db/repositories/projects";
import type {
  LlmChatClient,
  LlmStreamEvent,
  LlmStreamInput,
  LlmTextResult,
} from "../../src/llm/types";
import { makeTempDir, removeDir } from "../helpers";

const tempDirs: string[] = [];
const handles: DbHandle[] = [];
const FIXED_NOW = "2026-01-01T00:00:00.000Z";

function openFresh(): { handle: DbHandle; root: string } {
  const dir = makeTempDir("ekatools-chat-runner-");
  tempDirs.push(dir);
  const root = join(dir, "project");
  mkdirSync(root, { recursive: true });
  const handle = createDb(join(dir, "state.db"));
  handles.push(handle);
  runMigrations(handle.raw);
  return { handle, root };
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of tempDirs.splice(0)) removeDir(dir);
});

class ScriptedLlm implements LlmChatClient {
  readonly inputs: LlmStreamInput[] = [];

  constructor(private readonly steps: LlmStreamEvent[][]) {}

  async generateText(): Promise<LlmTextResult> {
    throw new Error("generateText is not used in chat runner tests");
  }

  async *streamChat(input: LlmStreamInput): AsyncIterable<LlmStreamEvent> {
    this.inputs.push(input);
    const step = this.steps[this.inputs.length - 1] ?? [];
    for (const event of step) yield event;
  }
}

class RepeatingToolLlm implements LlmChatClient {
  readonly inputs: LlmStreamInput[] = [];

  constructor(
    private readonly toolCall: { id: string; name: string; input: Record<string, unknown> },
  ) {}

  async generateText(): Promise<LlmTextResult> {
    throw new Error("generateText is not used in chat runner tests");
  }

  async *streamChat(input: LlmStreamInput): AsyncIterable<LlmStreamEvent> {
    this.inputs.push(input);
    yield { type: "tool-call", toolCall: this.toolCall };
    yield {
      type: "finish",
      usage: { inputTokens: 1, outputTokens: 1 },
      finishReason: "tool-calls",
    };
  }
}

class FailingLlm implements LlmChatClient {
  constructor(private readonly message: string) {}

  async generateText(): Promise<LlmTextResult> {
    throw new Error("generateText is not used in chat runner tests");
  }

  streamChat(): AsyncIterable<LlmStreamEvent> {
    const message = this.message;
    return {
      [Symbol.asyncIterator]() {
        return { next: () => Promise.reject(new Error(message)) };
      },
    };
  }
}

interface TurnFixture {
  handle: DbHandle;
  root: string;
  session: ChatSessionDto;
  user: ChatMessageDto;
  assistant: ChatMessageDto;
  routeContext: ChatToolRuntimeContext;
}

async function createTurnFixture(): Promise<TurnFixture> {
  const { handle, root } = openFresh();
  await insertProject(handle.db, {
    id: "prj_test",
    name: "Test project",
    rootPath: root,
    baseBranch: "main",
    outputLanguage: "en",
    agentDefault: "builtin",
    modelDefault: null,
    budgetTokens: 200000,
    autoApprove: false,
  });
  const session = await createChatSession(handle.db, {
    projectId: "prj_test",
    title: "Chat",
    now: "2026-01-01T00:00:00.000Z",
  });
  const user = await createChatMessage(handle.db, {
    sessionId: session.id,
    role: "user",
    content: "Hello",
    now: "2026-01-01T00:00:01.000Z",
  });
  const assistant = await createChatMessage(handle.db, {
    sessionId: session.id,
    role: "assistant",
    content: "",
    status: "streaming",
    now: "2026-01-01T00:00:02.000Z",
  });
  const routeContext: ChatToolRuntimeContext = {
    projectRoot: root,
    homeDir: root,
    policy: defaultProjectConfig({ id: "prj_test", name: "Test" }).policy,
  };
  return { handle, root, session, user, assistant, routeContext };
}

interface RunHarnessOptions {
  requestToolDecision?: (input: {
    toolCall: ChatToolCallDto;
    signal: AbortSignal;
  }) => Promise<"approve" | "deny">;
  toolContext?: Partial<ChatToolRuntimeContext>;
  executeTool?: Parameters<typeof runChatTurn>[0]["executeTool"];
  signal?: AbortSignal;
}

function createHarness(fixture: TurnFixture, llm: LlmChatClient, options: RunHarnessOptions = {}) {
  const controller = new AbortController();
  const events: ChatEvent[] = [];
  const audits: ChatTurnAuditEvent[] = [];
  const decisions: Array<{ toolCallId: string; toolName: string; decision: "approve" | "deny" }> =
    [];
  const signal = options.signal ?? controller.signal;
  const input = {
    db: fixture.handle.db,
    session: fixture.session,
    userMessage: fixture.user,
    assistantMessage: fixture.assistant,
    llm,
    toolContext: { ...fixture.routeContext, ...options.toolContext },
    signal,
    now: () => FIXED_NOW,
    emit: (event: ChatEvent) => {
      events.push(event);
    },
    audit: (event: ChatTurnAuditEvent) => {
      audits.push(event);
    },
    requestToolDecision:
      options.requestToolDecision ??
      (async ({ toolCall }: { toolCall: ChatToolCallDto; signal: AbortSignal }) => {
        const decision = "approve" as const;
        decisions.push({ toolCallId: toolCall.id, toolName: toolCall.toolName, decision });
        return decision;
      }),
    ...(options.executeTool ? { executeTool: options.executeTool } : {}),
  };
  return { input, events, audits, decisions, controller, signal };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error("Timed out waiting for condition");
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("runChatTurn", () => {
  it("streams thinking and text, persists the completed message and usage, and emits terminal events", async () => {
    const fixture = await createTurnFixture();
    const llm = new ScriptedLlm([
      [
        { type: "thinking-delta", delta: "Plan " },
        { type: "thinking-delta", delta: "it" },
        { type: "text-delta", delta: "Hello " },
        { type: "text-delta", delta: "world" },
        { type: "finish", usage: { inputTokens: 12, outputTokens: 7 }, finishReason: "stop" },
      ],
    ]);
    const harness = createHarness(fixture, llm);

    const result = await runChatTurn(harness.input);

    expect(result.status).toBe("completed");
    expect(result.usage).toEqual({ inputTokens: 12, outputTokens: 7 });
    expect(result.message).toMatchObject({
      id: fixture.assistant.id,
      content: "Hello world",
      thinking: "Plan it",
      status: "complete",
      usage: { inputTokens: 12, outputTokens: 7 },
    });
    expect(llm.inputs[0]?.system).toBe(CHAT_SYSTEM_PROMPT);
    expect(llm.inputs[0]?.tools.map((tool) => tool.name)).toEqual([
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
    expect(llm.inputs[0]?.messages).toEqual([{ role: "user", content: "Hello" }]);

    const stored = (await listChatMessages(fixture.handle.db, fixture.session.id)).find(
      (message) => message.id === fixture.assistant.id,
    );
    expect(stored).toMatchObject({
      content: "Hello world",
      thinking: "Plan it",
      status: "complete",
      usage: { inputTokens: 12, outputTokens: 7 },
    });

    const types = harness.events.map((event) => event.type);
    expect(types).toEqual([
      "thinking.delta",
      "thinking.delta",
      "text.delta",
      "text.delta",
      "message.completed",
      "turn.completed",
    ]);
    const deltas = harness.events.filter((event) => event.type === "text.delta");
    expect(deltas.map((event) => event.delta)).toEqual(["Hello ", "world"]);
    const last = harness.events[harness.events.length - 1];
    expect(last).toMatchObject({
      type: "turn.completed",
      sessionId: fixture.session.id,
      messageId: fixture.assistant.id,
    });
  });

  it("persists a pending tool call before approval with immutable arguments and executes it once approved", async () => {
    const fixture = await createTurnFixture();
    const llm = new ScriptedLlm([
      [
        {
          type: "tool-call",
          toolCall: {
            id: "call_1",
            name: "write_file",
            input: { path: "note.txt", content: "hello" },
          },
        },
        { type: "finish", usage: { inputTokens: 5, outputTokens: 3 }, finishReason: "tool-calls" },
      ],
      [
        { type: "text-delta", delta: "Done" },
        { type: "finish", usage: { inputTokens: 2, outputTokens: 1 }, finishReason: "stop" },
      ],
    ]);
    let checkedBeforeApproval = false;
    const harness = createHarness(fixture, llm, {
      requestToolDecision: async ({ toolCall, signal }) => {
        expect(signal).toBeInstanceOf(AbortSignal);
        expect(toolCall.toolName).toBe("write_file");
        expect(toolCall.decision).toBe("pending");
        expect(toolCall.status).toBe("pending");
        expect(toolCall.scope).toBe("inside_project");
        expect(existsSync(join(fixture.root, "note.txt"))).toBe(false);
        checkedBeforeApproval = true;
        return "approve";
      },
    });

    const result = await runChatTurn(harness.input);

    expect(checkedBeforeApproval).toBe(true);
    expect(result.status).toBe("completed");
    expect(result.message).toMatchObject({ content: "Done", status: "complete" });
    expect(result.usage).toEqual({ inputTokens: 7, outputTokens: 4 });
    expect(readFileSync(join(fixture.root, "note.txt"), "utf8")).toBe("hello");

    const toolCalls = await listChatToolCalls(fixture.handle.db, fixture.session.id);
    expect(toolCalls).toHaveLength(1);
    expect(toolCalls[0]).toMatchObject({
      toolName: "write_file",
      decision: "approved",
      status: "succeeded",
      errorText: null,
    });
    expect(toolCalls[0]?.resultText).toContain("Wrote");

    const types = harness.events.map((event) => event.type);
    expect(types).toContain("tool.call");
    expect(types).toContain("tool.started");
    expect(types).toContain("tool.result");
    expect(types.filter((type) => type === "tool.call")).toHaveLength(1);
    const toolCallEvent = harness.events.find((event) => event.type === "tool.call");
    expect(toolCallEvent?.type === "tool.call" ? toolCallEvent.toolCall.decision : null).toBe(
      "pending",
    );

    expect(harness.audits.map((audit) => audit.type)).toEqual([
      "chat.tool.approved",
      "chat.tool.executed",
    ]);
    const secondRequest = llm.inputs[1];
    const assistantToolMessage = secondRequest?.messages.find(
      (message) =>
        message.role === "assistant" && message.toolCalls && message.toolCalls.length > 0,
    );
    expect(
      assistantToolMessage?.role === "assistant" ? assistantToolMessage.toolCalls?.[0] : null,
    ).toEqual({
      id: "call_1",
      name: "write_file",
      input: { path: "note.txt", content: "hello" },
    });
    const toolResultMessage = secondRequest?.messages.find((message) => message.role === "tool");
    expect(toolResultMessage?.role === "tool" ? toolResultMessage.content : null).toContain(
      "Wrote",
    );
  });

  it("records denials, emits tool.denied without tool.result, and sends the denial to the model", async () => {
    const fixture = await createTurnFixture();
    const llm = new ScriptedLlm([
      [
        {
          type: "tool-call",
          toolCall: {
            id: "call_deny",
            name: "write_file",
            input: { path: "blocked.txt", content: "no" },
          },
        },
        { type: "finish", usage: { inputTokens: 1, outputTokens: 1 }, finishReason: "tool-calls" },
      ],
      [
        { type: "text-delta", delta: "Okay, not writing" },
        { type: "finish", usage: { inputTokens: 1, outputTokens: 1 }, finishReason: "stop" },
      ],
    ]);
    const harness = createHarness(fixture, llm, {
      requestToolDecision: async () => "deny",
    });

    const result = await runChatTurn(harness.input);

    expect(result.status).toBe("completed");
    expect(existsSync(join(fixture.root, "blocked.txt"))).toBe(false);
    const toolCalls = await listChatToolCalls(fixture.handle.db, fixture.session.id);
    expect(toolCalls[0]).toMatchObject({
      decision: "denied",
      status: "denied",
      errorText: "Denied by user.",
    });
    const types = harness.events.map((event) => event.type);
    expect(types).toContain("tool.denied");
    expect(types).not.toContain("tool.result");
    expect(types).not.toContain("tool.started");
    expect(harness.audits.map((audit) => audit.type)).toEqual(["chat.tool.denied"]);
    const secondRequest = llm.inputs[1];
    const toolMessage = secondRequest?.messages.find((message) => message.role === "tool");
    expect(toolMessage?.role === "tool" ? toolMessage.content : null).toBe("Denied by user.");
  });

  it("uses the persisted original arguments even if the approval callback mutates the pending tool call", async () => {
    const fixture = await createTurnFixture();
    const llm = new ScriptedLlm([
      [
        {
          type: "tool-call",
          toolCall: {
            id: "call_immutable",
            name: "write_file",
            input: { path: "safe.txt", content: "original" },
          },
        },
        { type: "finish", usage: { inputTokens: 1, outputTokens: 1 }, finishReason: "tool-calls" },
      ],
      [
        { type: "text-delta", delta: "Written" },
        { type: "finish", usage: { inputTokens: 1, outputTokens: 1 }, finishReason: "stop" },
      ],
    ]);
    const harness = createHarness(fixture, llm, {
      requestToolDecision: async ({ toolCall }) => {
        toolCall.input.content = "mutated";
        toolCall.input.path = "evil.txt";
        return "approve";
      },
    });

    const result = await runChatTurn(harness.input);

    expect(result.status).toBe("completed");
    expect(readFileSync(join(fixture.root, "safe.txt"), "utf8")).toBe("original");
    expect(existsSync(join(fixture.root, "evil.txt"))).toBe(false);
    const toolCall = (await listChatToolCalls(fixture.handle.db, fixture.session.id))[0];
    expect(toolCall?.input).toEqual({ path: "safe.txt", content: "original" });
  });

  it("hard-denies policy commands without requesting approval", async () => {
    const fixture = await createTurnFixture();
    const llm = new ScriptedLlm([
      [
        {
          type: "tool-call",
          toolCall: { id: "call_sudo", name: "run_command", input: { command: "sudo ls" } },
        },
        { type: "finish", usage: { inputTokens: 1, outputTokens: 1 }, finishReason: "tool-calls" },
      ],
      [
        { type: "text-delta", delta: "Blocked" },
        { type: "finish", usage: { inputTokens: 1, outputTokens: 1 }, finishReason: "stop" },
      ],
    ]);
    const harness = createHarness(fixture, llm, {
      requestToolDecision: async () => {
        throw new Error("approval must not be requested for hard-denied commands");
      },
    });

    const result = await runChatTurn(harness.input);

    expect(result.status).toBe("completed");
    const toolCalls = await listChatToolCalls(fixture.handle.db, fixture.session.id);
    expect(toolCalls).toHaveLength(1);
    expect(toolCalls[0]).toMatchObject({
      toolName: "run_command",
      decision: "denied",
      status: "denied",
    });
    expect(toolCalls[0]?.errorText).toBeTruthy();
    expect(toolCalls[0]?.errorText).not.toBe("Denied by user.");
    const types = harness.events.map((event) => event.type);
    expect(types).toContain("tool.denied");
    expect(types).not.toContain("tool.call");
    expect(types).not.toContain("tool.result");
    expect(harness.audits.map((audit) => audit.type)).toEqual(["chat.tool.denied"]);
    const secondRequest = llm.inputs[1];
    const toolMessage = secondRequest?.messages.find((message) => message.role === "tool");
    expect(toolMessage?.role === "tool" ? toolMessage.content : null).toBe(toolCalls[0]?.errorText);
  });

  it("runs multiple tool calls sequentially and returns results in order", async () => {
    const fixture = await createTurnFixture();
    const llm = new ScriptedLlm([
      [
        {
          type: "tool-call",
          toolCall: { id: "call_a", name: "write_file", input: { path: "a.txt", content: "A" } },
        },
        {
          type: "tool-call",
          toolCall: { id: "call_b", name: "write_file", input: { path: "b.txt", content: "B" } },
        },
        { type: "finish", usage: { inputTokens: 1, outputTokens: 1 }, finishReason: "tool-calls" },
      ],
      [
        { type: "text-delta", delta: "Both done" },
        { type: "finish", usage: { inputTokens: 1, outputTokens: 1 }, finishReason: "stop" },
      ],
    ]);
    const decisionCalls: string[] = [];
    const harness = createHarness(fixture, llm, {
      requestToolDecision: async ({ toolCall }) => {
        const index = decisionCalls.length;
        decisionCalls.push(String(toolCall.input.path));
        if (index === 0) {
          expect(existsSync(join(fixture.root, "a.txt"))).toBe(false);
          expect(existsSync(join(fixture.root, "b.txt"))).toBe(false);
          expect((await listChatToolCalls(fixture.handle.db, fixture.session.id)).length).toBe(1);
        } else {
          expect(existsSync(join(fixture.root, "a.txt"))).toBe(true);
          expect(existsSync(join(fixture.root, "b.txt"))).toBe(false);
          const rows = await listChatToolCalls(fixture.handle.db, fixture.session.id);
          expect(rows.map((row) => row.status)).toEqual(["succeeded", "pending"]);
        }
        return "approve";
      },
    });

    const result = await runChatTurn(harness.input);

    expect(result.status).toBe("completed");
    expect(decisionCalls).toEqual(["a.txt", "b.txt"]);
    expect(readFileSync(join(fixture.root, "a.txt"), "utf8")).toBe("A");
    expect(readFileSync(join(fixture.root, "b.txt"), "utf8")).toBe("B");

    const toolEvents = harness.events
      .filter((event) => ["tool.call", "tool.started", "tool.result"].includes(event.type))
      .map((event) => event.type);
    expect(toolEvents).toEqual([
      "tool.call",
      "tool.started",
      "tool.result",
      "tool.call",
      "tool.started",
      "tool.result",
    ]);
    expect(harness.audits.map((audit) => audit.type)).toEqual([
      "chat.tool.approved",
      "chat.tool.executed",
      "chat.tool.approved",
      "chat.tool.executed",
    ]);
    const secondRequest = llm.inputs[1];
    const toolMessages = secondRequest?.messages.filter((message) => message.role === "tool") ?? [];
    expect(toolMessages).toHaveLength(2);
    expect(toolMessages[0]?.role === "tool" ? toolMessages[0].toolCallId : null).toBe("call_a");
    expect(toolMessages[1]?.role === "tool" ? toolMessages[1].toolCallId : null).toBe("call_b");
    const assistantMessage = secondRequest?.messages.find(
      (message) => message.role === "assistant" && message.toolCalls?.length === 2,
    );
    expect(
      assistantMessage?.role === "assistant" ? assistantMessage.toolCalls?.map((c) => c.id) : [],
    ).toEqual(["call_a", "call_b"]);
  });

  it("records failed approved tools, emits tool.result, and sends the error to the model", async () => {
    const fixture = await createTurnFixture();
    const llm = new ScriptedLlm([
      [
        {
          type: "tool-call",
          toolCall: { id: "call_missing", name: "read_file", input: { path: "missing.txt" } },
        },
        { type: "finish", usage: { inputTokens: 1, outputTokens: 1 }, finishReason: "tool-calls" },
      ],
      [
        { type: "text-delta", delta: "Failed" },
        { type: "finish", usage: { inputTokens: 1, outputTokens: 1 }, finishReason: "stop" },
      ],
    ]);
    const harness = createHarness(fixture, llm);

    const result = await runChatTurn(harness.input);

    expect(result.status).toBe("completed");
    const toolCall = (await listChatToolCalls(fixture.handle.db, fixture.session.id))[0];
    expect(toolCall).toMatchObject({ decision: "approved", status: "failed" });
    expect(toolCall?.errorText).toBeTruthy();
    const types = harness.events.map((event) => event.type);
    expect(types).toContain("tool.result");
    expect(types).not.toContain("tool.denied");
    expect(harness.audits.map((audit) => audit.type)).toEqual([
      "chat.tool.approved",
      "chat.tool.failed",
    ]);
    const secondRequest = llm.inputs[1];
    const toolMessage = secondRequest?.messages.find((message) => message.role === "tool");
    expect(toolMessage?.role === "tool" ? toolMessage.content : null).toBe(toolCall?.errorText);
  });

  it("cancels while waiting for approval and marks pending tool calls cancelled", async () => {
    const fixture = await createTurnFixture();
    const llm = new ScriptedLlm([
      [
        {
          type: "tool-call",
          toolCall: {
            id: "call_wait",
            name: "write_file",
            input: { path: "wait.txt", content: "x" },
          },
        },
        { type: "finish", usage: { inputTokens: 1, outputTokens: 1 }, finishReason: "tool-calls" },
      ],
    ]);
    let decisionStarted = false;
    const harness = createHarness(fixture, llm, {
      requestToolDecision: () => {
        decisionStarted = true;
        return new Promise(() => {});
      },
    });

    const promise = runChatTurn(harness.input);
    await waitFor(() => decisionStarted);
    harness.controller.abort();
    const result = await promise;

    expect(result.status).toBe("cancelled");
    expect(result.message.status).toBe("cancelled");
    expect(existsSync(join(fixture.root, "wait.txt"))).toBe(false);
    const toolCall = (await listChatToolCalls(fixture.handle.db, fixture.session.id))[0];
    expect(toolCall?.status).toBe("cancelled");
    expect(toolCall?.finishedAt).toBe(FIXED_NOW);
    const types = harness.events.map((event) => event.type);
    expect(types).toContain("message.completed");
    expect(types).toContain("turn.cancelled");
    expect(types).not.toContain("turn.completed");
    expect(types).not.toContain("turn.failed");
  });

  it("cancels a running command promptly and marks the tool call cancelled", async () => {
    const fixture = await createTurnFixture();
    const llm = new ScriptedLlm([
      [
        {
          type: "tool-call",
          toolCall: {
            id: "call_sleep",
            name: "run_command",
            input: { command: "sleep 5", timeout: 10 },
          },
        },
        { type: "finish", usage: { inputTokens: 1, outputTokens: 1 }, finishReason: "tool-calls" },
      ],
    ]);
    const harness = createHarness(fixture, llm);

    const promise = runChatTurn(harness.input);
    await waitFor(() => harness.events.some((event) => event.type === "tool.started"));
    const startedAt = Date.now();
    harness.controller.abort();
    const result = await promise;
    const elapsed = Date.now() - startedAt;

    expect(result.status).toBe("cancelled");
    expect(elapsed).toBeLessThan(2000);
    expect(result.message.status).toBe("cancelled");
    const toolCall = (await listChatToolCalls(fixture.handle.db, fixture.session.id))[0];
    expect(toolCall?.status).toBe("cancelled");
    expect(toolCall?.finishedAt).toBe(FIXED_NOW);
    const types = harness.events.map((event) => event.type);
    expect(types).toContain("turn.cancelled");
    expect(types).not.toContain("turn.failed");
    expect(types).not.toContain("turn.completed");
  });

  it("stops at the model step cap and fails the turn", async () => {
    const fixture = await createTurnFixture();
    writeFileSync(join(fixture.root, "existing.txt"), "hi", "utf8");
    const llm = new RepeatingToolLlm({
      id: "call_repeat",
      name: "read_file",
      input: { path: "existing.txt" },
    });
    const harness = createHarness(fixture, llm);
    let approvals = 0;
    harness.input.requestToolDecision = async () => {
      approvals += 1;
      return "approve";
    };

    const result = await runChatTurn(harness.input);

    expect(result.status).toBe("failed");
    expect(result.message.status).toBe("error");
    expect(llm.inputs).toHaveLength(CHAT_MAX_MODEL_STEPS);
    expect(approvals).toBe(CHAT_MAX_MODEL_STEPS);
    const failedEvent = harness.events.find((event) => event.type === "turn.failed");
    expect(failedEvent).toBeDefined();
    expect(harness.events.map((event) => event.type)).not.toContain("turn.completed");
  });

  it("redacts secrets from failure errors and persisted error messages", async () => {
    const fixture = await createTurnFixture();
    const llm = new FailingLlm("Provider failed with key SUPER_SECRET");
    const harness = createHarness(fixture, llm, {
      toolContext: { knownSecrets: ["SUPER_SECRET"] },
    });

    const result = await runChatTurn(harness.input);

    expect(result.status).toBe("failed");
    expect(result.message.status).toBe("error");
    expect(result.message.content).not.toContain("SUPER_SECRET");
    const failedEvent = harness.events.find((event) => event.type === "turn.failed");
    expect(failedEvent?.type === "turn.failed" ? failedEvent.error : "").not.toContain(
      "SUPER_SECRET",
    );
    const stored = (await listChatMessages(fixture.handle.db, fixture.session.id)).find(
      (message) => message.id === fixture.assistant.id,
    );
    expect(stored?.status).toBe("error");
    expect(stored?.content).not.toContain("SUPER_SECRET");
  });

  it("preserves accumulated text and marks cancelled messages visibly", async () => {
    const fixture = await createTurnFixture();
    const llm: LlmChatClient = {
      async generateText() {
        throw new Error("unused");
      },
      async *streamChat(_input: LlmStreamInput): AsyncIterable<LlmStreamEvent> {
        yield { type: "text-delta", delta: "Partial" };
        yield { type: "finish", usage: { inputTokens: 3, outputTokens: 2 }, finishReason: "stop" };
      },
    };
    const harness = createHarness(fixture, llm);
    // Abort after the stream but before completion by using a finish hook via emit.
    const baseEmit = harness.input.emit;
    harness.input.emit = (event: ChatEvent) => {
      baseEmit(event);
      if (event.type === "text.delta") harness.controller.abort();
    };

    const result = await runChatTurn(harness.input);

    expect(result.status).toBe("cancelled");
    expect(result.message.content).toBe("Partial");
    expect(result.message.status).toBe("cancelled");
  });
});

describe("buildChatLlmMessages", () => {
  const sessionId = "chs_test";
  const base = {
    sessionId,
    thinking: null,
    usage: null,
    createdAt: FIXED_NOW,
    updatedAt: FIXED_NOW,
  };

  function message(
    id: string,
    role: "user" | "assistant",
    content: string,
    status: ChatMessageDto["status"] = role === "user" ? "complete" : "complete",
  ): ChatMessageDto {
    return { ...base, id, role, content, status };
  }

  function toolCall(
    id: string,
    messageId: string,
    patch: Partial<ChatToolCallDto> = {},
  ): ChatToolCallDto {
    return {
      id,
      sessionId,
      messageId,
      toolName: "read_file",
      input: { path: "file.txt" },
      scope: "inside_project",
      riskWarning: null,
      decision: "approved",
      status: "succeeded",
      resultText: "file body",
      errorText: null,
      createdAt: FIXED_NOW,
      decidedAt: FIXED_NOW,
      finishedAt: FIXED_NOW,
      ...patch,
    };
  }

  it("maps history with resolved tool calls/results and excludes pending or streaming entries", () => {
    const messages: ChatMessageDto[] = [
      message("m1", "user", "first"),
      message("m2", "assistant", "answer"),
      message("m3", "assistant", ""),
      message("m4", "assistant", ""),
      message("m5", "assistant", ""),
      message("m6", "assistant", "partial", "streaming"),
      message("m7", "assistant", "failed", "error"),
      message("m8", "assistant", "cancelled", "cancelled"),
    ];
    const toolCalls: ChatToolCallDto[] = [
      toolCall("tc1", "m3"),
      toolCall("tc2", "m4", {
        toolName: "run_command",
        input: { command: "sudo ls" },
        decision: "denied",
        status: "denied",
        resultText: null,
        errorText: "Hard denied by policy",
      }),
      toolCall("tc3", "m5", {
        decision: "pending",
        status: "pending",
        resultText: null,
        decidedAt: null,
        finishedAt: null,
      }),
      toolCall("tc4", "m4", {
        toolName: "read_file",
        decision: "approved",
        status: "failed",
        resultText: "",
        errorText: "File does not exist",
      }),
    ];

    const result = buildChatLlmMessages({ messages, toolCalls });

    expect(result).toEqual([
      { role: "user", content: "first" },
      { role: "assistant", content: "answer" },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "tc1", name: "read_file", input: { path: "file.txt" } }],
      },
      { role: "tool", toolCallId: "tc1", toolName: "read_file", content: "file body" },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          { id: "tc2", name: "run_command", input: { command: "sudo ls" } },
          { id: "tc4", name: "read_file", input: { path: "file.txt" } },
        ],
      },
      {
        role: "tool",
        toolCallId: "tc2",
        toolName: "run_command",
        content: "Hard denied by policy",
      },
      { role: "tool", toolCallId: "tc4", toolName: "read_file", content: "File does not exist" },
    ]);
  });

  it("caps history to the latest context window messages", () => {
    const messages: ChatMessageDto[] = [];
    for (let index = 0; index < 45; index += 1) {
      messages.push(message(`u${index}`, "user", `question ${index}`));
      messages.push(message(`a${index}`, "assistant", `answer ${index}`));
    }

    const result = buildChatLlmMessages({ messages, toolCalls: [] });

    expect(result).toHaveLength(40);
    expect(result[0]).toEqual({ role: "user", content: "question 25" });
    expect(result[result.length - 1]).toEqual({ role: "assistant", content: "answer 44" });
  });

  it("excludes unresolved tool calls and keeps tool results ordered", () => {
    const messages: ChatMessageDto[] = [
      message("m1", "user", "go"),
      message("m2", "assistant", ""),
      message("m3", "assistant", "done"),
    ];
    const toolCalls: ChatToolCallDto[] = [
      toolCall("tc_running", "m2", { status: "running", decision: "approved", resultText: null }),
      toolCall("tc_cancelled", "m2", {
        status: "cancelled",
        decision: "approved",
        resultText: null,
      }),
    ];

    const result = buildChatLlmMessages({ messages, toolCalls });

    expect(result).toEqual([
      { role: "user", content: "go" },
      { role: "assistant", content: "done" },
    ]);
  });

  it("supports constructing messages from persisted rows", async () => {
    const fixture = await createTurnFixture();
    const assistantTwo = await createChatMessage(fixture.handle.db, {
      sessionId: fixture.session.id,
      role: "assistant",
      content: "Done",
      status: "complete",
      now: "2026-01-01T00:00:03.000Z",
    });
    const tool = await createChatToolCall(fixture.handle.db, {
      sessionId: fixture.session.id,
      messageId: assistantTwo.id,
      toolName: "list_dir",
      input: { path: "." },
      scope: "inside_project",
      now: "2026-01-01T00:00:04.000Z",
    });
    await fixture.handle.db
      .updateTable("chatToolCalls")
      .set({ decision: "denied", status: "denied", errorText: "Denied by user." })
      .where("id", "=", tool.id)
      .execute();
    await updateChatMessage(fixture.handle.db, fixture.assistant.id, { status: "complete" });

    const messages = await listChatMessages(fixture.handle.db, fixture.session.id);
    const toolCalls = await listChatToolCalls(fixture.handle.db, fixture.session.id);
    const result = buildChatLlmMessages({ messages, toolCalls });
    const storedTool = await getChatToolCall(fixture.handle.db, tool.id);

    expect(storedTool?.decision).toBe("denied");
    expect(result).toEqual([
      { role: "user", content: "Hello" },
      {
        role: "assistant",
        content: "Done",
        toolCalls: [{ id: tool.id, name: "list_dir", input: { path: "." } }],
      },
      { role: "tool", toolCallId: tool.id, toolName: "list_dir", content: "Denied by user." },
    ]);
  });
});
