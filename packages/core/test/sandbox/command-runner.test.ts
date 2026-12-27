import { describe, expect, it } from "vitest";
import { createCommandRunner } from "../../src/sandbox/command-runner";
import type { ProcessExecutor, ProcessHandle, ProcessSpec } from "../../src/sandbox/executor";

function stream(text: string): ReadableStream<Uint8Array> {
  return new Response(text).body!;
}

function fakeHandle(input: {
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  onKill?: () => void;
}): ProcessHandle {
  return {
    pid: 1234,
    stdout: stream(input.stdout ?? ""),
    stderr: stream(input.stderr ?? ""),
    exited: Promise.resolve(input.exitCode ?? 0),
    kill: () => input.onKill?.(),
  };
}

function fakeExecutor(
  handle: ProcessHandle,
  calls: ProcessSpec[],
  onSpawn?: (spec: ProcessSpec) => void,
): ProcessExecutor {
  return {
    mode: "none",
    spawn(spec) {
      calls.push(spec);
      onSpawn?.(spec);
      return handle;
    },
    async cleanup() {},
  };
}

describe("createCommandRunner", () => {
  it("spawns /bin/sh -c with the supplied cwd and returns stdout/stderr", async () => {
    const calls: ProcessSpec[] = [];
    const executor = fakeExecutor(fakeHandle({ stdout: "hello\n", stderr: "warn\n" }), calls);
    const run = createCommandRunner(executor);
    const result = await run({ command: "echo hello", cwd: "/tmp/worktree" });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      argv: ["/bin/sh", "-c", "echo hello"],
      cwd: "/tmp/worktree",
    });
    expect(calls[0]?.env).toMatchObject({
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
    });
    expect(result).toEqual({
      ok: true,
      exitCode: 0,
      output: "hello\n\nwarn\n",
      timedOut: false,
    });
  });

  it("caps output bytes and redacts known secrets", async () => {
    const secret = "sk-1234567890abcdef1234567890abcdef1234567890abcdef";
    const calls: ProcessSpec[] = [];
    const executor = fakeExecutor(
      fakeHandle({ stdout: `OPENAI_API_KEY=${secret}\n${"x".repeat(200)}` }),
      calls,
    );
    const run = createCommandRunner(executor, { maxOutputBytes: 64 });
    const result = await run({ command: "env", cwd: "/tmp/worktree" });
    expect(result.output).not.toContain(secret);
    expect(result.output).toContain("[truncated]");
    expect(Buffer.byteLength(result.output, "utf8")).toBeLessThanOrEqual(
      64 + Buffer.byteLength("\n...[truncated]", "utf8"),
    );
  });

  it("marks non-zero exits as failed", async () => {
    const calls: ProcessSpec[] = [];
    const executor = fakeExecutor(fakeHandle({ exitCode: 7, stderr: "boom" }), calls);
    const run = createCommandRunner(executor);
    const result = await run({ command: "false", cwd: "/tmp/worktree" });
    expect(result).toMatchObject({ ok: false, exitCode: 7, timedOut: false });
    expect(result.output).toContain("boom");
  });

  it("times out, kills the process, and marks timedOut", async () => {
    let killed = false;
    let finish: (code: number) => void = () => {};
    const exited = new Promise<number>((resolve) => {
      finish = resolve;
    });
    const handle: ProcessHandle = {
      pid: 99,
      stdout: stream(""),
      stderr: stream(""),
      exited,
      kill: () => {
        killed = true;
        finish(143);
      },
    };
    const run = createCommandRunner(fakeExecutor(handle, []));
    const result = await run({ command: "sleep 5", cwd: "/tmp", timeoutSeconds: 0.01 });
    expect(killed).toBe(true);
    expect(result.ok).toBe(false);
    expect(result.timedOut).toBe(true);
  });

  it("aborts the process when the signal is aborted", async () => {
    const controller = new AbortController();
    let killed = false;
    let finish: (code: number) => void = () => {};
    const exited = new Promise<number>((resolve) => {
      finish = resolve;
    });
    const handle: ProcessHandle = {
      pid: 100,
      stdout: stream(""),
      stderr: stream(""),
      exited,
      kill: () => {
        killed = true;
        finish(137);
      },
    };
    const run = createCommandRunner(fakeExecutor(handle, []));
    const promise = run({
      command: "sleep 5",
      cwd: "/tmp",
      timeoutSeconds: 5,
      signal: controller.signal,
    });
    controller.abort();
    const result = await promise;
    expect(killed).toBe(true);
    expect(result.ok).toBe(false);
    expect(result.timedOut).toBe(false);
  });

  it("runs a real host command when constructed with the host executor", async () => {
    const { createHostProcessExecutor } = await import("../../src/sandbox/executor");
    const run = createCommandRunner(createHostProcessExecutor());
    const result = await run({ command: "printf host-ok", cwd: "/tmp", timeoutSeconds: 5 });
    expect(result).toEqual({ ok: true, exitCode: 0, output: "host-ok", timedOut: false });
  });
});
