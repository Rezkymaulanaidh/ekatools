import { initProject } from "@ekatools/core";
import { afterEach, describe, expect, it } from "vitest";
import { runDoctor } from "../src/commands/doctor";
import { cleanupDirs, parseJsonOutput, runEka, tempDir } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

const adaptersFixture = [
  {
    id: "opencode",
    binary: "opencode",
    available: false,
    version: null,
    installHint: "npm i -g opencode-ai",
  },
  {
    id: "claude-code",
    binary: "claude",
    available: true,
    version: "1.2.3",
    installHint: "npm i -g @anthropic-ai/claude-code",
  },
];

interface FetchCall {
  url: string;
  method: string;
}

function stubFetch(adapters: typeof adaptersFixture, calls: FetchCall[]): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? "GET" });
    return new Response(JSON.stringify({ adapters }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as unknown as typeof fetch;
}

const daemonEnv = {
  EKA_DAEMON_URL: "http://127.0.0.1:4321",
  EKA_SESSION_TOKEN: "tok-0123456789",
};

describe("eka adapters", () => {
  it("lists adapters as a human table", async () => {
    const dir = tempDir();
    const home = tempDir();
    await initProject({ rootPath: dir, name: "Adapter App", idea: "Test" });
    const calls: FetchCall[] = [];
    const result = await runEka(["adapters"], {
      cwd: dir,
      homeDir: home,
      env: daemonEnv,
      fetchImpl: stubFetch(adaptersFixture, calls),
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("opencode");
    expect(result.stdout).toContain("1.2.3");
    expect(result.stdout).toContain("not installed");
    expect(result.stdout).toContain("npm i -g @anthropic-ai/claude-code");
    expect(result.stderr).toBe("");
    expect(calls[0]?.url).toBe("http://127.0.0.1:4321/api/adapters");
  });

  it("outputs the adapter array with --json", async () => {
    const dir = tempDir();
    const home = tempDir();
    await initProject({ rootPath: dir, name: "Adapter App", idea: "Test" });
    const calls: FetchCall[] = [];
    const result = await runEka(["adapters", "--json"], {
      cwd: dir,
      homeDir: home,
      env: daemonEnv,
      fetchImpl: stubFetch(adaptersFixture, calls),
    });
    expect(result.code).toBe(0);
    const parsed = parseJsonOutput<{ adapters: typeof adaptersFixture }>(result.stdout);
    expect(parsed.adapters).toEqual(adaptersFixture);
  });

  it("fails with an error when the daemon is not reachable", async () => {
    const dir = tempDir();
    const home = tempDir();
    await initProject({ rootPath: dir, name: "Adapter App", idea: "Test" });
    const result = await runEka(["adapters", "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
    });
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("error");
  });
});

describe("doctor adapter section", () => {
  it("warns when adapters are missing and lists install hints", async () => {
    const dir = tempDir();
    const home = tempDir();
    await initProject({ rootPath: dir, name: "Doctor App", idea: "Check things" });
    const report = await runDoctor({
      projectRoot: dir,
      env: {},
      homeDir: home,
      fetchImpl: (async () =>
        new Response(JSON.stringify({ models: [] }), {
          status: 200,
        })) as unknown as typeof fetch,
      adapterDetector: async () => adaptersFixture,
    });
    expect(report.ok).toBe(true);
    const opencode = report.checks.find((check) => check.id === "adapter:opencode");
    expect(opencode?.status).toBe("warn");
    expect(opencode?.remediation).toContain("npm i -g opencode-ai");
    const claude = report.checks.find((check) => check.id === "adapter:claude-code");
    expect(claude?.status).toBe("ok");
    expect(claude?.detail).toContain("1.2.3");
  });

  it("includes adapter checks in the cli doctor report", async () => {
    const dir = tempDir();
    const home = tempDir();
    await initProject({ rootPath: dir, name: "Doctor App", idea: "Check things" });
    const result = await runEka(["doctor", "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
      fetchImpl: (async () =>
        new Response(JSON.stringify({ models: [] }), {
          status: 200,
        })) as unknown as typeof fetch,
    });
    expect(result.code).toBe(0);
    const report = parseJsonOutput<{
      checks: Array<{ id: string; status: string; remediation?: string }>;
    }>(result.stdout);
    const adapterChecks = report.checks.filter((check) => check.id.startsWith("adapter:"));
    expect(adapterChecks.length).toBeGreaterThan(0);
  });
});
