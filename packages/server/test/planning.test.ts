import { createFakeLlmClient } from "@ekatools/core";
import type { PlanningMessage, PlanningSessionDto, PlanResult } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { stackContent, TEST_KEY, tasksContent } from "./fixtures";
import { cleanupDirs, createTestApp, jsonRequest, readError } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

const markdownPrd = `# Guided Invoice PRD

## Summary
A custom plan generated from the guided prompt.

## Requirements

### R-01: Create invoices
- Priority: P1
- [ ] User can create an invoice

### R-02: Track invoice status
- Priority: P2
- [ ] User can mark an invoice paid

### R-03: Export invoices
- Priority: P3
- [ ] User can export a PDF`;

describe("planning routes", () => {
  it("manages a planning session, drafts a prompt, and generates a custom plan from it", async () => {
    const fake = createFakeLlmClient([
      JSON.stringify({
        reply: "Who is the main user and what is the core workflow?",
        promptDraft: "Draft: build an invoice app for freelancers.",
      }),
      JSON.stringify({
        prompt: "Generate a complete PRD for a freelancer invoice app with PDF export.",
      }),
      JSON.stringify({ markdown: markdownPrd }),
      JSON.stringify(stackContent),
      JSON.stringify(tasksContent),
    ]);
    const { app, close, init } = await createTestApp({
      env: { OPENAI_API_KEY: TEST_KEY },
      llmFactory: () => fake,
    });
    try {
      const projectId = init?.project.id;
      expect(projectId).toBeTruthy();
      const base = `/api/projects/${projectId}/planning`;

      const initial = await jsonRequest(app, base);
      expect(initial.status).toBe(200);
      expect(((await initial.json()) as { session: PlanningSessionDto | null }).session).toBeNull();

      const created = await jsonRequest(app, base, { method: "POST" });
      expect(created.status).toBe(201);
      const createdBody = (await created.json()) as { session: PlanningSessionDto };
      expect(createdBody.session.messages).toEqual([]);
      expect(createdBody.session.promptDraft).toBe("");

      const message = await jsonRequest(app, `${base}/messages`, {
        method: "POST",
        body: { content: "Invoicing for freelancers." },
      });
      expect(message.status).toBe(200);
      const messageBody = (await message.json()) as {
        session: PlanningSessionDto;
        message: PlanningMessage;
      };
      expect(messageBody.message.role).toBe("assistant");
      expect(messageBody.message.content).toContain("main user");
      expect(messageBody.session.messages).toHaveLength(2);
      expect(messageBody.session.promptDraft).toBe("Draft: build an invoice app for freelancers.");
      expect(fake.requests[0]?.prompt).toContain("Invoicing for freelancers.");

      const draft = await jsonRequest(app, `${base}/draft-prompt`, {
        method: "POST",
        body: { instruction: "Focus on PDF export." },
      });
      expect(draft.status).toBe(200);
      const draftBody = (await draft.json()) as { session: PlanningSessionDto; prompt: string };
      expect(draftBody.prompt).toContain("freelancer invoice app");
      expect(draftBody.session.promptDraft).toBe(draftBody.prompt);
      expect(fake.requests[1]?.prompt).toContain("Focus on PDF export.");

      const plan = await jsonRequest(app, `/api/projects/${projectId}/plan`, {
        method: "POST",
        body: {
          mode: "custom",
          prompt: draftBody.prompt,
          longForm: false,
        },
      });
      expect(plan.status).toBe(200);
      const planBody = (await plan.json()) as PlanResult;
      expect(planBody.artifacts.prd.content).toBe(markdownPrd);
      expect(planBody.tasks).toHaveLength(3);
      expect(fake.requests[2]?.prompt).toContain(draftBody.prompt);
      expect(fake.requests[3]?.prompt).toContain("### R-01: Create invoices");
      expect(fake.requests[3]?.prompt).toContain("### R-03: Export invoices");

      const reset = await jsonRequest(app, base, { method: "DELETE" });
      expect(reset.status).toBe(200);
      expect(await reset.json()).toEqual({ reset: true });
      const afterReset = await jsonRequest(app, base);
      expect(
        ((await afterReset.json()) as { session: PlanningSessionDto | null }).session,
      ).toBeNull();
    } finally {
      close();
    }
  });

  it("allows read-only session access without a model key but rejects chat turns with 401", async () => {
    const { app, close, init } = await createTestApp({ env: {} });
    try {
      const projectId = init?.project.id;
      const base = `/api/projects/${projectId}/planning`;

      const initial = await jsonRequest(app, base);
      expect(initial.status).toBe(200);
      expect(((await initial.json()) as { session: PlanningSessionDto | null }).session).toBeNull();

      const created = await jsonRequest(app, base, { method: "POST" });
      expect(created.status).toBe(201);

      const message = await jsonRequest(app, `${base}/messages`, {
        method: "POST",
        body: { content: "Hello" },
      });
      expect(message.status).toBe(401);
      expect((await readError(message)).error.code).toBe("AUTH_NO_MODEL_CONFIGURED");

      const draft = await jsonRequest(app, `${base}/draft-prompt`, { method: "POST" });
      expect(draft.status).toBe(401);
      expect((await readError(draft)).error.code).toBe("AUTH_NO_MODEL_CONFIGURED");
    } finally {
      close();
    }
  });

  it("returns 404 for an unknown project and 422 for malformed model output", async () => {
    const fake = createFakeLlmClient(["bad", "bad", "bad"]);
    const { app, close, init } = await createTestApp({
      env: { OPENAI_API_KEY: TEST_KEY },
      llmFactory: () => fake,
    });
    try {
      const missing = await jsonRequest(app, "/api/projects/prj_missing/planning");
      expect(missing.status).toBe(404);
      expect((await readError(missing)).error.code).toBe("NOT_FOUND");

      const response = await jsonRequest(
        app,
        `/api/projects/${init?.project.id}/planning/messages`,
        {
          method: "POST",
          body: { content: "Hello" },
        },
      );
      expect(response.status).toBe(422);
      const body = await readError(response);
      expect(body.error.code).toBe("PLAN_PROMPT_INVALID");
      expect(Array.isArray((body.error.details as { issues: string[] }).issues)).toBe(true);
    } finally {
      close();
    }
  });
});
