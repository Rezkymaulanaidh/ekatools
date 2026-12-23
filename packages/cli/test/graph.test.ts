import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { GraphResponse } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { seedProject } from "./fixtures";
import { cleanupDirs, parseErrorOutput, parseJsonOutput, runEka, tempDir } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

async function seededWithSources(): Promise<{ dir: string; homeDir: string }> {
  const seeded = await seedProject();
  mkdirSync(join(seeded.dir, "src"), { recursive: true });
  writeFileSync(join(seeded.dir, "src", "a.ts"), `import { b } from "./b";\nexport const a = b;\n`);
  writeFileSync(join(seeded.dir, "src", "b.ts"), `export const b = 1;\n`);
  return { dir: seeded.dir, homeDir: seeded.homeDir };
}

describe("cli graph", () => {
  it("prints both mermaid blocks by default", async () => {
    const { dir, homeDir } = await seededWithSources();
    const result = await runEka(["graph"], { cwd: dir, homeDir });
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("```mermaid");
    expect(result.stdout).toContain("flowchart TD");
    expect(result.stdout).toContain("T_02 --> T_01");
    expect(result.stdout).toContain("flowchart LR");
    expect(result.stdout).toContain("src_a_ts --> src_b_ts");
  });

  it("filters with --kind task and --kind module", async () => {
    const { dir, homeDir } = await seededWithSources();
    const taskOnly = await runEka(["graph", "--kind", "task"], { cwd: dir, homeDir });
    expect(taskOnly.code).toBe(0);
    expect(taskOnly.stdout).toContain("flowchart TD");
    expect(taskOnly.stdout).not.toContain("flowchart LR");

    const moduleOnly = await runEka(["graph", "--kind", "module"], { cwd: dir, homeDir });
    expect(moduleOnly.code).toBe(0);
    expect(moduleOnly.stdout).toContain("flowchart LR");
    expect(moduleOnly.stdout).not.toContain("flowchart TD");
  });

  it("prints the graph DTO with --json", async () => {
    const { dir, homeDir } = await seededWithSources();
    const result = await runEka(["graph", "--json"], { cwd: dir, homeDir });
    expect(result.code).toBe(0);
    const body = parseJsonOutput<GraphResponse>(result.stdout);
    expect(body.task?.mermaid).toContain("flowchart TD");
    expect(body.task?.progress.total).toBe(2);
    expect(body.task?.progress.nextTask).toBeNull();
    expect(body.module?.mermaid).toContain("flowchart LR");
    expect(body.module?.nodeCount).toBeGreaterThanOrEqual(2);
  });

  it("prints the graph DTO with --format json", async () => {
    const { dir, homeDir } = await seededWithSources();
    const result = await runEka(["graph", "--format", "json", "--kind", "task"], {
      cwd: dir,
      homeDir,
    });
    expect(result.code).toBe(0);
    const body = parseJsonOutput<GraphResponse>(result.stdout);
    expect(body.task).toBeDefined();
    expect(body.module).toBeUndefined();
  });

  it("rejects an invalid kind", async () => {
    const { dir, homeDir } = await seededWithSources();
    const result = await runEka(["graph", "--kind", "bogus", "--json"], { cwd: dir, homeDir });
    expect(result.code).toBe(1);
    expect(parseErrorOutput(result.stderr).error.code).toBe("VALIDATION_ERROR");
  });

  it("rejects an invalid format", async () => {
    const { dir, homeDir } = await seededWithSources();
    const result = await runEka(["graph", "--format", "svg", "--json"], { cwd: dir, homeDir });
    expect(result.code).toBe(1);
    expect(parseErrorOutput(result.stderr).error.code).toBe("VALIDATION_ERROR");
  });

  it("requires an initialized project", async () => {
    const dir = tempDir();
    const result = await runEka(["graph", "--json"], { cwd: dir });
    expect(result.code).toBe(1);
    expect(parseErrorOutput(result.stderr).error.code).toBe("NOT_FOUND");
  });
});
