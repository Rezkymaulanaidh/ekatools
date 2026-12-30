import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  EkaError,
  type PrdArtifact,
  planExportBundleSchema,
  type StackArtifact,
  type TasksArtifact,
} from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { saveArtifactVersion } from "../../src/db/repositories/artifacts";
import { replaceTasksForProject } from "../../src/db/repositories/tasks";
import { exportPlan } from "../../src/export";
import { openProject } from "../../src/projects/config";
import { initProject } from "../../src/projects/init";

const dirs: string[] = [];

function tempDir(prefix = "ekatools-export-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const prdContent: PrdArtifact = {
  version: 1,
  problem: "Freelancers need simple invoicing",
  users: [{ persona: "Freelancer", needs: ["Create invoices quickly"] }],
  jobs: [{ id: "J-01", statement: "Create and track invoices" }],
  requirements: [
    {
      id: "R-01",
      statement: "Create invoices",
      acceptance: ["User can create an invoice"],
      priority: 1,
    },
  ],
  non_goals: ["Time tracking"],
  open_questions: [],
};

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
      requirementIds: ["R-01"],
      acceptance: ["Can mark invoice paid"],
      filesHint: [],
      priority: 2,
      estimateRuns: 1,
    },
  ],
};

async function seedProject(
  opts: {
    prd?: PrdArtifact | string;
    stack?: StackArtifact;
    tasks?: TasksArtifact;
    readme?: string;
    rootPath?: string;
  } = {},
) {
  const dir = opts.rootPath ?? tempDir();
  const home = tempDir();
  const init = await initProject({
    rootPath: dir,
    name: "Invoice App",
    idea: "Create invoices for freelancers",
    outputLanguage: "en",
  });
  const opened = openProject(dir);
  try {
    const db = opened.dbHandle.db;
    const prd = opts.prd ?? prdContent;
    const stack = opts.stack ?? stackContent;
    const tasks = opts.tasks ?? tasksContent;
    await saveArtifactVersion(db, {
      projectId: init.project.id,
      kind: "prd",
      content: prd,
      source: "model",
      model: "openai/gpt-4.1",
      promptHash: "hash-prd",
    });
    await saveArtifactVersion(db, {
      projectId: init.project.id,
      kind: "stack",
      content: stack,
      source: "model",
      model: "openai/gpt-4.1",
      promptHash: "hash-stack",
    });
    await saveArtifactVersion(db, {
      projectId: init.project.id,
      kind: "tasks",
      content: tasks,
      source: "model",
      model: "openai/gpt-4.1",
      promptHash: "hash-tasks",
    });
    await replaceTasksForProject(db, init.project.id, tasks.tasks);
  } finally {
    opened.dbHandle.close();
  }

  if (opts.readme !== undefined) {
    mkdirSync(join(dir, "docs", "plan"), { recursive: true });
    writeFileSync(join(dir, "docs", "plan", "README.md"), opts.readme);
  }
  return { dir, home };
}

function readWritten(dir: string, relPath: string): string {
  return readFileSync(join(dir, relPath), "utf8");
}

