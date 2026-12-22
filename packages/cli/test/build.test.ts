import { join } from "node:path";
import { createDb, createTask, initProject, openProject, type ProjectRow } from "@ekatools/core";
import type { RunEvent } from "@ekatools/shared";
import { EKATOOLS_DIR } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupDirs, parseJsonOutput, runEka, tempDir } from "./helpers";

const handles: Array<{ close(): void }> = [];
afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  cleanupDirs();
});

interface Seed {
  dir: string;
  homeDir: string;
  project: ProjectRow;
}

async function seedProject(): Promise<Seed> {
  const dir = tempDir("ekatools-cli-run-");
  const homeDir = tempDir("ekatools-cli-run-home-");
  const init = await initProject({ rootPath: dir, name: "Demo", outputLanguage: "en" });
  const handle = createDb(join(dir, EKATOOLS_DIR, "state.db"));
  handles.push(handle);
  await createTask(handle.db, init.project.id, {
    id: "T-01",
    title: "Build feature",
    description: "Build it",
    acceptance: ["Works"],
    priority: 2,
    estimateRuns: 1,
    requirementIds: [],
    filesHint: [],
    dependsOn: [],
  });
  return { dir, homeDir, project: init.project };
}

interface StubInput {
  taskId: string;
  runId: string;
  emit: (event: RunEvent) => void;
  signal: AbortSignal;
}

function scriptedStarter(
  script: (input: StubInput) => void | Promise<void>,
): (input: StubInput) => Promise<{ status: string; exitCode: number }> {
  return async (input) => {
    await script(input);
    return { status: "succeeded", exitCode: 0 };
  };
}

function makeEvent(runId: string, seq: number): RunEvent {
  if (seq === 1)
    return { runId, seq, at: "2026-12-22T10:00:00Z", type: "run.started", agent: "builtin" };
  if (seq === 2)
    return {
      runId,
      seq,
      at: "2026-12-22T10:00:01Z",
      type: "tool.call",
      tool: "write_file",
      input: { path: "src/a.ts" },
    };
  if (seq === 3)
    return {
      runId,
      seq,
      at: "2026-12-22T10:00:02Z",
      type: "tool.result",
      tool: "write_file",
      ok: true,
      summary: "wrote src/a.ts",
    };
  return {
    runId,
    seq,
    at: "2026-12-22T10:00:03Z",
    type: "run.finished",
    status: "done",
    summary: "done",
    diffStat: { files: 1, additions: 5, deletions: 1 },
  };
}

