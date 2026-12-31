import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { seedProject } from "./fixtures";
import { parseErrorOutput, parseJsonOutput, runEka, tempDir } from "./helpers";

const cleanupPaths: string[] = [];

afterEach(() => {
  const saved = cleanupPaths.splice(0);
  for (const path of saved) {
    if (path.length > 0) Bun.spawnSync(["rm", "-rf", path]);
  }
});

describe("cli github", () => {
  it("builds a pull request body and sync definitions from a task", async () => {
    const seeded = await seedProject();
    cleanupPaths.push(seeded.dir, seeded.homeDir);
    const pr = await runEka(
      ["github", "pr-body", "T-01", "--title", "Custom PR", "--draft", "--json"],
      { cwd: seeded.dir, homeDir: seeded.homeDir, env: {} },
    );
    expect(pr.code).toBe(0);
    expect(pr.stderr).toBe("");
    const prBody = parseJsonOutput<{
      taskId: string;
      title: string;
      body: string;
      draft: boolean;
    }>(pr.stdout);
    expect(prBody.taskId).toBe("T-01");
    expect(prBody.title).toBe("Custom PR");
    expect(prBody.draft).toBe(true);
    expect(prBody.body).toContain("Requirements: R-01");
    expect(prBody.body).toContain("- [ ] Can create an invoice");
    expect(prBody.body).toContain("Created with ekatools.");

    const defs = await runEka(["github", "sync-definitions", "--task", "T-01", "--json"], {
      cwd: seeded.dir,
      homeDir: seeded.homeDir,
      env: {},
    });
    expect(defs.code).toBe(0);
    const defsBody = parseJsonOutput<{
      repository: string | null;
      autoPullRequest: boolean;
      issueImport: boolean;
      checks: { enabled: boolean; provider: string; context: string };
      reviews: { enabled: boolean; provider: string; source: string };
      pullRequest: { title: string; body: string; draft: boolean };
    }>(defs.stdout);
    expect(defsBody).toEqual(
      expect.objectContaining({
        repository: null,
        autoPullRequest: false,
        issueImport: true,
        checks: expect.objectContaining({ enabled: true, provider: "github-checks" }),
        reviews: expect.objectContaining({ enabled: true, provider: "github-review-comments" }),
        pullRequest: expect.objectContaining({ title: "T-01: Create invoice" }),
      }),
    );
  });

  it("imports a GitHub issue using gh and reports malformed references", async () => {
    const seeded = await seedProject();
    cleanupPaths.push(seeded.dir, seeded.homeDir);
    const binDir = tempDir("ekatools-cli-gh-bin-");
    const ghPath = join(binDir, "gh");
    mkdirSync(binDir, { recursive: true });
    writeFileSync(
      ghPath,
      `#!/bin/sh\ncat <<'JSON'\n{"number":7,"title":"Fix login","body":"Users cannot log in.","url":"https://github.com/acme/demo/issues/7","labels":[{"name":"bug"}]}\nJSON\n`,
    );
    chmodSync(ghPath, 0o755);
    const previousPath = process.env.PATH ?? "";
    process.env.PATH = `${binDir}:${previousPath}`;
    try {
      const imported = await runEka(["github", "issue", "acme/demo#7", "--json"], {
        cwd: seeded.dir,
        homeDir: seeded.homeDir,
        env: {},
      });
      expect(imported.code).toBe(0);
      expect(imported.stderr).toBe("");
      const body = parseJsonOutput<{
        issue: { repository: string; number: number; title: string; labels: string[] };
        task: { id: string; title: string; description: string; acceptance: string[] };
      }>(imported.stdout);
      expect(body.issue).toMatchObject({
        repository: "acme/demo",
        number: 7,
        title: "Fix login",
        labels: ["bug"],
      });
      expect(body.task.title).toBe("#7 Fix login");
      expect(body.task.description).toContain("Users cannot log in.");
      expect(body.task.description).toContain("Labels: bug");
      expect(body.task.acceptance[0]).toContain("GitHub issue #7");

      const invalid = await runEka(["github", "issue", "not-an-issue", "--json"], {
        cwd: seeded.dir,
        homeDir: seeded.homeDir,
        env: {},
      });
      expect(invalid.code).toBe(1);
      expect(parseErrorOutput(invalid.stderr).error.code).toBe("VALIDATION_ERROR");
    } finally {
      process.env.PATH = previousPath;
    }
  });
});
