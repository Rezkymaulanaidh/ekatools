import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultProjectConfig } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { attachLiveFrame, runChatTurn } from "../src/chat/runner";
import type { ChatToolRuntimeContext } from "../src/chat/tool-broker";
import { createDb, type DbHandle } from "../src/db/client";
import { runMigrations } from "../src/db/migrations";
import {
  createChatMessage,
  createChatSession,
  listChatMessages,
} from "../src/db/repositories/chat";
import { insertProject } from "../src/db/repositories/projects";
import { toSdkChatMessages } from "../src/llm/providers";
import type {
  LlmChatClient,
  LlmChatMessage,
  LlmStreamEvent,
  LlmStreamInput,
  LlmTextResult,
} from "../src/llm/types";
import { makeTempDir, removeDir } from "./helpers";

const tempDirs: string[] = [];
const handles: DbHandle[] = [];

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of tempDirs.splice(0)) removeDir(dir);
});

const CAPTION = "\n\n[Live screen frame from the shared browser tab, captured just now.]";

function frame(marker: number): { data: Uint8Array; mediaType: "image/jpeg" } {
  return { data: new Uint8Array([0xff, 0xd8, 0xff, marker]), mediaType: "image/jpeg" };
}

describe("attachLiveFrame", () => {
  it("returns a new array and last user message with the frame and caption", () => {
    const original: LlmChatMessage[] = [
      { role: "user", content: "First" },
      { role: "assistant", content: "Reply" },
      { role: "user", content: "Latest" },
    ];
    const snapshot = structuredClone(original);
    const attached = attachLiveFrame(original, frame(1));

    expect(attached).not.toBe(original);
    expect(original).toEqual(snapshot);
    expect(attached[2]).not.toBe(original[2]);
    expect(attached[2]).toEqual({
      role: "user",
      content: `Latest${CAPTION}`,
      images: [frame(1)],
    });
    expect(attached[0]).toBe(original[0]);
  });

  it("produces independent results for sequential frames and text-only copies for null", () => {
    const original: LlmChatMessage[] = [{ role: "user", content: "Hello" }];
    const first = attachLiveFrame(original, frame(1));
    const second = attachLiveFrame(original, frame(2));
    expect(first[0]).not.toBe(second[0]);
    expect((first[0] as { images?: Array<{ data: Uint8Array }> }).images?.[0]?.data[3]).toBe(1);
    expect((second[0] as { images?: Array<{ data: Uint8Array }> }).images?.[0]?.data[3]).toBe(2);

    const noFrame = attachLiveFrame(original, null);
    expect(noFrame).not.toBe(original);
    expect(noFrame).toEqual([{ role: "user", content: "Hello" }]);
    expect("images" in (noFrame[0] ?? {})).toBe(false);
    expect(original).toEqual([{ role: "user", content: "Hello" }]);
  });
});

describe("toSdkChatMessages image parts", () => {
  it("keeps text-only user content as strings and maps image user messages to file parts", () => {
    const textOnly = toSdkChatMessages([{ role: "user", content: "Plain" }]);
    expect(textOnly).toEqual([{ role: "user", content: "Plain" }]);

    const bytes = frame(7).data;
    const withImage = toSdkChatMessages([
      {
        role: "user",
        content: `Look${CAPTION}`,
        images: [{ data: bytes, mediaType: "image/jpeg" }],
      },
    ]);
    expect(withImage).toHaveLength(1);
    const message = withImage[0];
    expect(message?.role).toBe("user");
    const content = (message as { content: unknown }).content;
    expect(Array.isArray(content)).toBe(true);
    expect(content).toEqual([
      { type: "text", text: `Look${CAPTION}` },
      { type: "file", data: bytes, mediaType: "image/jpeg" },
    ]);
  });
});

class ScriptedLlm implements LlmChatClient {
  readonly inputs: LlmStreamInput[] = [];

  constructor(private readonly steps: LlmStreamEvent[][]) {}

  async generateText(): Promise<LlmTextResult> {
    throw new Error("generateText is not used");
  }

  async *streamChat(input: LlmStreamInput): AsyncIterable<LlmStreamEvent> {
    this.inputs.push(input);
    const step = this.steps[this.inputs.length - 1] ?? [];
    for (const event of step) yield event;
  }
}