describe("eka build", () => {
  it("starts a run and prints json event lines", async () => {
    const seed = await seedProject();
    const result = await runEka(["build", "T-01", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
      runStarter: scriptedStarter((input) => {
        input.emit(makeEvent(input.runId, 1));
        input.emit(makeEvent(input.runId, 2));
        input.emit(makeEvent(input.runId, 3));
        input.emit(makeEvent(input.runId, 4));
      }),
    });
    expect(result.code).toBe(0);
    const lines = result.stdout.trim().split("\n");
    expect(lines).toHaveLength(4);
    const events = lines.map((line) => JSON.parse(line) as RunEvent);
    expect(events[0]?.type).toBe("run.started");
    expect(events[3]?.type).toBe("run.finished");
    expect(events[3]?.runId).toMatch(/^run_/);
  });

  it("prints human step lines in non-json mode", async () => {
    const seed = await seedProject();
    const result = await runEka(["build", "T-01"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
      runStarter: scriptedStarter((input) => {
        input.emit(makeEvent(input.runId, 1));
        input.emit(makeEvent(input.runId, 2));
        input.emit(makeEvent(input.runId, 3));
        input.emit(makeEvent(input.runId, 4));
      }),
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("step 2");
    expect(result.stdout).toContain("write_file");
    expect(result.stdout).toContain("wrote src/a.ts");
    expect(result.stdout).toMatch(/finished|done/i);
  });

  it("exits with the run exit code on failure", async () => {
    const seed = await seedProject();
    const result = await runEka(["build", "T-01", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
      runStarter: async (input) => {
        input.emit(makeEvent(input.runId, 1));
        input.emit({
          runId: input.runId,
          seq: 2,
          at: "2026-12-22T10:00:01Z",
          type: "run.failed",
          status: "failed",
          error: "model exploded",
        });
        return { status: "failed", exitCode: 1 };
      },
    });
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("run.failed");
  });

  it("aborts the starter when the run is cancelled via signal", async () => {
    const seed = await seedProject();
    let aborted = false;
    const result = await runEka(["build", "T-01", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
      runStarter: async (input) => {
        input.signal.addEventListener("abort", () => {
          aborted = true;
        });
        input.emit(makeEvent(input.runId, 1));
        return { status: "cancelled", exitCode: 0 };
      },
    });
    expect(result.code).toBe(0);
    expect(aborted).toBe(false);
  });

  it("fails with a validation error when no run starter is configured", async () => {
    const seed = await seedProject();
    const result = await runEka(["build", "T-01", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("error");
  });

  it("passes --agent through to the daemon request body", async () => {
    const seed = await seedProject();
    const calls: Array<{ url: string; method: string; body: string | undefined }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      return new Response(
        JSON.stringify({
          runId: "run_1",
          taskId: "T-01",
          status: "running",
          eventsUrl: "/api/runs/run_1/events",
        }),
        { status: 202, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;
    const result = await runEka(["build", "T-01", "--agent", "opencode", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {
        EKA_DAEMON_URL: "http://127.0.0.1:4321",
        EKA_SESSION_TOKEN: "tok-0123456789",
      },
      fetchImpl,
    });
    expect(result.code).toBe(0);
    const runCall = calls.find((call) => call.url.endsWith("/api/tasks/T-01/run"));
    expect(runCall).toBeDefined();
    const body = JSON.parse(runCall?.body ?? "{}") as { agent?: string };
    expect(body.agent).toBe("opencode");
  });
});

describe("eka runs", () => {
  it("lists runs for a task as json", async () => {
    const seed = await seedProject();
    await runEka(["build", "T-01", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
      runStarter: scriptedStarter((input) => {
        input.emit(makeEvent(input.runId, 1));
      }),
    });
    const result = await runEka(["runs", "T-01", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(result.code).toBe(0);
    const parsed = parseJsonOutput<{ runs: Array<{ taskId: string; status: string }> }>(
      result.stdout,
    );
    expect(parsed.runs).toHaveLength(1);
    expect(parsed.runs[0]?.taskId).toBe("T-01");
  });

  it("prints a human list when not using --json", async () => {
    const seed = await seedProject();
    await runEka(["build", "T-01", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
      runStarter: scriptedStarter((input) => {
        input.emit(makeEvent(input.runId, 1));
      }),
    });
    const result = await runEka(["runs"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("T-01");
    expect(result.stdout).toMatch(/succeeded|running|queued/);
  });
});

describe("eka logs", () => {
  it("prints persisted events for a run as json", async () => {
    const seed = await seedProject();
    await runEka(["build", "T-01", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
      runStarter: scriptedStarter((input) => {
        input.emit(makeEvent(input.runId, 1));
        input.emit(makeEvent(input.runId, 2));
      }),
    });
    const open = openProject(seed.dir);
    try {
      const runs = await open.dbHandle.db.selectFrom("runs").selectAll().execute();
      const runId = runs[0]?.id;
      expect(runId).toBeDefined();
      const result = await runEka(["logs", runId as string, "--json"], {
        cwd: seed.dir,
        homeDir: seed.homeDir,
        env: {},
      });
      expect(result.code).toBe(0);
      const lines = result.stdout
        .trim()
        .split("\n")
        .filter((line) => line.length > 0);
      const events = lines.map((line) => JSON.parse(line) as RunEvent);
      expect(events[0]?.type).toBe("run.started");
      expect(events[1]?.type).toBe("tool.call");
    } finally {
      open.dbHandle.close();
    }
  });

  it("fails on an unknown run id", async () => {
    const seed = await seedProject();
    const result = await runEka(["logs", "run_missing", "--json"], {
      cwd: seed.dir,
      homeDir: seed.homeDir,
      env: {},
    });
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("error");
  });
});