describe("exportPlan markdown", () => {
  it("writes prd, stack, tasks and README with matching byte counts and preserves README", async () => {
    const { dir, home } = await seedProject({
      readme: "# My Notes\n\nKeep me.\n",
    });
    const result = await exportPlan({
      projectRoot: dir,
      format: "markdown",
      env: {},
      homeDir: home,
      now: new Date("2026-01-02T03:04:05.000Z"),
    });

    expect(result.format).toBe("markdown");
    expect(result.dryRun).toBe(false);
    expect(result.files.map((file) => file.path)).toEqual([
      "docs/plan/prd.md",
      "docs/plan/stack.md",
      "docs/plan/tasks.md",
      "docs/plan/README.md",
    ]);
    for (const file of result.files) {
      const content = readWritten(dir, file.path);
      expect(file.bytes).toBe(Buffer.byteLength(content, "utf8"));
      expect(file.bytes).toBeGreaterThan(0);
    }

    const prdMd = readWritten(dir, "docs/plan/prd.md");
    expect(prdMd).toContain("# Product Requirements Document");
    expect(prdMd).toContain("R-01");
    expect(prdMd).toContain("- [ ] User can create an invoice");
    const stackMd = readWritten(dir, "docs/plan/stack.md");
    expect(stackMd).toContain("Bun");
    expect(stackMd).toContain("Hono");
    const tasksMd = readWritten(dir, "docs/plan/tasks.md");
    expect(tasksMd).toContain("- [ ] **T-01** Create invoice");
    expect(tasksMd).toContain("flowchart TD");
    const readme = readWritten(dir, "docs/plan/README.md");
    expect(readme).toContain("# My Notes");
    expect(readme).toContain("Keep me.");
    expect(readme).toContain("<!-- >>> ekatools:plan >>> -->");
    expect(readme).toContain("[PRD](./prd.md)");

    const tampered = readme
      .replace(
        /(<!-- >>> ekatools:plan >>> -->)[\s\S]*?(<!-- <<< ekatools:plan <<< -->)/,
        "$1\nSTALE BLOCK\n$2",
      )
      .concat("\nEdited after export.\n");
    writeFileSync(join(dir, "docs", "plan", "README.md"), tampered);

    await exportPlan({ projectRoot: dir, format: "markdown", env: {}, homeDir: home });
    const preserved = readWritten(dir, "docs/plan/README.md");
    expect(preserved).toContain("# My Notes");
    expect(preserved).toContain("Keep me.");
    expect(preserved).toContain("Edited after export.");
    expect(preserved).not.toContain("STALE BLOCK");
    expect(preserved).toContain("[PRD](./prd.md)");
    expect(preserved.match(/<!-- >>> ekatools:plan >>> -->/g)).toHaveLength(1);
  });

  it("exports Markdown PRDs verbatim to markdown and json", async () => {
    const markdownPrd =
      "# Custom Invoice PRD\n\n## Summary\nShort.\n\n## Requirements\n\n### R-01: Create invoices\n- [ ] Can create\n";
    const { dir, home } = await seedProject({ prd: markdownPrd });

    await exportPlan({ projectRoot: dir, format: "markdown", env: {}, homeDir: home });
    expect(readWritten(dir, "docs/plan/prd.md")).toBe(markdownPrd);

    await exportPlan({ projectRoot: dir, format: "json", env: {}, homeDir: home });
    const bundle = planExportBundleSchema.parse(
      JSON.parse(readWritten(dir, ".ekatools/export/plan.json")),
    );
    expect(bundle.artifacts.prd).toBe(markdownPrd);
  });

  it("rejects output dirs that escape the project root through symlinks", async () => {
    const { dir, home } = await seedProject();
    const outside = tempDir();
    symlinkSync(outside, join(dir, "docs-link"));
    let caught: unknown;
    try {
      await exportPlan({
        projectRoot: dir,
        format: "markdown",
        outDir: "docs-link",
        env: {},
        homeDir: home,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EkaError);
    expect((caught as EkaError).code).toBe("VALIDATION_ERROR");
    expect((caught as EkaError).message).toMatch(/inside the project root|symlink/i);
    expect(readdirSync(outside)).toEqual([]);
  });

  it("supports a custom relative outDir and project paths with spaces/unicode", async () => {
    const base = tempDir();
    const spacedRoot = join(base, "eka proj ü");
    mkdirSync(spacedRoot, { recursive: true });
    const { home } = await seedProject({ rootPath: spacedRoot });
    const result = await exportPlan({
      projectRoot: spacedRoot,
      format: "markdown",
      outDir: "custom/plan docs",
      env: {},
      homeDir: home,
    });
    expect(result.files.map((file) => file.path)).toEqual([
      "custom/plan docs/prd.md",
      "custom/plan docs/stack.md",
      "custom/plan docs/tasks.md",
      "custom/plan docs/README.md",
    ]);
    for (const file of result.files) {
      expect(existsSync(join(spacedRoot, file.path))).toBe(true);
    }
  });
});

describe("exportPlan json", () => {
  it("writes a schema-valid bundle to .ekatools/export/plan.json", async () => {
    const { dir, home } = await seedProject();
    const now = new Date("2026-01-02T03:04:05.000Z");
    const result = await exportPlan({
      projectRoot: dir,
      format: "json",
      env: {},
      homeDir: home,
      now,
    });

    expect(result.format).toBe("json");
    expect(result.files).toHaveLength(1);
    expect(result.files[0]?.path).toBe(".ekatools/export/plan.json");
    const content = readWritten(dir, ".ekatools/export/plan.json");
    expect(result.files[0]?.bytes).toBe(Buffer.byteLength(content, "utf8"));
    expect(content.endsWith("\n")).toBe(true);
    const parsed: unknown = JSON.parse(content);
    expect(planExportBundleSchema.safeParse(parsed).success).toBe(true);
    const bundle = parsed as {
      exportedAt: string;
      project: Record<string, unknown>;
      tasksGraph: { order: string[] };
    };
    expect(bundle.exportedAt).toBe(now.toISOString());
    expect(bundle.project.name).toBe("Invoice App");
    expect("rootPath" in bundle.project).toBe(false);
    expect(bundle.tasksGraph.order).toEqual(["T-01", "T-02"]);
    expect(content).not.toContain(dir);
    expect(content).not.toContain(home);
  });

  it("does not write files on dryRun", async () => {
    const { dir, home } = await seedProject();
    const markdown = await exportPlan({
      projectRoot: dir,
      format: "markdown",
      outDir: "docs/dry-plan",
      dryRun: true,
      env: {},
      homeDir: home,
    });
    expect(markdown.dryRun).toBe(true);
    expect(markdown.files.map((file) => file.path)).toEqual([
      "docs/dry-plan/prd.md",
      "docs/dry-plan/stack.md",
      "docs/dry-plan/tasks.md",
      "docs/dry-plan/README.md",
    ]);
    expect(markdown.files.every((file) => file.bytes > 0)).toBe(true);
    expect(existsSync(join(dir, "docs", "dry-plan"))).toBe(false);

    const json = await exportPlan({
      projectRoot: dir,
      format: "json",
      dryRun: true,
      env: {},
      homeDir: home,
    });
    expect(json.files[0]?.path).toBe(".ekatools/export/plan.json");
    expect(existsSync(join(dir, ".ekatools", "export"))).toBe(false);
  });
});

describe("exportPlan policy checks", () => {
  it("blocks markdown and json export when an artifact contains a secret pattern", async () => {
    const secretPrd: PrdArtifact = {
      ...prdContent,
      requirements: [
        {
          id: "R-01",
          statement: "Manage keys sk-abcdefghijklmnopqrstuvwx",
          acceptance: ["User can create an invoice"],
          priority: 1,
        },
      ],
    };
    const { dir, home } = await seedProject({ prd: secretPrd });

    let mdCaught: unknown;
    try {
      await exportPlan({
        projectRoot: dir,
        format: "markdown",
        outDir: "docs/secret-out",
        env: {},
        homeDir: home,
      });
    } catch (error) {
      mdCaught = error;
    }
    expect(mdCaught).toBeInstanceOf(EkaError);
    const mdError = mdCaught as EkaError;
    expect(mdError.code).toBe("POLICY_SECRET_DETECTED");
    expect(mdError.message).toBe("Export blocked: potential secret detected");
    expect(mdError.remediation).toBe("Remove secrets from artifacts and retry.");
    const details = mdError.details as { findings?: Array<{ path: string; reasons: string[] }> };
    expect(details.findings?.[0]?.path).toBe("docs/secret-out/prd.md");
    expect((details.findings?.[0]?.reasons.length ?? 0) > 0).toBe(true);
    expect(existsSync(join(dir, "docs", "secret-out"))).toBe(false);

    let jsonCaught: unknown;
    try {
      await exportPlan({ projectRoot: dir, format: "json", env: {}, homeDir: home });
    } catch (error) {
      jsonCaught = error;
    }
    expect(jsonCaught).toBeInstanceOf(EkaError);
    expect((jsonCaught as EkaError).code).toBe("POLICY_SECRET_DETECTED");
    expect(existsSync(join(dir, ".ekatools", "export"))).toBe(false);
  });

  it("blocks export when a known provider key appears in an artifact", async () => {
    const providerKey = "super-secret-provider-key-123456";
    const secretPrd: PrdArtifact = {
      ...prdContent,
      problem: `Leaked key ${providerKey}`,
    };
    const { dir, home } = await seedProject({ prd: secretPrd });

    let caught: unknown;
    try {
      await exportPlan({
        projectRoot: dir,
        format: "markdown",
        env: { OPENAI_API_KEY: providerKey },
        homeDir: home,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EkaError);
    expect((caught as EkaError).code).toBe("POLICY_SECRET_DETECTED");
    expect(existsSync(join(dir, "docs", "plan"))).toBe(false);
  });

  it("throws when planning artifacts are missing", async () => {
    const dir = tempDir();
    const home = tempDir();
    await initProject({
      rootPath: dir,
      name: "Empty App",
      idea: "Nothing planned yet",
      outputLanguage: "en",
    });
    let caught: unknown;
    try {
      await exportPlan({ projectRoot: dir, format: "markdown", env: {}, homeDir: home });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EkaError);
    const error = caught as EkaError;
    expect(["NOT_FOUND", "VALIDATION_ERROR"]).toContain(error.code);
    expect(error.remediation).toContain("eka plan");
    expect(existsSync(join(dir, "docs", "plan"))).toBe(false);
  });
});
