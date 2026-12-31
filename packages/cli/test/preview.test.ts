import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PreviewDtoLike } from "../src/lib/api";
import { cleanupDirs, parseJsonOutput, runEka, tempDir } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

const daemonEnv = {
  EKA_DAEMON_URL: "http://127.0.0.1:4321",
  EKA_SESSION_TOKEN: "tok-0123456789",
};

function previewFixture(overrides: Partial<PreviewDtoLike> = {}): PreviewDtoLike {
  return {
    id: "pv_T-01_test",
    taskId: "T-01",
    port: 5173,
    url: "http://127.0.0.1:5173",
    status: "ready",
    framework: "vite",
    startedAt: "2026-12-22T10:00:00Z",
    lastActivityAt: "2026-12-22T10:00:05Z",
    ...overrides,
  };
}

interface FetchCall {
  url: string;
  method: string;
  body?: string;
}

interface RouteHandler {
  match: (url: string, method: string) => boolean;
  respond: (url: string, method: string, body?: string) => Response;
}

function stubFetch(handlers: RouteHandler[], calls: FetchCall[]): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : undefined;
    calls.push({ url, method, ...(body !== undefined ? { body } : {}) });
    const handler = handlers.find((candidate) => candidate.match(url, method));
    if (handler === undefined) {
      return new Response(JSON.stringify({ error: { code: "NOT_FOUND", message: url } }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }
    return handler.respond(url, method, body);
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

function textHandler(match: (url: string, method: string) => boolean, text: string): RouteHandler {
  return {
    match,
    respond: () => new Response(text, { status: 200, headers: { "Content-Type": "text/plain" } }),
  };
}

describe("eka preview", () => {
  it("starts a preview and prints the ready url", async () => {
    const dir = tempDir();
    const calls: FetchCall[] = [];
    const dto = previewFixture();
    const handlers = [
      jsonHandler(
        (url, method) => method === "POST" && url.endsWith("/api/tasks/T-01/preview/start"),
        { preview: dto },
        201,
      ),
      jsonHandler((url, method) => method === "GET" && url.endsWith("/api/previews/pv_T-01_test"), {
        preview: dto,
      }),
    ];
    const result = await runEka(["preview", "start", "--task", "T-01"], {
      cwd: dir,
      homeDir: dir,
      env: daemonEnv,
      fetchImpl: stubFetch(handlers, calls),
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("✓ Preview ready: http://127.0.0.1:5173");
    expect(calls[0]?.url).toBe("http://127.0.0.1:4321/api/tasks/T-01/preview/start");
    expect(calls[0]?.method).toBe("POST");
  });

  it("emits the preview dto with --json", async () => {
    const dir = tempDir();
    const calls: FetchCall[] = [];
    const dto = previewFixture();
    const handlers = [
      jsonHandler(
        (url, method) => method === "POST" && url.endsWith("/api/tasks/T-01/preview/start"),
        { preview: dto },
        201,
      ),
      jsonHandler((url, method) => method === "GET" && url.endsWith("/api/previews/pv_T-01_test"), {
        preview: dto,
      }),
    ];
    const result = await runEka(["preview", "start", "--task", "T-01", "--json"], {
      cwd: dir,
      homeDir: dir,
      env: daemonEnv,
      fetchImpl: stubFetch(handlers, calls),
    });
    expect(result.code).toBe(0);
    const parsed = parseJsonOutput<PreviewDtoLike>(result.stdout);
    expect(parsed).toEqual(dto);
  });

  it("passes --install as installFirst", async () => {
    const dir = tempDir();
    const calls: FetchCall[] = [];
    const dto = previewFixture();
    const handlers = [
      jsonHandler(
        (url, method) => method === "POST" && url.endsWith("/api/tasks/T-01/preview/start"),
        { preview: dto },
        201,
      ),
      jsonHandler((url, method) => method === "GET" && url.endsWith("/api/previews/pv_T-01_test"), {
        preview: dto,
      }),
    ];
    const result = await runEka(["preview", "start", "--task", "T-01", "--install"], {
      cwd: dir,
      homeDir: dir,
      env: daemonEnv,
      fetchImpl: stubFetch(handlers, calls),
    });
    expect(result.code).toBe(0);
    const body = JSON.parse(calls[0]?.body ?? "{}") as { installFirst?: boolean };
    expect(body.installFirst).toBe(true);
  });

  it("passes --app as appId to the preview start API", async () => {
    const dir = tempDir();
    const calls: FetchCall[] = [];
    const dto = previewFixture();
    const handlers = [
      jsonHandler(
        (url, method) => method === "POST" && url.endsWith("/api/tasks/T-01/preview/start"),
        { preview: dto },
        201,
      ),
      jsonHandler((url, method) => method === "GET" && url.endsWith("/api/previews/pv_T-01_test"), {
        preview: dto,
      }),
    ];
    const result = await runEka(["preview", "start", "--task", "T-01", "--app", "web"], {
      cwd: dir,
      homeDir: dir,
      env: daemonEnv,
      fetchImpl: stubFetch(handlers, calls),
    });
    expect(result.code).toBe(0);
    const body = JSON.parse(calls[0]?.body ?? "{}") as { appId?: string };
    expect(body.appId).toBe("web");
  });

  it("starts a base-branch preview from the local project id", async () => {
    const dir = tempDir();
    mkdirSync(join(dir, ".ekatools"), { recursive: true });
    writeFileSync(join(dir, ".ekatools", "project.json"), JSON.stringify({ id: "proj_local" }));
    const calls: FetchCall[] = [];
    const dto = previewFixture({ id: "pv_base_test", taskId: "base" });
    const handlers = [
      jsonHandler(
        (url, method) =>
          method === "POST" && url.endsWith("/api/projects/proj_local/preview/start"),
        { preview: dto },
        201,
      ),
      jsonHandler((url, method) => method === "GET" && url.endsWith("/api/previews/pv_base_test"), {
        preview: dto,
      }),
    ];
    const result = await runEka(["preview", "start", "--base"], {
      cwd: dir,
      homeDir: dir,
      env: daemonEnv,
      fetchImpl: stubFetch(handlers, calls),
    });
    expect(result.code).toBe(0);
    expect(calls[0]?.url).toBe("http://127.0.0.1:4321/api/projects/proj_local/preview/start");
    expect(result.stdout).toContain("✓ Preview ready: http://127.0.0.1:5173");
  });

  it("lists previews as a human table", async () => {
    const dir = tempDir();
    const calls: FetchCall[] = [];
    const dto = previewFixture();
    const handlers = [
      jsonHandler((url, method) => method === "GET" && url.endsWith("/api/previews"), {
        previews: [dto],
      }),
    ];
    const result = await runEka(["preview", "list"], {
      cwd: dir,
      homeDir: dir,
      env: daemonEnv,
      fetchImpl: stubFetch(handlers, calls),
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("ID");
    expect(result.stdout).toContain("TASK");
    expect(result.stdout).toContain("STATUS");
    expect(result.stdout).toContain("PORT");
    expect(result.stdout).toContain("URL");
    expect(result.stdout).toContain("pv_T-01_test");
    expect(result.stdout).toContain("ready");
    expect(result.stdout).toContain("5173");
    expect(result.stdout).toContain("http://127.0.0.1:5173");
    expect(calls[0]?.url).toBe("http://127.0.0.1:4321/api/previews");
  });

  it("filters the list by task id", async () => {
    const dir = tempDir();
    const calls: FetchCall[] = [];
    const dto = previewFixture();
    const handlers = [
      jsonHandler((url, method) => method === "GET" && url.includes("/api/previews?taskId=T-01"), {
        previews: [dto],
      }),
    ];
    const result = await runEka(["preview", "list", "T-01"], {
      cwd: dir,
      homeDir: dir,
      env: daemonEnv,
      fetchImpl: stubFetch(handlers, calls),
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("pv_T-01_test");
    expect(calls[0]?.url).toBe("http://127.0.0.1:4321/api/previews?taskId=T-01");
  });

  it("outputs the preview array with --json on list", async () => {
    const dir = tempDir();
    const calls: FetchCall[] = [];
    const dto = previewFixture();
    const handlers = [
      jsonHandler((url, method) => method === "GET" && url.endsWith("/api/previews"), {
        previews: [dto],
      }),
    ];
    const result = await runEka(["preview", "list", "--json"], {
      cwd: dir,
      homeDir: dir,
      env: daemonEnv,
      fetchImpl: stubFetch(handlers, calls),
    });
    expect(result.code).toBe(0);
    const parsed = parseJsonOutput<{ previews: PreviewDtoLike[] }>(result.stdout);
    expect(parsed.previews).toEqual([dto]);
  });

  it("prints 'no previews' for an empty list", async () => {
    const dir = tempDir();
    const calls: FetchCall[] = [];
    const handlers = [
      jsonHandler((url, method) => method === "GET" && url.endsWith("/api/previews"), {
        previews: [],
      }),
    ];
    const result = await runEka(["preview", "list"], {
      cwd: dir,
      homeDir: dir,
      env: daemonEnv,
      fetchImpl: stubFetch(handlers, calls),
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("No previews running.");
  });

  it("stops a preview and prints the status", async () => {
    const dir = tempDir();
    const calls: FetchCall[] = [];
    const dto = previewFixture({ status: "stopped" });
    const handlers = [
      jsonHandler(
        (url, method) => method === "POST" && url.endsWith("/api/previews/pv_T-01_test/stop"),
        { preview: dto },
      ),
    ];
    const result = await runEka(["preview", "stop", "pv_T-01_test"], {
      cwd: dir,
      homeDir: dir,
      env: daemonEnv,
      fetchImpl: stubFetch(handlers, calls),
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("✓ Preview pv_T-01_test stopped");
    expect(calls[0]?.url).toBe("http://127.0.0.1:4321/api/previews/pv_T-01_test/stop");
    expect(calls[0]?.method).toBe("POST");
  });

  it("outputs the stopped dto with --json on stop", async () => {
    const dir = tempDir();
    const calls: FetchCall[] = [];
    const dto = previewFixture({ status: "stopped" });
    const handlers = [
      jsonHandler(
        (url, method) => method === "POST" && url.endsWith("/api/previews/pv_T-01_test/stop"),
        { preview: dto },
      ),
    ];
    const result = await runEka(["preview", "stop", "pv_T-01_test", "--json"], {
      cwd: dir,
      homeDir: dir,
      env: daemonEnv,
      fetchImpl: stubFetch(handlers, calls),
    });
    expect(result.code).toBe(0);
    const parsed = parseJsonOutput<PreviewDtoLike>(result.stdout);
    expect(parsed).toEqual(dto);
  });

  it("prints the log text", async () => {
    const dir = tempDir();
    const calls: FetchCall[] = [];
    const handlers = [
      textHandler(
        (url, method) => method === "GET" && url.includes("/api/previews/pv_T-01_test/log"),
        "[preview] spawned pid=123\n[preview] ready\n",
      ),
    ];
    const result = await runEka(["preview", "log", "pv_T-01_test"], {
      cwd: dir,
      homeDir: dir,
      env: daemonEnv,
      fetchImpl: stubFetch(handlers, calls),
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("[preview] spawned pid=123");
    expect(result.stdout).toContain("[preview] ready");
    expect(calls[0]?.url).toBe("http://127.0.0.1:4321/api/previews/pv_T-01_test/log");
  });

  it("passes --lines to the log request", async () => {
    const dir = tempDir();
    const calls: FetchCall[] = [];
    const handlers = [
      textHandler(
        (url, method) => method === "GET" && url.includes("/api/previews/pv_T-01_test/log"),
        "tail line\n",
      ),
    ];
    const result = await runEka(["preview", "log", "pv_T-01_test", "--lines", "5"], {
      cwd: dir,
      homeDir: dir,
      env: daemonEnv,
      fetchImpl: stubFetch(handlers, calls),
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("tail line");
    expect(calls[0]?.url).toBe("http://127.0.0.1:4321/api/previews/pv_T-01_test/log?lines=5");
  });

  it("outputs the log as json with --json", async () => {
    const dir = tempDir();
    const calls: FetchCall[] = [];
    const handlers = [
      textHandler(
        (url, method) => method === "GET" && url.includes("/api/previews/pv_T-01_test/log"),
        "log line\n",
      ),
    ];
    const result = await runEka(["preview", "log", "pv_T-01_test", "--json"], {
      cwd: dir,
      homeDir: dir,
      env: daemonEnv,
      fetchImpl: stubFetch(handlers, calls),
    });
    expect(result.code).toBe(0);
    const parsed = parseJsonOutput<{ previewId: string; log: string }>(result.stdout);
    expect(parsed.previewId).toBe("pv_T-01_test");
    expect(parsed.log).toBe("log line\n");
  });

  it("follows preview status events with --follow", async () => {
    const dir = tempDir();
    const calls: FetchCall[] = [];
    const sseBody = [
      "event: preview.status",
      "id: pv_T-01_test:2026-12-22T10:00:00Z",
      'data: {"previewId":"pv_T-01_test","status":"ready","at":"2026-12-22T10:00:00Z"}',
      "",
      ": heartbeat",
      "",
    ].join("\n");
    const handlers: RouteHandler[] = [
      textHandler(
        (url, method) => method === "GET" && url.includes("/api/previews/pv_T-01_test/log"),
        "log line\n",
      ),
      {
        match: (url: string, method: string) =>
          method === "GET" && url.includes("/api/previews/pv_T-01_test/events"),
        respond: () =>
          new Response(sseBody, {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          }),
      },
    ];
    const result = await runEka(["preview", "log", "pv_T-01_test", "--follow"], {
      cwd: dir,
      homeDir: dir,
      env: daemonEnv,
      fetchImpl: stubFetch(handlers, calls),
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("log line");
    expect(result.stdout).toContain("preview ready");
    expect(calls.some((call) => call.url.includes("/events"))).toBe(true);
  });

  it("fails with an error when the daemon is not reachable", async () => {
    const dir = tempDir();
    const result = await runEka(["preview", "list", "--json"], {
      cwd: dir,
      homeDir: dir,
      env: {},
    });
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("error");
  });

  it("surfaces a preview start failure as a non-zero exit", async () => {
    const dir = tempDir();
    const calls: FetchCall[] = [];
    const handlers = [
      jsonHandler(
        (url, method) => method === "POST" && url.endsWith("/api/tasks/T-01/preview/start"),
        { error: { code: "PREVIEW_NO_WORKTREE", message: "Task T-01 has no worktree yet" } },
        409,
      ),
    ];
    const result = await runEka(["preview", "start", "--task", "T-01"], {
      cwd: dir,
      homeDir: dir,
      env: daemonEnv,
      fetchImpl: stubFetch(handlers, calls),
    });
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("Task T-01 has no worktree yet");
  });
});
