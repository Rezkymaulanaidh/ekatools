import { describe, expect, it } from "vitest";
import {
  extractPrdDigest,
  extractPrdRequirementIds,
  prdContentSchema,
  renderPrdAsMarkdown,
  validateArtifactContent,
} from "../src";

const legacy = {
  version: 1,
  problem: "Makers lose track of build notes.",
  users: [{ persona: "Indie maker", needs: ["Capture notes quickly", "Search later"] }],
  jobs: [{ id: "J-01", statement: "Capture a note while building." }],
  requirements: [
    {
      id: "R-01",
      statement: "Notes are stored locally.",
      acceptance: ["Notes survive restart"],
      priority: 1 as const,
    },
    {
      id: "R-02",
      statement: "Notes can be searched.",
      acceptance: ["Matches title and body"],
      priority: 2 as const,
    },
  ],
  non_goals: ["Cloud sync"],
  open_questions: ["Mobile support?"],
};

describe("prd markdown helpers", () => {
  it("renders legacy JSON PRDs as Markdown and extracts requirement ids", () => {
    const markdown = renderPrdAsMarkdown(legacy);
    expect(markdown).toContain("# Product Requirements Document");
    expect(markdown).toContain("## Requirements");
    expect(markdown).toContain("### R-01 Notes are stored locally.");
    expect(markdown).toContain("**Acceptance criteria:**");
    expect(extractPrdRequirementIds(legacy)).toEqual(["R-01", "R-02"]);
    expect(extractPrdRequirementIds(markdown)).toEqual(["R-01", "R-02"]);
  });

  it("builds a compact digest from a long Markdown PRD", () => {
    const body = Array.from({ length: 500 }, (_, index) => `Detail line ${index + 1}.`).join("\n");
    const markdown = `# Fieldnotes 2.0

A calm offline workspace for field researchers.

## Goals
${body}

## Requirements

### R-01 Offline capture
Capture notes without a connection.

### R-02 Sync conflict review
Show conflicting edits clearly.

## Non-goals
Cloud collaboration.
`;
    const digest = extractPrdDigest(markdown);
    expect(digest.title).toBe("Fieldnotes 2.0");
    expect(digest.summary).toContain("A calm offline workspace");
    expect(digest.outline).toEqual(["Goals", "Requirements", "Non-goals"]);
    expect(digest.requirementIds).toEqual(["R-01", "R-02"]);
    expect(digest.requirementCount).toBe(2);
  });

  it("validates Markdown and legacy PRD artifact content", () => {
    expect(prdContentSchema.safeParse("# PRD\n\n### R-01 Thing").success).toBe(true);
    expect(prdContentSchema.safeParse(legacy).success).toBe(true);
    expect(prdContentSchema.safeParse("   ").success).toBe(false);
    expect(validateArtifactContent("prd", "# PRD\n").success).toBe(true);
    expect(validateArtifactContent("prd", { problem: 1 }).success).toBe(false);
  });
});