describe("runChatTurn live frames", () => {
  it("attaches a fresh frame per model step without persisting image data", async () => {
    const dir = makeTempDir("ekatools-live-msg-");
    tempDirs.push(dir);
    const root = join(dir, "project");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "note.txt"), "hello");
    const handle = createDb(join(dir, "state.db"));
    handles.push(handle);
    runMigrations(handle.raw);
    await insertProject(handle.db, {
      id: "prj_test",
      name: "Test",
      rootPath: root,
      baseBranch: "main",
      outputLanguage: "en",
      agentDefault: "builtin",
      modelDefault: null,
      budgetTokens: 100000,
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
    const policy = defaultProjectConfig({ id: "prj_test", name: "Test" }).policy;
    const toolContext: ChatToolRuntimeContext = {
      projectRoot: root,
      homeDir: root,
      policy,
      db: handle.db,
      projectId: "prj_test",
    };
    const frames = [frame(1), frame(2)];
    let frameIndex = 0;
    const llm = new ScriptedLlm([
      [
        {
          type: "tool-call",
          toolCall: { id: "call_1", name: "read_file", input: { path: "note.txt" } },
        },
        { type: "finish", usage: { inputTokens: 1, outputTokens: 1 }, finishReason: "tool-calls" },
      ],
      [
        { type: "text-delta", delta: "Done" },
        { type: "finish", usage: { inputTokens: 1, outputTokens: 1 }, finishReason: "stop" },
      ],
    ]);
    const controller = new AbortController();
    const result = await runChatTurn({
      db: handle.db,
      session,
      userMessage: user,
      assistantMessage: assistant,
      llm,
      toolContext,
      signal: controller.signal,
      now: () => "2026-01-01T00:00:03.000Z",
      requestToolDecision: async () => "approve",
      getLiveFrame: () => frames[frameIndex++] ?? null,
    });
    expect(result.status).toBe("completed");
    expect(llm.inputs).toHaveLength(2);
    const firstUser = llm.inputs[0]?.messages.find((message) => message.role === "user");
    const secondUser = llm.inputs[1]?.messages.find((message) => message.role === "user");
    expect(firstUser).toMatchObject({
      role: "user",
      content: `Hello${CAPTION}`,
      images: [{ data: frames[0]?.data, mediaType: "image/jpeg" }],
    });
    expect(secondUser).toMatchObject({
      role: "user",
      content: `Hello${CAPTION}`,
      images: [{ data: frames[1]?.data, mediaType: "image/jpeg" }],
    });
    const stored = await listChatMessages(handle.db, session.id);
    const storedUser = stored.find((message) => message.id === user.id);
    expect(storedUser).toMatchObject({ role: "user", content: "Hello" });
    expect("images" in (storedUser ?? {})).toBe(false);
    const thirdUser = llm.inputs[1]?.messages.filter((message) => message.role === "user");
    expect(thirdUser).toHaveLength(1);
  });

  it("omits images on a step when no fresh frame is available", async () => {
    const dir = makeTempDir("ekatools-live-msg-none-");
    tempDirs.push(dir);
    const handle = createDb(join(dir, "state.db"));
    handles.push(handle);
    runMigrations(handle.raw);
    await insertProject(handle.db, {
      id: "prj_none",
      name: "Test",
      rootPath: dir,
      baseBranch: "main",
      outputLanguage: "en",
      agentDefault: "builtin",
      modelDefault: null,
      budgetTokens: 100000,
      autoApprove: false,
    });
    const session = await createChatSession(handle.db, {
      projectId: "prj_none",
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
    const llm = new ScriptedLlm([
      [
        { type: "text-delta", delta: "Hi" },
        { type: "finish", usage: { inputTokens: 1, outputTokens: 1 }, finishReason: "stop" },
      ],
    ]);
    await runChatTurn({
      db: handle.db,
      session,
      userMessage: user,
      assistantMessage: assistant,
      llm,
      toolContext: {
        projectRoot: dir,
        homeDir: dir,
        policy: defaultProjectConfig({ id: "prj_none", name: "Test" }).policy,
        db: handle.db,
        projectId: "prj_none",
      },
      signal: new AbortController().signal,
      now: () => "2026-01-01T00:00:03.000Z",
      requestToolDecision: async () => "approve",
      getLiveFrame: () => null,
    });
    expect(llm.inputs[0]?.messages).toEqual([{ role: "user", content: "Hello" }]);
  });
});
