import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../../src/db/client";
import { runMigrations } from "../../src/db/migrations";
import {
  archiveChatSession,
  createChatMessage,
  createChatSession,
  createChatToolCall,
  deleteChatMessage,
  deleteChatSession,
  exportChatSession,
  getChatSession,
  getChatToolCall,
  importChatSession,
  listChatMessages,
  listChatSessions,
  listChatToolCalls,
  recoverInterruptedChatState,
  restoreChatSession,
  updateChatMessage,
  updateChatToolCall,
} from "../../src/db/repositories/chat";
import { deleteProject, insertProject } from "../../src/db/repositories/projects";
import { makeTempDir, removeDir } from "../helpers";

const tempDirs: string[] = [];
const handles: DbHandle[] = [];

function openFresh(): DbHandle {
  const dir = makeTempDir();
  tempDirs.push(dir);
  const handle = createDb(join(dir, "state.db"));
  handles.push(handle);
  runMigrations(handle.raw);
  return handle;
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of tempDirs.splice(0)) removeDir(dir);
});

async function seedProject(handle: DbHandle, id: string, rootPath: string) {
  return insertProject(handle.db, {
    id,
    name: `Project ${id}`,
    rootPath,
    baseBranch: "main",
    outputLanguage: "en",
    agentDefault: "builtin",
    modelDefault: null,
    budgetTokens: 200000,
    autoApprove: false,
  });
}

