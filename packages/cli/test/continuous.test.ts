import { initProject } from "@ekatools/core";
import type { ContinuousStatusDto } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupDirs, parseErrorOutput, parseJsonOutput, runEka, tempDir } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

const daemonEnv = {
  EKA_DAEMON_URL: "http://127.0.0.1:4321",
  EKA_SESSION_TOKEN: "tok-0123456789",
};

interface FetchCall {
  url: string;
  method: string;
  body?: string;
  authorization: string | null;
  csrf: string | null;
}

interface RouteHandler {
  match: (url: string, method: string) => boolean;
  respond: () => Response;
}

function stubFetch(handlers: RouteHandler[], calls: FetchCall[]): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : undefined;
    const headers = new Headers(init?.headers);
    calls.push({
      url,
      method,
      ...(body !== undefined ? { body } : {}),
      authorization: headers.get("Authorization"),
      csrf: headers.get("X-EKA-CSRF"),
    });
    const handler = handlers.find((candidate) => candidate.match(url, method));
    if (handler === undefined) {
      return new Response(JSON.stringify({ error: { code: "NOT_FOUND", message: url } }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }
    return handler.respond();
  }) as unknown as typeof fetch;
}

function jsonHandler(
  match: (url: string, method: string) => boolean,
  payload: unknown,
  status = 200,
): RouteHandler {
  return {
    match,
    respond: () =>
      new Response(JSON.stringify(payload), {
        status,
        headers: { "Content-Type": "application/json" },
      }),
  };
}

async function initialized(): Promise<{ dir: string; home: string; projectId: string }> {
  const dir = tempDir();
  const home = tempDir();
  const init = await initProject({
    rootPath: dir,
    name: "Continuous CLI App",
    idea: "Run work continuously",
  });
  return { dir, home, projectId: init.project.id };
}

function statusFixture(
  projectId: string,
  overrides: Partial<ContinuousStatusDto> = {},
): ContinuousStatusDto {
  return {
    projectId,
    state: "running",
    enabled: true,
    paused: false,
    autoApprove: true,
    maxConcurrentRuns: 2,
    activeRunIds: ["run_1", "run_2"],
    queuedRunIds: ["run_3"],
    readyTaskIds: ["T-04", "T-05"],
    ...overrides,
  };
}

describe("eka continuous", () => {
  it("prints a human-readable status summary", async () => {
    const { dir, home, projectId } = await initialized();
    const calls: FetchCall[] = [];
    const status = statusFixture(projectId);
    const result = await runEka(["continuous", "status"], {
      cwd: dir,
      homeDir: home,
      env: daemonEnv,
      fetchImpl: stubFetch(
        [
          jsonHandler(
            (url, method) =>
              method === "GET" && url.endsWith(`/api/projects/${projectId}/continuous`),
            { status },
          ),
        ],
        calls,
      ),
    });

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Continuous: running");
    expect(result.stdout).toContain("Enabled: true");
    expect(result.stdout).toContain("Paused: false");
    expect(result.stdout).toContain("Auto-approve: true");
    expect(result.stdout).toContain("Active: 2");
    expect(result.stdout).toContain("Queued: 1");
    expect(result.stdout).toContain("Ready: 2");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`http://127.0.0.1:4321/api/projects/${projectId}/continuous`);
    expect(calls[0]?.method).toBe("GET");
    expect(calls[0]?.authorization).toBe("Bearer tok-0123456789");
  });

  it("emits the status envelope with --json", async () => {
    const { dir, home, projectId } = await initialized();
    const calls: FetchCall[] = [];
    const status = statusFixture(projectId, {
      state: "paused",
      enabled: true,
      paused: true,
      autoApprove: false,
      activeRunIds: [],
      queuedRunIds: ["run_queued"],
      readyTaskIds: [],
    });
    const result = await runEka(["continuous", "status", "--json"], {
      cwd: dir,
      homeDir: home,
      env: daemonEnv,
      fetchImpl: stubFetch(
        [
          jsonHandler(
            (url, method) =>
              method === "GET" && url.endsWith(`/api/projects/${projectId}/continuous`),
            { status },
          ),
        ],
        calls,
      ),
    });

    expect(result.code).toBe(0);
    expect(parseJsonOutput<{ status: ContinuousStatusDto }>(result.stdout)).toEqual({ status });
  });

  it("posts each lifecycle action to the current project's endpoint", async () => {
    const { dir, home, projectId } = await initialized();
    for (const action of ["start", "pause", "resume", "stop"] as const) {
      const calls: FetchCall[] = [];
      const status = statusFixture(projectId, {
        state: action === "stop" ? "stopped" : action === "pause" ? "paused" : "running",
        enabled: action !== "stop",
        paused: action === "pause",
      });
      const result = await runEka(["continuous", action, "--json"], {
        cwd: dir,
        homeDir: home,
        env: daemonEnv,
        fetchImpl: stubFetch(
          [
            jsonHandler(
              (url, method) =>
                method === "POST" &&
                url.endsWith(`/api/projects/${projectId}/continuous/${action}`),
              { status },
            ),
          ],
          calls,
        ),
      });

      expect(result.code).toBe(0);
      expect(parseJsonOutput<{ status: ContinuousStatusDto }>(result.stdout)).toEqual({ status });
      expect(calls).toHaveLength(1);
      expect(calls[0]?.url).toBe(
        `http://127.0.0.1:4321/api/projects/${projectId}/continuous/${action}`,
      );
      expect(calls[0]?.method).toBe("POST");
      expect(calls[0]?.body).toBe("{}");
      expect(calls[0]?.authorization).toBe("Bearer tok-0123456789");
      expect(calls[0]?.csrf).toBe("tok-0123456789");
    }
  });

  it("fails clearly when no daemon is running", async () => {
    const { dir, home } = await initialized();
    const result = await runEka(["continuous", "status"], {
      cwd: dir,
      homeDir: home,
      env: {},
    });

    expect(result.code).toBe(1);
    expect(result.stderr).toContain("No local studio daemon is running");
    expect(result.stderr).toContain("eka open");
  });

  it("propagates API errors with their code and exit status", async () => {
    const { dir, home, projectId } = await initialized();
    const calls: FetchCall[] = [];
    const result = await runEka(["continuous", "status", "--json"], {
      cwd: dir,
      homeDir: home,
      env: daemonEnv,
      fetchImpl: stubFetch(
        [
          jsonHandler(
            (url, method) =>
              method === "GET" && url.endsWith(`/api/projects/${projectId}/continuous`),
            {
              error: {
                code: "NOT_FOUND",
                message: `Project ${projectId} not found`,
              },
            },
            404,
          ),
        ],
        calls,
      ),
    });

    expect(result.code).toBe(1);
    const error = parseErrorOutput(result.stderr);
    expect(error.error.code).toBe("NOT_FOUND");
    expect(error.error.message).toContain(projectId);
  });
});
