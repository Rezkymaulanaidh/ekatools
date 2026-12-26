import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createClaudeCodeAdapter } from "../../src/adapters/claude-code";
import { createOpencodeAdapter, monitorProcess, spawnBinary } from "../../src/adapters/opencode";
import type { ProcessExecutor, ProcessHandle, ProcessSpec } from "../../src/sandbox/executor";
import { makeTempDir, removeDir } from "../helpers";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) removeDir(dir);
});

function stream(text: string): ReadableStream<Uint8Array> {
  return new Response(text).body!;
}

function makeExecutor(
  spec: ProcessSpec[],
  input: { exitCode?: number; stdout?: string; stderr?: string } = {},
): ProcessExecutor {
  return {
    mode: "none",
    spawn(spawnSpec) {
      spec.push(spawnSpec);
      return {
        pid: 4321,
        stdout: stream(input.stdout ?? ""),
        stderr: stream(input.stderr ?? ""),
        exited: Promise.resolve(input.exitCode ?? 0),
        kill: () => {},
      };
    },
    async cleanup() {},
  };
}

function adapterInput(worktree: string): {
  taskId: string;
  runId: string;
  worktree: string;
  prompt: string;
  signal: AbortSignal;
  onEvent: () => void;
  logDir: string;
} {
  const logDir = join(worktree, ".ekatools", "runs", "run_1");
  mkdirSync(logDir, { recursive: true });
  return {
    taskId: "T-01",
    runId: "run_1",
    worktree,
    prompt: "do it",
    signal: new AbortController().signal,
    onEvent: () => {},
    logDir,
  };
}

describe("sandbox process executor adapters", () => {
  it("spawns opencode through the injected executor and skips host detection", async () => {
    const specs: ProcessSpec[] = [];
    const executor = makeExecutor(specs, { stdout: '{"type":"ok"}\n' });
    const adapter = createOpencodeAdapter({ processExecutor: executor, binary: "opencode" });
    const info = await adapter.detect();
    expect(info.available).toBe(true);
    const worktree = makeTempDir("ekatools-sandbox-adapter-");
    dirs.push(worktree);
    const result = await adapter.run(adapterInput(worktree));
    expect(result.status).toBe("succeeded");
    expect(specs).toHaveLength(1);
    expect(specs[0]?.argv.slice(-3)).toEqual(["opencode", "run", "do it"]);
  });

  it("spawns claude-code through the injected executor", async () => {
    const specs: ProcessSpec[] = [];
    const executor = makeExecutor(specs, {
      stdout: '{"type":"assistant","message":{"content":[{"type":"text","text":"hi"}]}}\n',
    });
    const adapter = createClaudeCodeAdapter({ processExecutor: executor, binary: "claude" });
    const info = await adapter.detect();
    expect(info.available).toBe(true);
    const worktree = makeTempDir("ekatools-sandbox-claude-");
    dirs.push(worktree);
    const result = await adapter.run(adapterInput(worktree));
    expect(result.status).toBe("succeeded");
    expect(specs[0]?.argv[0]).toBe("claude");
    expect(specs[0]?.argv).toContain("--output-format");
  });

  it("spawnBinary accepts a generic ProcessHandle and cancels through kill()", async () => {
    let killed = false;
    let finish: (code: number) => void = () => {};
    const exited = new Promise<number>((resolve) => {
      finish = resolve;
    });
    const proc: ProcessHandle = {
      pid: 7,
      stdout: stream(""),
      stderr: stream(""),
      exited,
      kill: () => {
        killed = true;
        finish(143);
      },
    };
    const executor: ProcessExecutor = {
      mode: "docker",
      spawn: () => proc,
      cleanup: async () => {},
    };
    const controller = new AbortController();
    const worktree = makeTempDir("ekatools-sandbox-spawn-");
    dirs.push(worktree);
    const input = { ...adapterInput(worktree), signal: controller.signal };
    const spawned = await spawnBinary(["opencode"], input, "/bin", "/home", executor);
    expect(spawned.proc).toBe(proc);
    const outcomePromise = monitorProcess(spawned.proc, input);
    controller.abort();
    const outcome = await outcomePromise;
    expect(killed).toBe(true);
    expect(outcome.cancelled).toBe(true);
    expect(executor.mode).toBe("docker");
  });
});