describe("chat repository", () => {
  it("isolates project and workspace sessions newest-first", async () => {
    const handle = openFresh();
    await seedProject(handle, "prj_a", "/tmp/a");
    await seedProject(handle, "prj_b", "/tmp/b");

    const ws = await createChatSession(handle.db, {
      projectId: null,
      title: "Workspace chat",
      now: "2026-01-01T00:00:00.000Z",
    });
    const a1 = await createChatSession(handle.db, {
      projectId: "prj_a",
      title: "A one",
      now: "2026-01-01T00:00:00.000Z",
    });
    const a2 = await createChatSession(handle.db, {
      projectId: "prj_a",
      title: "A two",
      now: "2026-01-02T00:00:00.000Z",
    });
    await createChatSession(handle.db, {
      projectId: "prj_b",
      title: "B one",
      now: "2026-01-03T00:00:00.000Z",
    });

    expect((await listChatSessions(handle.db, "prj_a")).map((s) => s.id)).toEqual([a2.id, a1.id]);
    expect((await listChatSessions(handle.db, null)).map((s) => s.id)).toEqual([ws.id]);
    expect((await listChatSessions(handle.db, "prj_b")).map((s) => s.title)).toEqual(["B one"]);
    expect(await getChatSession(handle.db, ws.id)).toEqual(ws);
  });

  it("cascades project deletion into its sessions while keeping workspace sessions", async () => {
    const handle = openFresh();
    await seedProject(handle, "prj_a", "/tmp/a");
    const projectSession = await createChatSession(handle.db, { projectId: "prj_a", title: "A" });
    const workspaceSession = await createChatSession(handle.db, { projectId: null, title: "WS" });
    await createChatMessage(handle.db, {
      sessionId: projectSession.id,
      role: "user",
      content: "hi",
    });

    await deleteProject(handle.db, "prj_a");
    expect(await getChatSession(handle.db, projectSession.id)).toBeUndefined();
    expect(await getChatSession(handle.db, workspaceSession.id)).toBeDefined();
    expect(await listChatMessages(handle.db, projectSession.id)).toEqual([]);
  });

  it("round-trips messages, usage, and touches session updatedAt", async () => {
    const handle = openFresh();
    const session = await createChatSession(handle.db, {
      projectId: null,
      title: "Chat",
      now: "2026-01-01T00:00:00.000Z",
    });
    const user = await createChatMessage(handle.db, {
      sessionId: session.id,
      role: "user",
      content: "hello",
      now: "2026-01-01T00:00:01.000Z",
    });
    const assistant = await createChatMessage(handle.db, {
      sessionId: session.id,
      role: "assistant",
      content: "partial",
      status: "streaming",
      thinking: "thinking...",
      now: "2026-01-01T00:00:02.000Z",
    });
    expect((await getChatSession(handle.db, session.id))?.updatedAt).toBe(
      "2026-01-01T00:00:02.000Z",
    );

    const updated = await updateChatMessage(
      handle.db,
      assistant.id,
      {
        content: "final",
        thinking: "done thinking",
        status: "complete",
        usage: { inputTokens: 12, outputTokens: 34 },
      },
      "2026-01-01T00:00:03.000Z",
    );
    expect(updated).toMatchObject({
      content: "final",
      thinking: "done thinking",
      status: "complete",
      usage: { inputTokens: 12, outputTokens: 34 },
    });
    const messages = await listChatMessages(handle.db, session.id);
    expect(messages.map((m) => m.id)).toEqual([user.id, assistant.id]);
    expect(messages[1]?.usage).toEqual({ inputTokens: 12, outputTokens: 34 });
    expect((await getChatSession(handle.db, session.id))?.updatedAt).toBe(
      "2026-01-01T00:00:03.000Z",
    );
  });

  it("persists tool call lifecycle without mutating immutable input", async () => {
    const handle = openFresh();
    const session = await createChatSession(handle.db, { projectId: null, title: "Chat" });
    const assistant = await createChatMessage(handle.db, {
      sessionId: session.id,
      role: "assistant",
      content: "",
      status: "streaming",
    });
    const originalInput = { path: "README.md" };
    const pending = await createChatToolCall(handle.db, {
      sessionId: session.id,
      messageId: assistant.id,
      toolName: "read_file",
      input: originalInput,
      scope: "inside_project",
      riskWarning: null,
    });
    expect(pending.decision).toBe("pending");
    expect(pending.status).toBe("pending");

    originalInput.path = "mutated.md";
    const approved = await updateChatToolCall(handle.db, pending.id, {
      decision: "approved",
      status: "running",
      decidedAt: "2026-01-01T00:00:01.000Z",
    });
    const succeeded = await updateChatToolCall(handle.db, pending.id, {
      resultText: "file content",
      status: "succeeded",
      finishedAt: "2026-01-01T00:00:02.000Z",
    });
    expect(approved?.input).toEqual({ path: "README.md" });
    expect(succeeded).toMatchObject({
      decision: "approved",
      status: "succeeded",
      input: { path: "README.md" },
      resultText: "file content",
      decidedAt: "2026-01-01T00:00:01.000Z",
      finishedAt: "2026-01-01T00:00:02.000Z",
    });
    expect((await getChatToolCall(handle.db, pending.id))?.status).toBe("succeeded");
    expect((await listChatToolCalls(handle.db, session.id)).map((c) => c.id)).toEqual([pending.id]);
  });

  it("recovers only streaming messages and pending/running tool calls", async () => {
    const handle = openFresh();
    const session = await createChatSession(handle.db, { projectId: null, title: "Chat" });
    const streaming = await createChatMessage(handle.db, {
      sessionId: session.id,
      role: "assistant",
      content: "partial",
      status: "streaming",
    });
    const complete = await createChatMessage(handle.db, {
      sessionId: session.id,
      role: "assistant",
      content: "done",
      status: "complete",
    });
    const pending = await createChatToolCall(handle.db, {
      sessionId: session.id,
      messageId: streaming.id,
      toolName: "run_command",
      input: { command: "echo hi" },
      scope: "inside_project",
    });
    const running = await createChatToolCall(handle.db, {
      sessionId: session.id,
      messageId: streaming.id,
      toolName: "run_command",
      input: { command: "sleep 1" },
      scope: "inside_project",
    });
    await updateChatToolCall(handle.db, running.id, { decision: "approved", status: "running" });
    const succeeded = await createChatToolCall(handle.db, {
      sessionId: session.id,
      messageId: complete.id,
      toolName: "list_dir",
      input: { path: "." },
      scope: "inside_project",
    });
    await updateChatToolCall(handle.db, succeeded.id, {
      decision: "approved",
      status: "succeeded",
    });

    const counts = await recoverInterruptedChatState(handle.db, "2026-02-02T00:00:00.000Z");
    expect(counts).toEqual({ messages: 1, toolCalls: 2 });
    const messages = await listChatMessages(handle.db, session.id);
    expect(messages.find((m) => m.id === streaming.id)?.status).toBe("error");
    expect(messages.find((m) => m.id === complete.id)?.status).toBe("complete");
    const calls = await listChatToolCalls(handle.db, session.id);
    expect(calls.find((c) => c.id === pending.id)).toMatchObject({
      status: "cancelled",
      finishedAt: "2026-02-02T00:00:00.000Z",
    });
    expect(calls.find((c) => c.id === running.id)?.status).toBe("cancelled");
    expect(calls.find((c) => c.id === succeeded.id)?.status).toBe("succeeded");
  });

  it("archives, restores, exports, imports, and deletes chat sessions and messages", async () => {
    const handle = openFresh();
    const session = await createChatSession(handle.db, {
      projectId: null,
      title: "Exportable",
      now: "2026-01-01T00:00:00.000Z",
    });
    const user = await createChatMessage(handle.db, {
      sessionId: session.id,
      role: "user",
      content: "hello",
      now: "2026-01-01T00:00:01.000Z",
    });
    const assistant = await createChatMessage(handle.db, {
      sessionId: session.id,
      role: "assistant",
      content: "hi",
      status: "complete",
      usage: { inputTokens: 4, outputTokens: 2 },
      now: "2026-01-01T00:00:02.000Z",
    });
    const toolCall = await createChatToolCall(handle.db, {
      sessionId: session.id,
      messageId: assistant.id,
      toolName: "read_file",
      input: { path: "README.md" },
      scope: "inside_project",
      now: "2026-01-01T00:00:02.000Z",
    });
    await updateChatToolCall(handle.db, toolCall.id, {
      decision: "approved",
      status: "succeeded",
      resultText: "contents",
    });

    expect(
      await archiveChatSession(handle.db, session.id, "2026-01-01T00:01:00.000Z"),
    ).toMatchObject({
      archivedAt: "2026-01-01T00:01:00.000Z",
    });
    expect(await listChatSessions(handle.db, null)).toEqual([]);
    expect((await listChatSessions(handle.db, null, { archived: true })).map((s) => s.id)).toEqual([
      session.id,
    ]);
    expect(
      await restoreChatSession(handle.db, session.id, "2026-01-01T00:02:00.000Z"),
    ).toMatchObject({
      archivedAt: null,
    });

    const bundle = await exportChatSession(handle.db, session.id);
    expect(bundle?.messages.map((m) => m.content)).toEqual(["hello", "hi"]);
    expect(bundle?.toolCalls[0]?.resultText).toBe("contents");
    if (!bundle) throw new Error("expected export bundle");
    const imported = await importChatSession(handle.db, bundle, {
      projectId: null,
      now: "2026-01-02T00:00:00.000Z",
    });
    expect(imported.id).not.toBe(session.id);
    expect(imported.title).toBe("Exportable");
    const importedMessages = await listChatMessages(handle.db, imported.id);
    expect(importedMessages).toHaveLength(2);
    expect(importedMessages[1]?.usage).toEqual({ inputTokens: 4, outputTokens: 2 });
    const importedCalls = await listChatToolCalls(handle.db, imported.id);
    expect(importedCalls).toHaveLength(1);
    expect(importedCalls[0]?.messageId).toBe(importedMessages[1]?.id);

    expect(await deleteChatMessage(handle.db, session.id, assistant.id)).toBe(true);
    expect(await deleteChatMessage(handle.db, session.id, assistant.id)).toBe(false);
    expect((await listChatMessages(handle.db, session.id)).map((m) => m.id)).toEqual([user.id]);
    expect(await listChatToolCalls(handle.db, session.id)).toEqual([]);
    expect(await deleteChatSession(handle.db, session.id)).toBe(true);
    expect(await getChatSession(handle.db, session.id)).toBeUndefined();
    expect(await deleteChatSession(handle.db, session.id)).toBe(false);
  });

  it("preserves insertion order for messages and tool calls with identical timestamps", async () => {
    const handle = openFresh();
    const session = await createChatSession(handle.db, {
      projectId: null,
      title: "Tied timestamps",
      now: "2026-01-01T00:00:00.000Z",
    });
    const timestamp = "2026-01-01T00:00:01.000Z";

    await handle.db
      .insertInto("chatMessages")
      .values([
        {
          id: "chm_z",
          sessionId: session.id,
          role: "user",
          content: "first",
          thinking: null,
          status: "complete",
          usageJson: null,
          createdAt: timestamp,
          updatedAt: timestamp,
        },
        {
          id: "chm_a",
          sessionId: session.id,
          role: "assistant",
          content: "second",
          thinking: null,
          status: "complete",
          usageJson: null,
          createdAt: timestamp,
          updatedAt: timestamp,
        },
      ])
      .execute();
    expect((await listChatMessages(handle.db, session.id)).map((message) => message.id)).toEqual([
      "chm_z",
      "chm_a",
    ]);

    await handle.db
      .insertInto("chatToolCalls")
      .values([
        {
          id: "cht_z",
          sessionId: session.id,
          messageId: "chm_z",
          toolName: "read_file",
          inputJson: '{"path":"a.txt"}',
          scope: "inside_project",
          riskWarning: null,
          decision: "pending",
          status: "pending",
          resultText: null,
          errorText: null,
          createdAt: timestamp,
          decidedAt: null,
          finishedAt: null,
        },
        {
          id: "cht_a",
          sessionId: session.id,
          messageId: "chm_z",
          toolName: "read_file",
          inputJson: '{"path":"b.txt"}',
          scope: "inside_project",
          riskWarning: null,
          decision: "pending",
          status: "pending",
          resultText: null,
          errorText: null,
          createdAt: timestamp,
          decidedAt: null,
          finishedAt: null,
        },
      ])
      .execute();
    expect((await listChatToolCalls(handle.db, session.id)).map((call) => call.id)).toEqual([
      "cht_z",
      "cht_a",
    ]);

    const bundle = await exportChatSession(handle.db, session.id);
    expect(bundle?.messages.map((message) => message.content)).toEqual(["first", "second"]);
    if (!bundle) throw new Error("expected export bundle");
    const imported = await importChatSession(handle.db, bundle, {
      projectId: null,
      now: "2026-01-02T00:00:00.000Z",
    });
    expect(
      (await listChatMessages(handle.db, imported.id)).map((message) => message.content),
    ).toEqual(["first", "second"]);
    expect(await listChatToolCalls(handle.db, imported.id)).toHaveLength(2);
  });
});
