import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExportResult, PrdArtifact } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { prdContent, seedProject } from "./fixtures";
import { cleanupDirs, parseErrorOutput, parseJsonOutput, runEka } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

describe("cli export", () => {
  it("exports markdown to a custom spaced directory as json", async () => {
    const seeded = await seedProject();
    const result = await runEka(["export", "--format", "markdown", "--out", "out dir", "--json"], {
      cwd: seeded.dir,
      homeDir: seeded.homeDir,
      env: {},
    });
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    const exported = parseJsonOutput<ExportResult>(result.stdout);
    expect(exported.format).toBe("markdown");
    expect(exported.dryRun).toBe(false);
    expect(exported.files.map((file) => file.path)).toEqual([
      "out dir/prd.md",
      "out dir/stack.md",
      "out dir/tasks.md",
      "out dir/README.md",
    ]);
    for (const file of exported.files) {
      expect(file.bytes).toBeGreaterThan(0);
      expect(existsSync(join(seeded.dir, file.path))).toBe(true);
    }
  });

  it("defaults to markdown in docs/plan and supports json format", async () => {
    const seeded = await seedProject();
    const markdown = await runEka(["export", "--json"], {
      cwd: seeded.dir,
      homeDir: seeded.homeDir,
      env: {},
    });
    expect(markdown.code).toBe(0);
    const md = parseJsonOutput<ExportResult>(markdown.stdout);
    expect(md.format).toBe("markdown");
    expect(md.files[0]?.path).toBe("docs/plan/prd.md");
    expect(readFileSync(join(seeded.dir, "docs", "plan", "tasks.md"), "utf8")).toContain("T-01");

    const json = await runEka(["export", "--format", "json", "--json"], {
      cwd: seeded.dir,
      homeDir: seeded.homeDir,
      env: {},
    });
    expect(json.code).toBe(0);
    const bundle = parseJsonOutput<ExportResult>(json.stdout);
    expect(bundle.format).toBe("json");
    expect(bundle.files).toHaveLength(1);
    expect(bundle.files[0]?.path).toBe(".ekatools/export/plan.json");
    const exportedFile = JSON.parse(
      readFileSync(join(seeded.dir, ".ekatools", "export", "plan.json"), "utf8"),
    ) as { artifacts: { prd: { problem: string } } };
    expect(exportedFile.artifacts.prd.problem).toBe(prdContent.problem);
  });

  it("prints a human summary with file paths, bytes and dry run marker", async () => {
    const seeded = await seedProject();
    const result = await runEka(["export", "--format", "markdown", "--dry-run"], {
      cwd: seeded.dir,
      homeDir: seeded.homeDir,
      env: {},
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("docs/plan/prd.md");
    expect(result.stdout).toContain("docs/plan/tasks.md");
    expect(result.stdout).toMatch(/dry run/i);
    expect(result.stdout).toMatch(/\d+\s*bytes/i);
    expect(existsSync(join(seeded.dir, "docs", "plan", "prd.md"))).toBe(false);
  });

  it("does not write files on --dry-run json", async () => {
    const seeded = await seedProject();
    const result = await runEka(["export", "--dry-run", "--json"], {
      cwd: seeded.dir,
      homeDir: seeded.homeDir,
      env: {},
    });
    expect(result.code).toBe(0);
    const exported = parseJsonOutput<ExportResult>(result.stdout);
    expect(exported.dryRun).toBe(true);
    expect(existsSync(join(seeded.dir, "docs", "plan", "prd.md"))).toBe(false);
  });

  it("refuses to export files containing secrets and writes nothing", async () => {
    const secretPrd: PrdArtifact = {
      ...prdContent,
      problem: "Leaked key sk-abcdefghijklmnopqrstuvwxyz123456 here",
    };
    const seeded = await seedProject({ prd: secretPrd });
    const result = await runEka(["export", "--format", "markdown", "--json"], {
      cwd: seeded.dir,
      homeDir: seeded.homeDir,
      env: {},
    });
    expect(result.code).toBe(4);
    expect(result.stdout).toBe("");
    const error = parseErrorOutput(result.stderr);
    expect(error.error.code).toBe("POLICY_SECRET_DETECTED");
    expect(existsSync(join(seeded.dir, "docs", "plan", "prd.md"))).toBe(false);
    expect(existsSync(join(seeded.dir, "docs", "plan"))).toBe(false);
  });

  it("returns exported usage error when artifacts are missing", async () => {
    const seeded = await seedProject();
    const { rmSync } = await import("node:fs");
    rmSync(seeded.dir, { recursive: true, force: true });
    const result = await runEka(["export", "--json"], {
      cwd: seeded.dir,
      homeDir: seeded.homeDir,
      env: {},
    });
    expect(result.code).toBe(1);
    expect(parseErrorOutput(result.stderr).error.code).toBe("NOT_FOUND");
  });
});
