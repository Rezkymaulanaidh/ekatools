import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createFakeLlmClient } from "../../src/llm/fake";
import {
  createPlanningSession,
  draftPlanningPrompt,
  getPlanningSession,
  resetPlanningSession,
  sendPlanningMessage,
} from "../../src/planning/chat";
import { openProject } from "../../src/projects/config";
import { initProject } from "../../src/projects/init";

const TEST_KEY = "sk-test-0123456789";
const dirs: string[] = [];

function tempDir(prefix = "ekatools-planning-chat-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

async function initTestProject() {
  const dir = tempDir();
  const home = tempDir();
  await initProject({
    rootPath: dir,
    name: "Invoice App",
    idea: "Create invoices for freelancers",
    outputLanguage: "en",
  });
  return { dir, home };
}

describe("planning chat", () => {
  it("creates, loads, and resets a project-scoped session", async () => {
    const { dir, home } = await initTestProject();
    const opts = { projectRoot: dir, env: {}, homeDir: home };

    expect(await getPlanningSession(opts)).toBeNull();
    const created = await createPlanningSession(opts);
    expect(created.projectId).toBeTruthy();
    expect(created.messages).toEqual([]);
    expect(created.promptDraft).toBe("");

    const again = await createPlanningSession(opts);
    expect(again.id).toBe(created.id);
    expect((await getPlanningSession(opts))?.id).toBe(created.id);

    expect(await resetPlanningSession(opts)).toEqual({ reset: true });
    expect(await getPlanningSession(opts)).toBeNull();
  });

  it("persists transcript turns and prompt drafts from the planner model", async () => {
    const { dir, home } = await initTestProject();
    const fake = createFakeLlmClient([
      JSON.stringify({
        reply: "Who are the primary users and what must be in scope?",
        promptDraft: "Build an invoice app for freelancers with PDF export.",
      }),
      JSON.stringify({ reply: "Got it. I will refine the draft." }),
    ]);
    const opts = {
      projectRoot: dir,
      env: { OPENAI_API_KEY: TEST_KEY },
      homeDir: home,
      llmFactory: () => fake,
      model: "openai/gpt-4.1",
    };

    const first = await sendPlanningMessage(opts, {
      content: "I want a simple invoicing tool.",
    });
    expect(first.message.role).toBe("assistant");
    expect(first.message.content).toContain("primary users");
    expect(first.session.messages.map((message) => message.role)).toEqual(["user", "assistant"]);
    expect(first.session.promptDraft).toContain("PDF export");
    expect(fake.requests[0]?.prompt).toContain("Create invoices for freelancers");
    expect(fake.requests[0]?.prompt).toContain("I want a simple invoicing tool.");

    const second = await sendPlanningMessage(opts, { content: "Add recurring invoices." });
    expect(second.session.messages).toHaveLength(4);
    expect(second.session.promptDraft).toContain("PDF export");
    expect(fake.requests[1]?.prompt).toContain("Add recurring invoices.");
    expect(fake.requests[1]?.prompt).toContain("Build an invoice app for freelancers");
  });

  it("redacts known secrets and secret patterns from stored turns, prompts, and drafts", async () => {
    const { dir, home } = await initTestProject();
    const secret = "super-secret-value-123";
    const fake = createFakeLlmClient([
      JSON.stringify({
        reply: `Never share ${secret} or ${TEST_KEY}.`,
        promptDraft: `Prompt using ${secret}`,
      }),
    ]);
    const result = await sendPlanningMessage(
      {
        projectRoot: dir,
        env: { OPENAI_API_KEY: TEST_KEY, CUSTOM_TOKEN: secret },
        homeDir: home,
        llmFactory: () => fake,
        model: "openai/gpt-4.1",
      },
      { content: `Use token ${secret} and key ${TEST_KEY}` },
    );

    const allContent = [
      ...result.session.messages.map((message) => message.content),
      result.session.promptDraft,
      fake.requests[0]?.prompt ?? "",
    ].join("\n");
    expect(allContent).not.toContain(secret);
    expect(allContent).not.toContain(TEST_KEY);
    expect(result.session.messages[0]?.content).toContain("[redacted]");
    expect(result.session.promptDraft).toContain("[redacted]");
  });

  it("keeps the stored transcript bounded to the latest messages", async () => {
    const { dir, home } = await initTestProject();
    const responses = Array.from({ length: 21 }, (_, index) =>
      JSON.stringify({ reply: `Reply ${index}` }),
    );
    const fake = createFakeLlmClient(responses);
    const opts = {
      projectRoot: dir,
      env: { OPENAI_API_KEY: TEST_KEY },
      homeDir: home,
      llmFactory: () => fake,
      model: "openai/gpt-4.1",
    };

    let latest = await sendPlanningMessage(opts, { content: "Message 0" });
    for (let index = 1; index < 21; index += 1) {
      latest = await sendPlanningMessage(opts, { content: `Message ${index}` });
    }

    expect(latest.session.messages).toHaveLength(40);
    expect(latest.session.messages.at(-1)?.content).toBe("Reply 20");
    expect(latest.session.messages.some((message) => message.content === "Message 0")).toBe(false);
    const opened = openProject(dir, { env: { OPENAI_API_KEY: TEST_KEY }, homeDir: home });
    try {
      const stored = await getPlanningSession({
        projectRoot: dir,
        db: opened.dbHandle.db,
        env: {},
        homeDir: home,
      });
      expect(stored?.messages).toHaveLength(40);
    } finally {
      opened.dbHandle.close();
    }
  });

  it("drafts an editable prompt from the planning conversation", async () => {
    const { dir, home } = await initTestProject();
    const fake = createFakeLlmClient([
      JSON.stringify({ reply: "What is the core workflow?" }),
      JSON.stringify({
        prompt: "Generate a PRD for a freelancer invoice app with recurring invoices.",
      }),
    ]);
    const opts = {
      projectRoot: dir,
      env: { OPENAI_API_KEY: TEST_KEY },
      homeDir: home,
      llmFactory: () => fake,
      model: "openai/gpt-4.1",
    };
    await sendPlanningMessage(opts, { content: "Invoicing for freelancers." });
    const drafted = await draftPlanningPrompt(opts, {
      instruction: "Focus on recurring invoices.",
    });

    expect(drafted.prompt).toContain("recurring invoices");
    expect(drafted.session.promptDraft).toBe(drafted.prompt);
    expect(drafted.session.messages).toHaveLength(2);
    expect(fake.requests[1]?.prompt).toContain("What is the core workflow?");
    expect(fake.requests[1]?.prompt).toContain("Focus on recurring invoices.");
  });

  it("reports model configuration errors before creating a session", async () => {
    const { dir, home } = await initTestProject();
    await expect(
      sendPlanningMessage({ projectRoot: dir, env: {}, homeDir: home }, { content: "Hello" }),
    ).rejects.toMatchObject({ code: "AUTH_NO_MODEL_CONFIGURED" });
    await expect(
      draftPlanningPrompt(
        {
          projectRoot: dir,
          env: {},
          homeDir: home,
          model: "openai/gpt-4.1",
        },
        {},
      ),
    ).rejects.toMatchObject({ code: "AUTH_MISSING_KEY" });
    expect(await getPlanningSession({ projectRoot: dir, env: {}, homeDir: home })).toBeNull();
  });

  it("rejects empty messages and malformed model output", async () => {
    const { dir, home } = await initTestProject();
    const fake = createFakeLlmClient(["bad", "bad", "bad"]);
    const opts = {
      projectRoot: dir,
      env: { OPENAI_API_KEY: TEST_KEY },
      homeDir: home,
      llmFactory: () => fake,
      model: "openai/gpt-4.1",
    };
    await expect(sendPlanningMessage(opts, { content: "   " })).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
    await expect(sendPlanningMessage(opts, { content: "Hi" })).rejects.toMatchObject({
      code: "PLAN_PROMPT_INVALID",
    });
  });
});
