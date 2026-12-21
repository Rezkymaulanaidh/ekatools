import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  assembleContext,
  COMPACT_AFTER_RATIO,
  fileExists,
  worktreeFilePaths,
} from "../../src/agent/context";
import { runGit } from "../../src/workspace/git";
import { makeGitRepo, makeTempDir, removeDir } from "../helpers";

const dirs: string[] = [];

function setup(): string {
  const dir = makeTempDir("ekatools-context-");
  makeGitRepo(dir);
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) removeDir(dir);
});

function baseTask() {
  return {
    id: "T-01",
    title: "Add line items",
    description: "Implement the line item editor.",
    acceptance: ["Add a line item", "Totals update"],
  };
}

describe("assembleContext", () => {
  it("always includes acceptance criteria verbatim", () => {
    const result = assembleContext({ worktree: setup(), task: baseTask() });
    expect(result.prompt).toContain("- Add a line item");
    expect(result.prompt).toContain("- Totals update");
  });

  it("includes review notes when present", () => {
    const result = assembleContext({
      worktree: setup(),
      task: baseTask(),
      reviewNotes: ["Reuse the existing Button component."],
    });
    expect(result.prompt).toContain("Reuse the existing Button component.");
    expect(result.prompt).toContain("Review notes");
  });

  it("inlines hinted files that exist and skips missing ones", () => {
    const worktree = setup();
    writeFileSync(join(worktree, "src.ts"), "export const a = 1;\n");
    const result = assembleContext({
      worktree,
      task: { ...baseTask(), filesHint: ["src.ts", "missing.ts"] },
    });
    expect(result.files).toHaveLength(1);
    expect(result.files[0]?.path).toBe("src.ts");
    expect(result.prompt).toContain("export const a = 1;");
    expect(result.prompt).not.toContain("missing.ts ---");
  });

  it("skips binary and oversized files", () => {
    const worktree = setup();
    writeFileSync(join(worktree, "bin.dat"), Buffer.from([0, 1, 2, 0]));
    writeFileSync(join(worktree, "big.txt"), "x".repeat(30 * 1024));
    const result = assembleContext({
      worktree,
      task: { ...baseTask(), filesHint: ["bin.dat", "big.txt"] },
      maxFileBytes: 20 * 1024,
    });
    expect(result.files).toHaveLength(0);
  });

  it("marks compaction only past the ratio and keeps recent observations", () => {
    const observations = Array.from({ length: 10 }, (_, index) => ({
      summary: `obs ${index}`,
      at: index,
    }));
    const base = { worktree: setup(), task: baseTask(), observations };
    const compacted = assembleContext({
      ...base,
      contextWindowTokens: 100,
      usedTokens: 80,
    });
    expect(compacted.compacted).toBe(true);
    expect(compacted.prompt).toContain("(earlier) obs 0");
    expect(compacted.prompt).toContain("- obs 9");
    expect(compacted.prompt).not.toContain("- obs 0\n");
    const notCompacted = assembleContext({
      ...base,
      contextWindowTokens: 100,
      usedTokens: 50,
    });
    expect(notCompacted.compacted).toBe(false);
    expect(COMPACT_AFTER_RATIO).toBe(0.6);
  });

  it("never trims acceptance criteria even when compacted", () => {
    const observations = Array.from({ length: 12 }, (_, index) => ({
      summary: `obs ${index}`,
      at: index,
    }));
    const result = assembleContext({
      worktree: setup(),
      task: baseTask(),
      observations,
      reviewNotes: ["Keep this note."],
      contextWindowTokens: 100,
      usedTokens: 95,
    });
    expect(result.prompt).toContain("- Add a line item");
    expect(result.prompt).toContain("- Totals update");
    expect(result.prompt).toContain("Keep this note.");
  });

  it("lists tracked files and working tree status", () => {
    const worktree = setup();
    writeFileSync(join(worktree, "src.ts"), "x");
    const result = assembleContext({ worktree, task: baseTask() });
    expect(result.prompt).toContain("src.ts");
    expect(result.prompt).toContain("Tracked files");
  });
});

describe("worktree helpers", () => {
  it("lists tracked file paths relative to the worktree", () => {
    const worktree = setup();
    mkdirSync(join(worktree, "src"), { recursive: true });
    writeFileSync(join(worktree, "src", "a.ts"), "x");
    runGit(["add", "src/a.ts"], { cwd: worktree });
    runGit(["-c", "commit.gpgsign=false", "commit", "-m", "add a.ts"], { cwd: worktree });
    const paths = worktreeFilePaths(worktree);
    expect(paths).toContain(join("src", "a.ts"));
    expect(fileExists(worktree, join("src", "a.ts"))).toBe(true);
    expect(fileExists(worktree, "nope.ts")).toBe(false);
  });
});
