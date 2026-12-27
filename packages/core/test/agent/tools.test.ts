import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { AgentTool } from "../../src/agent/runner";
import { beginStep, createAgentTools, getTool } from "../../src/agent/tools";
import { makeGitRepo, makeTempDir, removeDir } from "../helpers";

function must(tools: AgentTool[], name: string): AgentTool {
  const tool = getTool(tools, name);
  if (!tool) throw new Error(`Tool ${name} not found`);
  return tool;
}

const dirs: string[] = [];
function tempDir(prefix = "ekatools-tools-"): string {
  const dir = makeTempDir(prefix);
  dirs.push(dir);
  return dir;
}

function setup(): { worktree: string; cleanup: () => void } {
  const worktree = tempDir();
  makeGitRepo(worktree);
  return { worktree, cleanup: () => removeDir(worktree) };
}

function toolsFor(worktree: string) {
  return createAgentTools({ worktree });
}

describe("path jail", () => {
  it("rejects traversal, absolute, NUL and backslash paths for every path tool", async () => {
    const { worktree, cleanup } = setup();
    try {
      const tools = toolsFor(worktree);
      for (const bad of ["../outside", "/etc/passwd", "a\0b", "a\\b", "..", "src/../../x"]) {
        const read = await must(tools, "read_file").execute({ path: bad }, { worktree });
        expect(read.ok, `read_file ${bad}`).toBe(false);
        const write = await must(tools, "write_file").execute(
          { path: bad, content: "x" },
          { worktree },
        );
        expect(write.ok, `write_file ${bad}`).toBe(false);
      }
    } finally {
      cleanup();
    }
  });

  it("rejects symlinks that escape the worktree", async () => {
    const { worktree, cleanup } = setup();
    const outside = tempDir();
    try {
      writeFileSync(join(outside, "secret.txt"), "top secret");
      symlinkSync(join(outside, "secret.txt"), join(worktree, "leak.txt"));
      const tools = toolsFor(worktree);
      const result = await must(tools, "read_file").execute({ path: "leak.txt" }, { worktree });
      expect(result.ok).toBe(false);
      expect(result.output).toBeUndefined();
    } finally {
      cleanup();
      removeDir(outside);
    }
  });

  it("rejects writes through dangling or escaping symlinks", async () => {
    const { worktree, cleanup } = setup();
    const outside = tempDir();
    try {
      const victim = join(outside, "victim.txt");
      symlinkSync(victim, join(worktree, "dangling.txt"));
      const tools = toolsFor(worktree);
      const result = await must(tools, "write_file").execute(
        { path: "dangling.txt", content: "payload" },
        { worktree },
      );
      expect(result.ok).toBe(false);
      expect(existsSync(victim)).toBe(false);
    } finally {
      cleanup();
      removeDir(outside);
    }
  });

  it("allows paths inside the worktree", async () => {
    const { worktree, cleanup } = setup();
    try {
      mkdirSync(join(worktree, "src"), { recursive: true });
      writeFileSync(join(worktree, "src", "a.ts"), "hello");
      const tools = toolsFor(worktree);
      const result = await must(tools, "read_file").execute({ path: "src/a.ts" }, { worktree });
      expect(result.ok).toBe(true);
    } finally {
      cleanup();
    }
  });
});

