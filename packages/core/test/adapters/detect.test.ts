import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EkaError } from "@ekatools/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { detectAdapter, detectAllAdapters, requireAdapter } from "../../src/adapters/detect";
import type { AdapterId } from "../../src/adapters/types";

const stubDirs: string[] = [];

function makeStubDir(files: Record<string, string>): string {
  const dir = `/tmp/opencode/adapter-detect-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(files)) {
    const path = join(dir, name);
    writeFileSync(path, body);
    chmodSync(path, 0o755);
  }
  stubDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of stubDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function pathEnv(dir: string): string {
  return `${dir}:/usr/local/bin:/usr/bin:/bin`;
}

describe("detectAdapter", () => {
  it("returns available=true with version when the binary exists", async () => {
    const dir = makeStubDir({
      opencode: '#!/bin/sh\necho "opencode 1.2.3"\n',
    });
    const info = await detectAdapter("opencode", { pathEnv: pathEnv(dir) });
    expect(info.available).toBe(true);
    expect(info.version).toBe("opencode 1.2.3");
    expect(info.binary).toBe("opencode");
    expect(info.id).toBe("opencode");
    expect(typeof info.installHint).toBe("string");
    expect(info.installHint.length).toBeGreaterThan(0);
  });

  it("returns available=false with installHint when the binary is missing", async () => {
    const empty = makeStubDir({});
    const info = await detectAdapter("claude-code", { pathEnv: pathEnv(empty) });
    expect(info.available).toBe(false);
    expect(info.version).toBeNull();
    expect(info.installHint).toContain("npm i -g @anthropic-ai/claude-code");
    expect(info.flags).toEqual([]);
  });

  it("uses the cursor-agent binary name for cursor", async () => {
    const dir = makeStubDir({
      "cursor-agent": '#!/bin/sh\necho "cursor-agent 0.9.0"\n',
    });
    const info = await detectAdapter("cursor", { pathEnv: pathEnv(dir) });
    expect(info.available).toBe(true);
    expect(info.binary).toBe("cursor-agent");
    expect(info.version).toBe("cursor-agent 0.9.0");
  });

  it("passes the flag probe when --help advertises the flag", async () => {
    const dir = makeStubDir({
      claude:
        '#!/bin/sh\nif [ "$1" = "--help" ]; then echo "claude --output-format stream-json --verbose"; exit 0; fi\necho "claude 4.0.0"\n',
    });
    const info = await detectAdapter("claude-code", { pathEnv: pathEnv(dir) });
    expect(info.available).toBe(true);
    expect(info.flags).toContain("--output-format stream-json");
  });

  it("returns flags=[] when --help lacks the required flag (no throw)", async () => {
    const dir = makeStubDir({
      claude:
        '#!/bin/sh\nif [ "$1" = "--help" ]; then echo "claude -p"; exit 0; fi\necho "claude 1.0.0"\n',
    });
    const info = await detectAdapter("claude-code", { pathEnv: pathEnv(dir) });
    expect(info.available).toBe(true);
    expect(info.flags).toEqual([]);
  });

  it("throws unsupported_version from requireAdapter when the flag probe fails", async () => {
    const dir = makeStubDir({
      claude:
        '#!/bin/sh\nif [ "$1" = "--help" ]; then echo "claude -p"; exit 0; fi\necho "claude 1.0.0"\n',
    });
    try {
      await requireAdapter("claude-code", { pathEnv: pathEnv(dir) });
      throw new Error("expected requireAdapter to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(EkaError);
      const eka = error as EkaError;
      expect(eka.code).toBe("unsupported_version");
      expect(eka.message).toContain("claude 1.0.0");
      expect(eka.details).toMatchObject({ adapter: "claude-code" });
    }
  });

  it("requireAdapter throws ADAPTER_NOT_FOUND with installHint when the binary is missing", async () => {
    const empty = makeStubDir({});
    try {
      await requireAdapter("opencode", { pathEnv: pathEnv(empty) });
      throw new Error("expected requireAdapter to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(EkaError);
      const eka = error as EkaError;
      expect(eka.code).toBe("ADAPTER_NOT_FOUND");
      expect(eka.message).toContain("npm i -g opencode-ai");
      expect(eka.details).toMatchObject({ adapter: "opencode", binary: "opencode" });
    }
  });

  it("requireAdapter resolves when the binary and flags are fine", async () => {
    const dir = makeStubDir({
      aider: '#!/bin/sh\necho "aider 0.82.0"\n',
    });
    const info = await requireAdapter("aider", { pathEnv: pathEnv(dir) });
    expect(info.id satisfies AdapterId).toBe("aider");
    expect(info.available).toBe(true);
  });

  it("requireAdapter does not flag-probe adapters without a probe", async () => {
    const dir = makeStubDir({
      opencode: '#!/bin/sh\necho "opencode 1.0.0"\n',
    });
    const info = await requireAdapter("opencode", { pathEnv: pathEnv(dir) });
    expect(info.version).toBe("opencode 1.0.0");
  });
});

describe("detectAllAdapters", () => {
  beforeEach(() => {});

  it("returns all four adapters and reports availability", async () => {
    const dir = makeStubDir({
      opencode: '#!/bin/sh\necho "opencode 1.0.0"\n',
    });
    const infos = await detectAllAdapters({ pathEnv: pathEnv(dir) });
    expect(infos.map((info) => info.id)).toEqual(["opencode", "claude-code", "cursor", "aider"]);
    const opencode = infos.find((info) => info.id === "opencode");
    expect(opencode?.available).toBe(true);
    const claude = infos.find((info) => info.id === "claude-code");
    expect(claude?.available).toBe(false);
    expect(claude?.installHint).toContain("npm i -g @anthropic-ai/claude-code");
  });
});
