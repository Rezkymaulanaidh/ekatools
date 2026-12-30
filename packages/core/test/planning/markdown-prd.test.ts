import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ArtifactDto, StackArtifact, TasksArtifact } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { getArtifactByKind } from "../../src/db/repositories/artifacts";
import { createFakeLlmClient } from "../../src/llm/fake";
import { planProject, updateArtifactContent } from "../../src/planning/service";
import { openProject } from "../../src/projects/config";
import { initProject } from "../../src/projects/init";

const TEST_KEY = "sk-test-0123456789";
const dirs: string[] = [];

function tempDir(prefix = "ekatools-markdown-prd-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const markdownPrd = `# Invoice App PRD

## Summary
A short product document for freelancers.

## Requirements

### R-01: Create invoices
- Priority: P1
- [ ] User can create an invoice

### R-02: Track status
- Priority: P2
- [ ] User can mark an invoice paid

### R-03: Export invoices
- Priority: P3
- [ ] User can export a PDF
`;

const stackContent: StackArtifact = {
  version: 1,
  primary: {
    runtime: "Bun",
    framework: "Hono",
    ui: "React",
    db: "SQLite",
    deploy: "Vercel",
  },
  rationale: [{ choice: "Bun", why: "Fast startup" }],
  alternatives: [{ choice: "Node.js", why_not: "Slower startup" }],
  risks: ["Learning curve"],
  install: ["bun install"],
};

const tasksContent: TasksArtifact = {
  version: 1,
  tasks: [
    {
      id: "T-01",
      title: "Create invoice",
      description: "Build invoice creation.",
      dependsOn: [],
      requirementIds: ["R-01"],
      acceptance: ["Can create an invoice"],
      filesHint: ["src/invoice.ts"],
      priority: 1,
      estimateRuns: 1,
    },
    {
      id: "T-02",
      title: "Track status",
      description: "Build status tracking.",
      dependsOn: ["T-01"],
      requirementIds: ["R-02"],
      acceptance: ["Can mark invoice paid"],
      filesHint: [],
      priority: 2,
      estimateRuns: 1,
    },
    {
      id: "T-03",
      title: "Export invoices",
      description: "Build PDF export.",
      dependsOn: ["T-02"],
      requirementIds: ["R-03"],
      acceptance: ["Can export PDF"],
      filesHint: [],
      priority: 3,
      estimateRuns: 1,
    },
  ],
};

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

function asArtifact(artifact: ArtifactDto | undefined): ArtifactDto {
  if (!artifact) throw new Error("missing artifact");
  return artifact;
}

describe("Markdown PRD planning", () => {
  it("saves markdown PRDs and sends the full document to stack and tasks prompts", async () => {
    const { dir, home } = await initTestProject();
    const fake = createFakeLlmClient([
      JSON.stringify({ markdown: markdownPrd }),
      JSON.stringify(stackContent),
      JSON.stringify(tasksContent),
    ]);

    const result = await planProject({
      projectRoot: dir,
      env: { OPENAI_API_KEY: TEST_KEY },
      homeDir: home,
      llmFactory: () => fake,
    });

    expect(result.artifacts.prd.content).toBe(markdownPrd.trim());
    expect(result.tasks.map((task) => task.id)).toEqual(["T-01", "T-02", "T-03"]);
    expect(fake.requests).toHaveLength(3);
    expect(fake.requests[1]?.prompt).toContain("### R-01: Create invoices");
    expect(fake.requests[2]?.prompt).toContain("### R-02: Track status");
    expect(fake.requests[2]?.prompt).toContain(
      "Requirement IDs that must all be covered: R-01, R-02, R-03.",
    );
  });

  it("marks only tasks tied to changed Markdown requirements stale", async () => {
    const { dir, home } = await initTestProject();
    const fake = createFakeLlmClient([
      JSON.stringify({ markdown: markdownPrd }),
      JSON.stringify(stackContent),
      JSON.stringify(tasksContent),
    ]);
    const result = await planProject({
      projectRoot: dir,
      env: { OPENAI_API_KEY: TEST_KEY },
      homeDir: home,
      llmFactory: () => fake,
    });

    const edited = markdownPrd.replace(
      "- [ ] User can mark an invoice paid",
      "- [ ] User can mark an invoice paid and see paid date",
    );
    const opened = openProject(dir, { env: { OPENAI_API_KEY: TEST_KEY }, homeDir: home });
    try {
      const updated = await updateArtifactContent(dir, "prd", edited, {
        db: opened.dbHandle.db,
      });
      expect(updated.staleTaskIds).toEqual(["T-02"]);
      expect(updated.artifact.content).toBe(edited);
      expect(result.artifacts.prd.kind).toBe("prd");
    } finally {
      opened.dbHandle.close();
    }
  });

  it("runs staged outline and section generation for long-form custom prompts", async () => {
    const { dir, home } = await initTestProject();
    const outline = {
      title: "Long PRD",
      summary: "A detailed document.",
      sections: [
        { heading: "Problem and goals", summary: "Why this exists and what success means." },
        { heading: "Requirements", summary: "Every requirement with acceptance criteria." },
      ],
    };
    const fake = createFakeLlmClient([
      JSON.stringify(outline),
      JSON.stringify({
        markdown: "People need invoices.\n\n- Goal one\n- Goal two",
      }),
      JSON.stringify({
        markdown:
          "### R-01: Create invoices\n- Priority: P1\n- [ ] Can create\n\n### R-02: Track status\n- Priority: P2\n- [ ] Can mark paid\n\n### R-03: Export invoices\n- Priority: P3\n- [ ] Can export",
      }),
      JSON.stringify(stackContent),
      JSON.stringify(tasksContent),
    ]);

    const result = await planProject({
      projectRoot: dir,
      env: { OPENAI_API_KEY: TEST_KEY },
      homeDir: home,
      llmFactory: () => fake,
      mode: "custom",
      prompt: "Write a comprehensive and detailed PRD with many sections.",
    });

    expect(fake.requests).toHaveLength(5);
    expect(fake.requests[0]?.prompt).toContain("comprehensive and detailed PRD");
    expect(result.artifacts.prd.content).toBe(
      [
        "# Long PRD",
        "## Summary",
        "A detailed document.",
        "## Problem and goals",
        "People need invoices.\n\n- Goal one\n- Goal two",
        "## Requirements",
        "### R-01: Create invoices\n- Priority: P1\n- [ ] Can create\n\n### R-02: Track status\n- Priority: P2\n- [ ] Can mark paid\n\n### R-03: Export invoices\n- Priority: P3\n- [ ] Can export",
      ].join("\n\n"),
    );
    expect(fake.requests[3]?.prompt).toContain("### R-01: Create invoices");
    expect(result.usage.calls).toBe(5);
    expect(result.tasks).toHaveLength(3);
  });

  it("rejects custom mode without a prompt", async () => {
    const { dir, home } = await initTestProject();
    await expect(
      planProject({
        projectRoot: dir,
        env: { OPENAI_API_KEY: TEST_KEY },
        homeDir: home,
        llmFactory: () => createFakeLlmClient([]),
        mode: "custom",
      }),
    ).rejects.toThrow("Custom planning requires a prompt");
  });

  it("reads a persisted Markdown PRD artifact from the workspace database", async () => {
    const { dir, home } = await initTestProject();
    const fake = createFakeLlmClient([
      JSON.stringify({ markdown: markdownPrd }),
      JSON.stringify(stackContent),
      JSON.stringify(tasksContent),
    ]);
    await planProject({
      projectRoot: dir,
      env: { OPENAI_API_KEY: TEST_KEY },
      homeDir: home,
      llmFactory: () => fake,
    });
    const opened = openProject(dir, { env: { OPENAI_API_KEY: TEST_KEY }, homeDir: home });
    try {
      const stored = asArtifact(
        await getArtifactByKind(opened.dbHandle.db, opened.project.id, "prd"),
      );
      expect(stored.content).toBe(markdownPrd.trim());
    } finally {
      opened.dbHandle.close();
    }
  });
});