describe("read_file", () => {
  it("returns numbered content and honors line ranges", async () => {
    const { worktree, cleanup } = setup();
    try {
      writeFileSync(join(worktree, "a.txt"), "one\ntwo\nthree\n");
      const tools = toolsFor(worktree);
      const full = await must(tools, "read_file").execute({ path: "a.txt" }, { worktree });
      expect(full.ok).toBe(true);
      expect(full.output).toContain("1: one");
      expect(full.output).toContain("3: three");
      const ranged = await must(tools, "read_file").execute(
        { path: "a.txt", startLine: 2, endLine: 2 },
        { worktree },
      );
      expect(ranged.output).toBe("2: two");
    } finally {
      cleanup();
    }
  });

  it("caps output at 200KB", async () => {
    const { worktree, cleanup } = setup();
    try {
      writeFileSync(join(worktree, "big.txt"), "x".repeat(300_000));
      const tools = toolsFor(worktree);
      const result = await must(tools, "read_file").execute({ path: "big.txt" }, { worktree });
      expect(result.ok).toBe(false);
      expect(result.summary).toMatch(/200 KB|too large/i);
    } finally {
      cleanup();
    }
  });

  it("enforces 20 files per step", async () => {
    const { worktree, cleanup } = setup();
    try {
      for (let i = 0; i < 25; i += 1) {
        writeFileSync(join(worktree, `f${i}.txt`), "x");
      }
      const tools = toolsFor(worktree);
      beginStep(tools);
      const tool = must(tools, "read_file");
      let last: Awaited<ReturnType<AgentTool["execute"]>> | undefined;
      for (let i = 0; i < 21; i += 1) {
        last = await tool.execute({ path: `f${i}.txt` }, { worktree });
      }
      expect(last?.ok).toBe(false);
      expect(last?.summary).toMatch(/20 files|per step/i);
    } finally {
      cleanup();
    }
  });

  it("fails loudly on a missing file", async () => {
    const { worktree, cleanup } = setup();
    try {
      const tools = toolsFor(worktree);
      const result = await must(tools, "read_file").execute({ path: "missing.txt" }, { worktree });
      expect(result.ok).toBe(false);
    } finally {
      cleanup();
    }
  });
});

describe("list_dir", () => {
  it("lists a tree with depth and skips ignored directories", async () => {
    const { worktree, cleanup } = setup();
    try {
      mkdirSync(join(worktree, "src", "nested", "deep"), { recursive: true });
      mkdirSync(join(worktree, "node_modules", "pkg"), { recursive: true });
      writeFileSync(join(worktree, "src", "a.ts"), "x");
      writeFileSync(join(worktree, "node_modules", "pkg", "index.js"), "x");
      const tools = toolsFor(worktree);
      const result = await must(tools, "list_dir").execute({ path: ".", depth: 2 }, { worktree });
      expect(result.ok).toBe(true);
      expect(result.output).toContain("src");
      expect(result.output).toContain("a.ts");
      expect(result.output).toContain("nested");
      expect(result.output).not.toContain("deep");
      expect(result.output).not.toContain("node_modules");
    } finally {
      cleanup();
    }
  });

  it("caps at 500 entries", async () => {
    const { worktree, cleanup } = setup();
    try {
      mkdirSync(join(worktree, "many"), { recursive: true });
      for (let i = 0; i < 600; i += 1) {
        writeFileSync(join(worktree, "many", `f${i}.txt`), "x");
      }
      const tools = toolsFor(worktree);
      const result = await must(tools, "list_dir").execute(
        { path: "many", depth: 1 },
        { worktree },
      );
      expect(result.ok).toBe(true);
      expect(result.summary).toMatch(/500/);
    } finally {
      cleanup();
    }
  });
});

describe("search", () => {
  it("finds matches with path:line output", async () => {
    const { worktree, cleanup } = setup();
    try {
      writeFileSync(join(worktree, "a.ts"), "alpha\nbeta\n");
      writeFileSync(join(worktree, "b.ts"), "beta again\n");
      const tools = toolsFor(worktree);
      const result = await must(tools, "search").execute({ pattern: "beta" }, { worktree });
      expect(result.ok).toBe(true);
      expect(result.output).toContain("a.ts:2");
      expect(result.output).toContain("b.ts:1");
    } finally {
      cleanup();
    }
  });

  it("caps matches at maxResults and honors glob", async () => {
    const { worktree, cleanup } = setup();
    try {
      for (let i = 0; i < 30; i += 1) {
        writeFileSync(join(worktree, `f${i}.ts`), "needle\n");
      }
      writeFileSync(join(worktree, "skip.txt"), "needle\n");
      const tools = toolsFor(worktree);
      const capped = await must(tools, "search").execute({ pattern: "needle", maxResults: 5 });
      expect(capped.output?.split("\n").length).toBeLessThanOrEqual(6);
      const globbed = await must(tools, "search").execute({
        pattern: "needle",
        glob: "*.ts",
        maxResults: 100,
      });
      expect(globbed.output).not.toContain("skip.txt");
    } finally {
      cleanup();
    }
  });
});

