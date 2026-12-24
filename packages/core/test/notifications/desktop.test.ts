import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  formatDesktopNotification,
  sendDesktopNotification,
} from "../../src/notifications/desktop";
import { makeTempDir, removeDir } from "../helpers";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = makeTempDir("eka-notify-");
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) removeDir(dir);
});

function fakeSpawn(exitCode: number, calls: Array<{ command: string[]; options: unknown }>) {
  return ((command: string[], options: unknown) => {
    calls.push({ command, options });
    return {
      exited: Promise.resolve(exitCode),
      kill() {},
    };
  }) as unknown as typeof Bun.spawn;
}

describe("desktop notification formatting", () => {
  it("formats review-ready, failed, and cancelled messages without secrets", () => {
    expect(
      formatDesktopNotification({ kind: "awaiting_review", taskId: "T-04", filesChanged: 3 }),
    ).toEqual({ title: "ekatools", body: "T-04 finished — 3 files changed, awaiting review." });
    expect(formatDesktopNotification({ kind: "awaiting_review", taskId: "T-04" })).toEqual({
      title: "ekatools",
      body: "T-04 finished — awaiting review.",
    });
    expect(formatDesktopNotification({ kind: "run_failed", taskId: "T-05" }).body).toBe(
      "T-05 failed — open ekatools for details.",
    );
    expect(formatDesktopNotification({ kind: "run_cancelled", taskId: "T-06" }).body).toBe(
      "T-06 run cancelled.",
    );
  });

  it("strips control characters and truncates long text", () => {
    const message = formatDesktopNotification({
      kind: "run_failed",
      taskId: `T-${"x".repeat(300)}\u0007\n`,
    });
    expect(message.body).not.toContain("\u0007");
    expect(message.body).not.toContain("\n");
    expect(message.body.length).toBeLessThanOrEqual(180);
  });
});

describe("sendDesktopNotification", () => {
  it("skips silently when notify-send is missing on Linux", async () => {
    const calls: Array<{ command: string[]; options: unknown }> = [];
    const result = await sendDesktopNotification(
      { kind: "run_failed", taskId: "T-01" },
      {
        platform: "linux",
        pathEnv: tempDir(),
        spawnImpl: fakeSpawn(0, calls),
      },
    );
    expect(result).toEqual({ delivered: false, reason: "missing_binary" });
    expect(calls).toHaveLength(0);
  });

  it("invokes notify-send on Linux when available", async () => {
    const binDir = tempDir();
    const binary = join(binDir, "notify-send");
    writeFileSync(binary, "#!/bin/sh\nexit 0\n");
    chmodSync(binary, 0o755);
    const calls: Array<{ command: string[]; options: unknown }> = [];
    const result = await sendDesktopNotification(
      { kind: "awaiting_review", taskId: "T-04" },
      {
        platform: "linux",
        pathEnv: binDir,
        spawnImpl: fakeSpawn(0, calls),
      },
    );
    expect(result).toEqual({ delivered: true });
    expect(calls[0]?.command).toEqual([
      binary,
      "--app-name=ekatools",
      "ekatools",
      "T-04 finished — awaiting review.",
    ]);
  });

  it("uses osascript on macOS", async () => {
    const calls: Array<{ command: string[]; options: unknown }> = [];
    const result = await sendDesktopNotification(
      { kind: "run_cancelled", taskId: "T-99" },
      { platform: "darwin", pathEnv: tempDir(), spawnImpl: fakeSpawn(0, calls) },
    );
    expect(result).toEqual({ delivered: true });
    expect(calls[0]?.command[0]).toBe("/usr/bin/osascript");
    expect(calls[0]?.command[1]).toBe("-e");
    expect(calls[0]?.command[2]).toContain("display notification");
    expect(calls[0]?.command[2]).toContain("T-99 run cancelled.");
  });

  it("reports failed delivery on nonzero exit and unsupported platforms", async () => {
    const binDir = tempDir();
    const binary = join(binDir, "notify-send");
    writeFileSync(binary, "#!/bin/sh\nexit 1\n");
    chmodSync(binary, 0o755);
    const failed = await sendDesktopNotification(
      { kind: "run_failed", taskId: "T-01" },
      {
        platform: "linux",
        pathEnv: binDir,
        spawnImpl: fakeSpawn(1, []),
      },
    );
    expect(failed).toEqual({ delivered: false, reason: "failed" });
    const unsupported = await sendDesktopNotification(
      { kind: "run_failed", taskId: "T-01" },
      { platform: "win32" },
    );
    expect(unsupported).toEqual({ delivered: false, reason: "unsupported_platform" });
  });
});
