import type { PlanningSessionDto } from "@ekatools/shared";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PrdDigestCard } from "../src/components/PrdDigestCard";
import { PlanningChat, planningPromptForGeneration } from "../src/components/planning/PlanningChat";

const NOW = "2026-12-30T00:00:00.000Z";

const markdownPrd = `# Invoice App PRD

## Summary
A concise product document for freelancers.

## Goals
- Faster invoicing

## Requirements

### R-01: Create invoices
- [ ] User can create an invoice

### R-02: Track status
- [ ] User can mark an invoice paid

### R-03: Export invoices
- [ ] User can export a PDF
`;

const session: PlanningSessionDto = {
  id: "pln_test",
  projectId: "prj_test",
  promptDraft: "Write a detailed PRD for a freelancer invoicing app.",
  messages: [
    {
      id: "plm_1",
      role: "assistant",
      content: "Who are the primary users?",
      createdAt: NOW,
    },
    {
      id: "plm_2",
      role: "user",
      content: "Freelancers who send monthly invoices.",
      createdAt: NOW,
    },
  ],
  createdAt: NOW,
  updatedAt: NOW,
};

describe("guided planning UI", () => {
  it("renders the guided chat, editable prompt, and separate generate action", () => {
    const html = renderToStaticMarkup(
      createElement(PlanningChat, {
        session,
        onSend: () => {},
        onDraft: () => {},
        onReset: () => {},
        onGenerate: () => {},
      }),
    );
    expect(html).toContain("Custom plan (Guided)");
    expect(html).toContain("Who are the primary users?");
    expect(html).toContain("Freelancers who send monthly invoices.");
    expect(html).toContain("Message to planner");
    expect(html).toContain("Draft prompt");
    expect(html).toContain("Plan prompt");
    expect(html).toContain("Generate plan from prompt");
    expect(html).toContain("Write a detailed PRD for a freelancer invoicing app.");
    expect(html).toContain("Send message");
  });

  it("resolves a trimmed prompt for generation or null when blank", () => {
    expect(planningPromptForGeneration(session, "  Use the draft  ")).toBe("Use the draft");
    expect(planningPromptForGeneration(session, "   ")).toBe(session.promptDraft);
    expect(planningPromptForGeneration(null, "   ")).toBeNull();
    expect(planningPromptForGeneration({ ...session, promptDraft: "" }, "")).toBeNull();
  });

  it("renders a PRD digest with requirement IDs and full-document controls", () => {
    const html = renderToStaticMarkup(
      createElement(PrdDigestCard, { content: markdownPrd, onOpenFull: () => {} }),
    );
    expect(html).toContain("Invoice App PRD");
    expect(html).toContain("A concise product document for freelancers.");
    expect(html).toContain("3 requirements");
    expect(html).toContain("R-01, R-02, R-03");
    expect(html).toContain("Open full PRD");
    expect(html).toContain('data-prd-digest="full"');
    expect(html).not.toContain("### R-01");

    const compact = renderToStaticMarkup(
      createElement(PrdDigestCard, { content: markdownPrd, compact: true, onOpenFull: () => {} }),
    );
    expect(compact).toContain('data-prd-digest="compact"');
    expect(compact).toContain("Open full PRD");
  });

  it("shows Close full PRD when the full document is open", () => {
    const html = renderToStaticMarkup(
      createElement(PrdDigestCard, { content: markdownPrd, fullOpen: true, onOpenFull: () => {} }),
    );
    expect(html).toContain("Close full PRD");
    expect(html).toContain('aria-expanded="true"');
  });
});
