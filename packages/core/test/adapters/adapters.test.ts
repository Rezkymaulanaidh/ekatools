import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RunEvent } from "@ekatools/shared";
import { afterAll, describe, expect, it } from "vitest";
import { createClaudeCodeAdapter } from "../../src/adapters/claude-code";
import { createOpencodeAdapter } from "../../src/adapters/opencode";
import type { AdapterRunInput } from "../../src/adapters/types";
import { makeTempDir, removeDir } from "../helpers";

const tempDirs: string[] = [];

function makeDir(): string {
  const dir = makeTempDir("adapter-test-");
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs) removeDir(dir);
});

function makeWorktree(): string {
  const dir = makeDir();
  mkdirSync(dir, { recursive: true });
  return dir;
}

function makeStub(binDir: string, name: string, script: string): void {
  const path = join(binDir, name);
  writeFileSync(path, script);
  chmodSync(path, 0o755);
}

function makeInput(opts: { worktree: string; logDir: string; signal?: AbortSignal }) {
  const events: RunEvent[] = [];
  const input: AdapterRunInput = {
    taskId: "T-1",
    runId: "run-1",
    worktree: opts.worktree,
    prompt: "do the thing",
    signal: opts.signal ?? new AbortController().signal,
    onEvent: (event) => events.push(event),
    logDir: opts.logDir,
  };
  return { input, events };
}

describe("opencode adapter", () => {
  it("emits agent.message and command.output events for stub output", async () => {
    const binDir = makeDir();
    makeStub(
      binDir,
      "opencode",
      '#!/bin/sh\necho "hello from opencode"\necho "second line"\necho "oops" >&2\nexit 0\n',
    );
    const worktree = makeWorktree();
    const logDir = makeDir();
    const { input, events } = makeInput({ worktree, logDir });
    const adapter = createOpencodeAdapter({ pathEnv: binDir });
    const result = await adapter.run(input);
    expect(result.status).toBe("succeeded");
    expect(result.exitCode).toBe(0);
    const messages = events.filter((e) => e.type === "agent.message");
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({ type: "agent.message", text: "hello from opencode" });
    const stderrEvents = events.filter((e) => e.type === "command.output");
    expect(stderrEvents).toHaveLength(1);
    expect(stderrEvents[0]).toMatchObject({
      type: "command.output",
      stream: "stderr",
      chunk: "oops",
    });
    const logPath = join(logDir, "agent.log");
    expect(existsSync(logPath)).toBe(true);
    const logContent = readFileSync(logPath, "utf8");
    expect(logContent).toContain("hello from opencode");
    expect(logContent).toContain("oops");
  });

  it("reports failed status with stderr tail when binary exits non-zero", async () => {
    const binDir = makeDir();
    makeStub(binDir, "opencode", '#!/bin/sh\necho "boom detail" >&2\nexit 1\n');
    const worktree = makeWorktree();
    const logDir = makeDir();
    const { input, events } = makeInput({ worktree, logDir });
    const adapter = createOpencodeAdapter({ pathEnv: binDir });
    const result = await adapter.run(input);
    expect(result.status).toBe("failed");
    expect(result.exitCode).toBe(1);
    const failedEvents = events.filter((e) => e.type === "run.failed");
    expect(failedEvents).toHaveLength(1);
    expect(failedEvents[0]).toMatchObject({ type: "run.failed", status: "failed" });
  });

  it("fails fast with ADAPTER_NOT_FOUND when the binary is missing", async () => {
    const binDir = makeDir();
    const worktree = makeWorktree();
    const logDir = makeDir();
    const { input } = makeInput({ worktree, logDir });
    const adapter = createOpencodeAdapter({ pathEnv: binDir });
    const info = await adapter.detect();
    expect(info.available).toBe(false);
    await expect(adapter.run(input)).rejects.toThrow();
  });
});

describe("claude-code adapter", () => {
  it("normalizes stream-json lines into agent.message and tool.call events", async () => {
    const binDir = makeDir();
    const lines = [
      JSON.stringify({
        type: "assistant",
        message: {
          role: "assistant",
          content: [
            { type: "text", text: "thinking about it" },
            { type: "tool_use", name: "read_file", input: { path: "README.md" } },
          ],
        },
      }),
      JSON.stringify({ type: "result", is_error: false, result: "done" }),
    ];
    makeStub(
      binDir,
      "claude",
      `#!/bin/sh\nfor line in ${lines.map((l) => JSON.stringify(l)).join(" ")}; do\necho "$line"\ndone\nexit 0\n`,
    );
    const worktree = makeWorktree();
    const logDir = makeDir();
    const { input, events } = makeInput({ worktree, logDir });
    const adapter = createClaudeCodeAdapter({ pathEnv: binDir });
    const result = await adapter.run(input);
    expect(result.status).toBe("succeeded");
    const messages = events.filter((e) => e.type === "agent.message");
    expect(messages.length).toBeGreaterThanOrEqual(1);
    expect(messages[0]).toMatchObject({ type: "agent.message", text: "thinking about it" });
    const toolCalls = events.filter((e) => e.type === "tool.call");
    expect(toolCalls).toHaveLength(1);
    expect(toolCalls[0]).toMatchObject({ type: "tool.call", tool: "read_file" });
  });

  it("reports failed when the result line has is_error true", async () => {
    const binDir = makeDir();
    const lines = [JSON.stringify({ type: "result", is_error: true, result: "bad" })];
    makeStub(binDir, "claude", `#!/bin/sh\necho '${lines[0]}'\nexit 0\n`);
    const worktree = makeWorktree();
    const logDir = makeDir();
    const { input } = makeInput({ worktree, logDir });
    const adapter = createClaudeCodeAdapter({ pathEnv: binDir });
    const result = await adapter.run(input);
    expect(result.status).toBe("failed");
  });
});

describe("cancel", () => {
  it("kills the process group and returns cancelled within 2s", async () => {
    const binDir = makeDir();
    makeStub(binDir, "opencode", '#!/bin/sh\ntrap "" TERM\nwhile true; do sleep 0.1; done\n');
    const worktree = makeWorktree();
    const logDir = makeDir();
    const abort = new AbortController();
    const { input } = makeInput({
      worktree,
      logDir,
      signal: abort.signal,
    });
    const adapter = createOpencodeAdapter({ pathEnv: binDir });
    const started = Date.now();
    const runPromise = adapter.run(input);
    await new Promise((r) => setTimeout(r, 100));
    abort.abort();
    const result = await runPromise;
    const elapsed = Date.now() - started;
    expect(result.status).toBe("cancelled");
    expect(elapsed).toBeLessThan(2000);
  });
});
