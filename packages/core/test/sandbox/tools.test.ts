import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createAgentTools, getTool } from "../../src/agent/tools";
import type { CommandRunInput, CommandRunner } from "../../src/sandbox/command-runner";
import { makeTempDir, removeDir } from "../helpers";

const dirs: string[] = [];

function tempWorktree(): string {
  const dir = makeTempDir("ekatools-sandbox-tools-");
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) removeDir(dir);
});

describe("createAgentTools command runner injection", () => {
  it("routes run_command and run_tests through the injected runner", async () => {
    const worktree = tempWorktree();
    mkdirSync(join(worktree, "sub"));
    writeFileSync(
      join(worktree, "package.json"),
      JSON.stringify({ scripts: { test: "vitest run" } }),
    );
    const calls: CommandRunInput[] = [];
    const runner: CommandRunner = async (input) => {
      calls.push(input);
      return { ok: true, exitCode: 0, output: "runner-out", timedOut: false };
    };
    const tools = createAgentTools({ worktree, commandRunner: runner });
    const runCommand = getTool(tools, "run_command")!;
    const result = await runCommand.execute({ command: "echo hi", cwd: "sub" });
    expect(result).toMatchObject({
      ok: true,
      summary: "Command exited with code 0",
      output: "runner-out",
    });
    expect(calls[0]).toMatchObject({
      command: "echo hi",
      cwd: join(worktree, "sub"),
      timeoutSeconds: 120,
    });

    const runTests = getTool(tools, "run_tests")!;
    const testResult = await runTests.execute({});
    expect(testResult.ok).toBe(true);
    expect(calls[1]).toMatchObject({
      command: "vitest run",
      cwd: worktree,
      timeoutSeconds: 600,
    });
  });

  it("keeps file tools on host paths and never routes them through the runner", async () => {
    const worktree = tempWorktree();
    let calls = 0;
    const tools = createAgentTools({
      worktree,
      commandRunner: async () => {
        calls += 1;
        return { ok: true, exitCode: 0, output: "", timedOut: false };
      },
    });
    const write = getTool(tools, "write_file")!;
    const read = getTool(tools, "read_file")!;
    await write.execute({ path: "docs/a.md", content: "# hello" });
    const readResult = await read.execute({ path: "docs/a.md" });
    expect(calls).toBe(0);
    expect(readResult.output).toContain("# hello");
  });

  it("does not invoke the runner for cwd escaping the worktree", async () => {
    const worktree = tempWorktree();
    let calls = 0;
    const tools = createAgentTools({
      worktree,
      commandRunner: async () => {
        calls += 1;
        return { ok: true, exitCode: 0, output: "", timedOut: false };
      },
    });
    const runCommand = getTool(tools, "run_command")!;
    const result = await runCommand.execute({ command: "pwd", cwd: "../outside" });
    expect(result.ok).toBe(false);
    expect(result.summary).toMatch(/escapes|outside|absolute/i);
    expect(calls).toBe(0);
  });

  it("maps timeout and abort output summaries from the runner result", async () => {
    const worktree = tempWorktree();
    const tools = createAgentTools({
      worktree,
      commandRunner: async () => ({
        ok: false,
        exitCode: 143,
        output: "",
        timedOut: true,
      }),
    });
    const runCommand = getTool(tools, "run_command")!;
    const result = await runCommand.execute({ command: "sleep 99", timeout: 5 });
    expect(result.ok).toBe(false);
    expect(result.summary).toMatch(/timed out/i);
  });

  it("still runs host commands when no runner is injected", async () => {
    const worktree = tempWorktree();
    const tools = createAgentTools({ worktree });
    const runCommand = getTool(tools, "run_command")!;
    const result = await runCommand.execute({ command: "printf default-host" });
    expect(result.ok).toBe(true);
    expect(result.output).toBe("default-host");
  });
});