describe("write_file and edit_file", () => {
  it("creates and overwrites files, creating parent dirs", async () => {
    const { worktree, cleanup } = setup();
    try {
      const tools = toolsFor(worktree);
      const created = await must(tools, "write_file").execute({
        path: "src/new/file.ts",
        content: "export {};\n",
      });
      expect(created.ok).toBe(true);
      expect(readFileSync(join(worktree, "src/new/file.ts"), "utf8")).toContain("export {}");
      await must(tools, "write_file").execute(
        { path: "src/new/file.ts", content: "v2" },
        { worktree },
      );
      expect(readFileSync(join(worktree, "src/new/file.ts"), "utf8")).toBe("v2");
    } finally {
      cleanup();
    }
  });

  it("rejects content over 1MB", async () => {
    const { worktree, cleanup } = setup();
    try {
      const tools = toolsFor(worktree);
      const result = await must(tools, "write_file").execute({
        path: "big.txt",
        content: "x".repeat(1_048_577),
      });
      expect(result.ok).toBe(false);
    } finally {
      cleanup();
    }
  });

  it("replaces an exact string and fails loudly when not found", async () => {
    const { worktree, cleanup } = setup();
    try {
      writeFileSync(join(worktree, "a.txt"), "hello world\n");
      const tools = toolsFor(worktree);
      const edit = await must(tools, "edit_file").execute({
        path: "a.txt",
        old: "world",
        new: "there",
      });
      expect(edit.ok).toBe(true);
      expect(readFileSync(join(worktree, "a.txt"), "utf8")).toBe("hello there\n");
      const miss = await must(tools, "edit_file").execute({
        path: "a.txt",
        old: "nope",
        new: "x",
      });
      expect(miss.ok).toBe(false);
      expect(miss.summary).toMatch(/not found/i);
    } finally {
      cleanup();
    }
  });

  it("rejects diffs over 200KB", async () => {
    const { worktree, cleanup } = setup();
    try {
      writeFileSync(join(worktree, "a.txt"), "old");
      const tools = toolsFor(worktree);
      const result = await must(tools, "edit_file").execute({
        path: "a.txt",
        old: "old",
        new: "x".repeat(204_801),
      });
      expect(result.ok).toBe(false);
      expect(result.summary).toMatch(/200 KB|too large/i);
    } finally {
      cleanup();
    }
  });
});

describe("run_command", () => {
  it("captures stdout, stderr and exit code", async () => {
    const { worktree, cleanup } = setup();
    try {
      const tools = toolsFor(worktree);
      const ok = await must(tools, "run_command").execute({ command: "echo hello" }, { worktree });
      expect(ok.ok).toBe(true);
      expect(ok.exitCode).toBe(0);
      expect(ok.output).toContain("hello");
      const fail = await must(tools, "run_command").execute({ command: "echo err >&2; exit 3" });
      expect(fail.ok).toBe(false);
      expect(fail.exitCode).toBe(3);
      expect(fail.output).toContain("err");
    } finally {
      cleanup();
    }
  });

  it("runs inside the worktree by default", async () => {
    const { worktree, cleanup } = setup();
    try {
      writeFileSync(join(worktree, "marker.txt"), "here");
      const tools = toolsFor(worktree);
      const result = await must(tools, "run_command").execute({ command: "cat marker.txt" });
      expect(result.output).toContain("here");
    } finally {
      cleanup();
    }
  });

  it("kills the process on timeout", async () => {
    const { worktree, cleanup } = setup();
    try {
      const tools = toolsFor(worktree);
      const result = await must(tools, "run_command").execute({
        command: "sleep 30",
        timeout: 1,
      });
      expect(result.ok).toBe(false);
      expect(result.summary).toMatch(/timed out/i);
    } finally {
      cleanup();
    }
  });

  it("caps output at 1MB", async () => {
    const { worktree, cleanup } = setup();
    try {
      const tools = toolsFor(worktree);
      const result = await must(tools, "run_command").execute({
        command: "head -c 2000000 /dev/zero | tr '\\0' 'x'",
      });
      expect(result.ok).toBe(true);
      expect((result.output ?? "").length).toBeLessThanOrEqual(1_048_576);
      expect((result.output ?? "").length).toBeGreaterThan(1_000_000);
    } finally {
      cleanup();
    }
  });

  it("rejects cwd escapes", async () => {
    const { worktree, cleanup } = setup();
    try {
      const tools = toolsFor(worktree);
      const result = await must(tools, "run_command").execute({
        command: "echo hi",
        cwd: "../outside",
      });
      expect(result.ok).toBe(false);
    } finally {
      cleanup();
    }
  });
});

describe("run_tests", () => {
  it("detects the test command from package.json", async () => {
    const { worktree, cleanup } = setup();
    try {
      writeFileSync(
        join(worktree, "package.json"),
        JSON.stringify({ name: "t", scripts: { test: "bun test" } }),
      );
      writeFileSync(
        join(worktree, "a.test.ts"),
        'import { it, expect } from "bun:test";\nit("x", () => expect(1).toBe(1));\n',
      );
      const tools = createAgentTools({ worktree });
      const result = await must(tools, "run_tests").execute({}, { worktree });
      expect(result.ok).toBe(true);
      expect(result.output?.toLowerCase()).toContain("pass");
    } finally {
      cleanup();
    }
  });

  it("falls back to a harmless probe when no test runner is detected", async () => {
    const { worktree, cleanup } = setup();
    try {
      const tools = toolsFor(worktree);
      const result = await must(tools, "run_tests").execute({}, { worktree });
      expect(result.ok).toBe(false);
      expect(result.summary).toMatch(/no test|detect/i);
    } finally {
      cleanup();
    }
  });

  it("quotes the filter so shell metacharacters cannot execute and rejects NUL", async () => {
    const { worktree, cleanup } = setup();
    try {
      const marker = join(worktree, "injected");
      const filter = `x'; touch ${marker}; echo '`;
      const tools = createAgentTools({ worktree, testCommand: "echo" });
      const result = await must(tools, "run_tests").execute({ filter }, { worktree });
      expect(result.ok).toBe(true);
      expect(result.output).toContain(filter);
      expect(existsSync(marker)).toBe(false);

      const nul = await must(tools, "run_tests").execute({ filter: "bad\0filter" }, { worktree });
      expect(nul.ok).toBe(false);
      expect(nul.summary).toMatch(/Invalid test filter/i);
    } finally {
      cleanup();
    }
  });
});

describe("git_status", () => {
  it("reports status and diff stat read-only", async () => {
    const { worktree, cleanup } = setup();
    try {
      writeFileSync(join(worktree, "new.txt"), "new\n");
      const tools = toolsFor(worktree);
      const result = await must(tools, "git_status").execute({}, { worktree });
      expect(result.ok).toBe(true);
      expect(result.output).toContain("new.txt");
    } finally {
      cleanup();
    }
  });
});

describe("finish", () => {
  it("returns ok with the summary", async () => {
    const { worktree, cleanup } = setup();
    try {
      const tools = toolsFor(worktree);
      const result = await must(tools, "finish").execute({
        summary: "did the thing",
        testsRun: true,
        risks: ["none"],
      });
      expect(result.ok).toBe(true);
      expect(result.summary).toContain("did the thing");
    } finally {
      cleanup();
    }
  });
});
