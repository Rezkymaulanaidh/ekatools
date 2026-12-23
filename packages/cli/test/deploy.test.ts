import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DeploymentDtoLike, EnvVarDtoLike } from "../src/lib/api";
import { cleanupDirs, parseJsonOutput, runEka, tempDir } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

const daemonEnv = {
  EKA_DAEMON_URL: "http://127.0.0.1:4321",
  EKA_SESSION_TOKEN: "tok-0123456789",
};

const projectJson = {
  schemaVersion: 1,
  id: "prj_test",
  name: "invoice-app",
  baseBranch: "main",
  outputLanguage: "en",
  agent: { default: "builtin", fallback: [] },
  model: { planner: null, executor: null },
  budget: { tokensPerRun: 200000, usdPerDay: 10 },
  policy: {
    mode: "standard",
    allow: [],
    deny: [],
    requireConfirmation: [],
  },
  preview: { command: null, port: null, idleTimeoutMinutes: 60 },
  deploy: { provider: "vercel", buildCommand: null, outputDir: null },
  contextPolicy: "standard",
};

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

function textHandler(
  match: (url: string, method: string) => boolean,
  text: string,
  contentType = "text/plain",
): RouteHandler {
  return {
    match,
    respond: () => new Response(text, { status: 200, headers: { "Content-Type": contentType } }),
  };
}

function preflightFixture(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    provider: "vercel",
    tokenPresent: true,
    tokenMasked: "verc…1234",
    cliAvailable: true,
    branch: "main",
    commitSha: "7c1d9aa",
    buildCommand: ["bun", "run", "build"],
    outputDir: "dist",
    missingEnvKeys: [],
    dirtyTree: false,
    warnings: [],
    ...overrides,
  };
}

function deploymentFixture(overrides: Partial<DeploymentDtoLike> = {}): DeploymentDtoLike {
  return {
    id: "dep_01",
    projectId: "prj_test",
    provider: "vercel",
    environment: "production",
    branch: "main",
    commitSha: "7c1d9aa",
    url: null,
    providerId: null,
    status: "queued",
    logPath: null,
    rollbackOf: null,
    createdAt: "2026-12-22T10:00:00Z",
    finishedAt: null,
    ...overrides,
  };
}

function envVarFixture(overrides: Partial<EnvVarDtoLike> = {}): EnvVarDtoLike {
  return {
    id: "env_01",
    key: "DATABASE_URL",
    provider: "vercel",
    environment: "production",
    maskedValue: "post…abcd",
    updatedAt: "2026-12-22T10:00:00Z",
    ...overrides,
  };
}

const READY_EVENTS = [
  "event: deployment.status",
  'data: {"deploymentId":"dep_01","status":"building","at":"2026-12-22T10:00:01Z"}',
  "",
  "event: deployment.log",
  'data: {"deploymentId":"dep_01","line":"$ bun run build"}',
  "",
  "event: deployment.status",
  'data: {"deploymentId":"dep_01","status":"ready","at":"2026-12-22T10:00:09Z"}',
  "",
  "",
].join("\n");

const FAILED_EVENTS = [
  "event: deployment.status",
  'data: {"deploymentId":"dep_01","status":"building","at":"2026-12-22T10:00:01Z"}',
  "",
  "event: deployment.log",
  'data: {"deploymentId":"dep_01","line":"error: build failed"}',
  "",
  "event: deployment.status",
  'data: {"deploymentId":"dep_01","status":"failed","at":"2026-12-22T10:00:09Z"}',
  "",
  "",
].join("\n");

function writeProjectJson(dir: string): void {
  // The CLI reads .ekatools/project.json for the project id when --project is omitted.
  mkdirSync(join(dir, ".ekatools"), { recursive: true });
  writeFileSync(join(dir, ".ekatools", "project.json"), `${JSON.stringify(projectJson)}\n`);
}

describe("eka deploy", () => {
  it("prints the confirmation screen from preflight", async () => {
    const dir = tempDir();
    writeProjectJson(dir);
    const calls: FetchCall[] = [];
    const handlers = [
      jsonHandler(
        (url, method) =>
          method === "GET" &&
          url.includes("/api/projects/prj_test/deploy/preflight?provider=vercel"),
        preflightFixture(),
      ),
    ];
    const result = await runEka(["deploy", "--provider", "vercel"], {
      cwd: dir,
      homeDir: dir,
      env: daemonEnv,
      fetchImpl: stubFetch(handlers, calls),
    });
    // Without a TTY and without --yes, the CLI refuses after printing the target.
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("--yes");
    expect(result.stdout).toContain("Deploy invoice-app to Vercel?");
    expect(result.stdout).toContain("Branch   main");
    expect(result.stdout).toContain("Commit   7c1d9aa");
    expect(result.stdout).toContain("Env      production");
    expect(result.stdout).toContain("Build    bun run build → dist/");
    expect(calls[0]?.url).toBe(
      "http://127.0.0.1:4321/api/projects/prj_test/deploy/preflight?provider=vercel",
    );
    // No confirmation was given, so no deployment is started.
    expect(calls.some((call) => call.method === "POST")).toBe(false);
  });

  it("--yes prints the target first and then starts and follows the deployment", async () => {
    const dir = tempDir();
    writeProjectJson(dir);
    const calls: FetchCall[] = [];
    const handlers = [
      jsonHandler(
        (url, method) => method === "GET" && url.includes("/deploy/preflight?provider=vercel"),
        preflightFixture(),
      ),
      jsonHandler(
        (url, method) => method === "POST" && url.endsWith("/api/projects/prj_test/deployments"),
        { deployment: deploymentFixture() },
        201,
      ),
      textHandler(
        (url, method) => method === "GET" && url.includes("/api/deployments/dep_01/events"),
        READY_EVENTS,
        "text/event-stream",
      ),
      jsonHandler((url, method) => method === "GET" && url.endsWith("/api/deployments/dep_01"), {
        deployment: deploymentFixture({
          status: "ready",
          url: "https://invoice-app.vercel.app",
          providerId: "dpl_123",
          logPath: ".ekatools/deployments/dep_01.log",
          finishedAt: "2026-12-22T10:01:00Z",
        }),
      }),
    ];
    const result = await runEka(["deploy", "--provider", "vercel", "--yes"], {
      cwd: dir,
      homeDir: dir,
      env: daemonEnv,
      fetchImpl: stubFetch(handlers, calls),
    });
    expect(result.code).toBe(0);
    const targetIndex = result.stdout.indexOf("Deploy invoice-app to Vercel?");
    expect(targetIndex).toBeGreaterThanOrEqual(0);
    expect(result.stdout).toContain("$ bun run build");
    expect(result.stdout).toContain("✓ Deployed: https://invoice-app.vercel.app");
    const post = calls.find((call) => call.method === "POST");
    expect(post?.url).toBe("http://127.0.0.1:4321/api/projects/prj_test/deployments");
    const body = JSON.parse(post?.body ?? "{}") as Record<string, unknown>;
    expect(body.provider).toBe("vercel");
    expect(body.confirm).toBe(true);
    expect(body.environment).toBe("production");
  });

  it("prints the log path when the deployment fails", async () => {
    const dir = tempDir();
    writeProjectJson(dir);
    const calls: FetchCall[] = [];
    const handlers = [
      jsonHandler(
        (url, method) => method === "GET" && url.includes("/deploy/preflight?provider=vercel"),
        preflightFixture(),
      ),
      jsonHandler(
        (url, method) => method === "POST" && url.endsWith("/api/projects/prj_test/deployments"),
        {
          deployment: deploymentFixture({
            status: "failed",
            logPath: ".ekatools/deployments/dep_01.log",
          }),
        },
        201,
      ),
      textHandler(
        (url, method) => method === "GET" && url.includes("/api/deployments/dep_01/events"),
        FAILED_EVENTS,
        "text/event-stream",
      ),
      jsonHandler((url, method) => method === "GET" && url.endsWith("/api/deployments/dep_01"), {
        deployment: deploymentFixture({
          status: "failed",
          logPath: ".ekatools/deployments/dep_01.log",
          finishedAt: "2026-12-22T10:01:00Z",
        }),
      }),
    ];
    const result = await runEka(["deploy", "--provider", "vercel", "--yes"], {
      cwd: dir,
      homeDir: dir,
      env: daemonEnv,
      fetchImpl: stubFetch(handlers, calls),
    });
    expect(result.code).not.toBe(0);
    expect(result.stdout).toContain("error: build failed");
    expect(result.stdout).toContain("✗ Deployment failed (log: .ekatools/deployments/dep_01.log)");
  });

  it("emits the final deployment dto with --json", async () => {
    const dir = tempDir();
    writeProjectJson(dir);
    const calls: FetchCall[] = [];
    const ready = deploymentFixture({
      status: "ready",
      url: "https://invoice-app.vercel.app",
      providerId: "dpl_123",
      logPath: ".ekatools/deployments/dep_01.log",
      finishedAt: "2026-12-22T10:01:00Z",
    });
    const handlers = [
      jsonHandler(
        (url, method) => method === "GET" && url.includes("/deploy/preflight?provider=vercel"),
        preflightFixture(),
      ),
      jsonHandler(
        (url, method) => method === "POST" && url.endsWith("/api/projects/prj_test/deployments"),
        { deployment: deploymentFixture() },
        201,
      ),
      textHandler(
        (url, method) => method === "GET" && url.includes("/api/deployments/dep_01/events"),
        READY_EVENTS,
        "text/event-stream",
      ),
      jsonHandler((url, method) => method === "GET" && url.endsWith("/api/deployments/dep_01"), {
        deployment: ready,
      }),
    ];
    const result = await runEka(["deploy", "--provider", "vercel", "--yes", "--json"], {
      cwd: dir,
      homeDir: dir,
      env: daemonEnv,
      fetchImpl: stubFetch(handlers, calls),
    });
    expect(result.code).toBe(0);
    const parsed = parseJsonOutput<DeploymentDtoLike>(result.stdout);
    expect(parsed.status).toBe("ready");
    expect(parsed.url).toBe("https://invoice-app.vercel.app");
  });

  it("warns about a dirty tree and missing env keys in the confirmation screen", async () => {
    const dir = tempDir();
    writeProjectJson(dir);
    const calls: FetchCall[] = [];
    const handlers = [
      jsonHandler(
        (url, method) => method === "GET" && url.includes("/deploy/preflight?provider=vercel"),
        preflightFixture({
          dirtyTree: true,
          missingEnvKeys: ["DATABASE_URL"],
          warnings: ["branch task/T-09 is not approved"],
        }),
      ),
    ];
    const result = await runEka(["deploy", "--provider", "vercel"], {
      cwd: dir,
      homeDir: dir,
      env: daemonEnv,
      fetchImpl: stubFetch(handlers, calls),
    });
    // The confirmation screen is printed before the non-interactive refusal.
    expect(result.code).not.toBe(0);
    expect(result.stdout).toContain("! working tree has uncommitted changes");
    expect(result.stdout).toContain("! missing env: DATABASE_URL");
    expect(result.stdout).toContain("! branch task/T-09 is not approved");
  });

  it("lists deployments as a human table", async () => {
    const dir = tempDir();
    writeProjectJson(dir);
    const calls: FetchCall[] = [];
    const handlers = [
      jsonHandler(
        (url, method) => method === "GET" && url.includes("/api/deployments?projectId=prj_test"),
        {
          deployments: [
            deploymentFixture({ status: "ready", url: "https://invoice-app.vercel.app" }),
          ],
        },
      ),
    ];
    const result = await runEka(["deploy", "list"], {
      cwd: dir,
      homeDir: dir,
      env: daemonEnv,
      fetchImpl: stubFetch(handlers, calls),
    });
    expect(result.code).toBe(0);
    for (const column of ["ID", "PROVIDER", "ENV", "STATUS", "BRANCH", "URL"]) {
      expect(result.stdout).toContain(column);
    }
    expect(result.stdout).toContain("dep_01");
    expect(result.stdout).toContain("vercel");
    expect(result.stdout).toContain("production");
    expect(result.stdout).toContain("ready");
    expect(result.stdout).toContain("main");
    expect(result.stdout).toContain("https://invoice-app.vercel.app");
    expect(calls[0]?.url).toBe("http://127.0.0.1:4321/api/deployments?projectId=prj_test");
  });

  it("prints deployment status with --json", async () => {
    const dir = tempDir();
    writeProjectJson(dir);
    const calls: FetchCall[] = [];
    const dto = deploymentFixture({ status: "building" });
    const handlers = [
      jsonHandler((url, method) => method === "GET" && url.endsWith("/api/deployments/dep_01"), {
        deployment: dto,
      }),
    ];
    const result = await runEka(["deploy", "status", "dep_01", "--json"], {
      cwd: dir,
      homeDir: dir,
      env: daemonEnv,
      fetchImpl: stubFetch(handlers, calls),
    });
    expect(result.code).toBe(0);
    expect(parseJsonOutput<DeploymentDtoLike>(result.stdout)).toEqual(dto);
  });

  it("prints a deployment log", async () => {
    const dir = tempDir();
    writeProjectJson(dir);
    const calls: FetchCall[] = [];
    const handlers = [
      textHandler(
        (url, method) => method === "GET" && url.includes("/api/deployments/dep_01/log"),
        "line one\nline two\n",
      ),
    ];
    const result = await runEka(["deploy", "log", "dep_01", "--lines", "5"], {
      cwd: dir,
      homeDir: dir,
      env: daemonEnv,
      fetchImpl: stubFetch(handlers, calls),
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("line one");
    expect(result.stdout).toContain("line two");
    expect(calls[0]?.url).toBe("http://127.0.0.1:4321/api/deployments/dep_01/log?lines=5");
  });

  it("cancels a deployment", async () => {
    const dir = tempDir();
    writeProjectJson(dir);
    const calls: FetchCall[] = [];
    const handlers = [
      jsonHandler(
        (url, method) => method === "POST" && url.endsWith("/api/deployments/dep_01/cancel"),
        { deployment: deploymentFixture({ status: "cancelled" }) },
      ),
    ];
    const result = await runEka(["deploy", "cancel", "dep_01"], {
      cwd: dir,
      homeDir: dir,
      env: daemonEnv,
      fetchImpl: stubFetch(handlers, calls),
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("✓ Deployment dep_01 cancelled");
  });

  it("rolls back with --yes", async () => {
    const dir = tempDir();
    writeProjectJson(dir);
    const calls: FetchCall[] = [];
    const handlers = [
      jsonHandler(
        (url, method) => method === "POST" && url.endsWith("/api/deployments/dep_01/rollback"),
        { deployment: deploymentFixture({ id: "dep_02", status: "ready" }) },
      ),
    ];
    const result = await runEka(["deploy", "rollback", "dep_01", "--yes"], {
      cwd: dir,
      homeDir: dir,
      env: daemonEnv,
      fetchImpl: stubFetch(handlers, calls),
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("dep_01");
    expect(result.stdout).toContain("✓ Rolled back: dep_02 ready");
    expect(calls[0]?.method).toBe("POST");
  });

  it("rejects an unknown provider", async () => {
    const dir = tempDir();
    writeProjectJson(dir);
    const result = await runEka(["deploy", "--provider", "heroku"], {
      cwd: dir,
      homeDir: dir,
      env: daemonEnv,
      fetchImpl: stubFetch([], []),
    });
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("heroku");
  });
});

describe("eka env", () => {
  it("sets an env var and prints the masked value", async () => {
    const dir = tempDir();
    writeProjectJson(dir);
    const calls: FetchCall[] = [];
    const handlers = [
      jsonHandler(
        (url, method) => method === "PUT" && url.endsWith("/api/projects/prj_test/env-vars"),
        { envVar: envVarFixture() },
      ),
    ];
    const result = await runEka(
      [
        "env",
        "set",
        "DATABASE_URL",
        "postgres://u:supersecret@db/app",
        "--provider",
        "vercel",
        "--scope",
        "production",
      ],
      { cwd: dir, homeDir: dir, env: daemonEnv, fetchImpl: stubFetch(handlers, calls) },
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("✓ Set DATABASE_URL");
    expect(result.stdout).toContain("post…abcd");
    expect(result.stdout).not.toContain("supersecret");
    const body = JSON.parse(calls[0]?.body ?? "{}") as Record<string, unknown>;
    expect(body.key).toBe("DATABASE_URL");
    expect(body.value).toBe("postgres://u:supersecret@db/app");
    expect(body.provider).toBe("vercel");
    expect(body.environment).toBe("production");
  });

  it("lists env vars masked and never prints the secret", async () => {
    const dir = tempDir();
    writeProjectJson(dir);
    const calls: FetchCall[] = [];
    const handlers = [
      jsonHandler(
        (url, method) => method === "GET" && url.includes("/api/projects/prj_test/env-vars"),
        { envVars: [envVarFixture()] },
      ),
    ];
    const result = await runEka(["env", "list"], {
      cwd: dir,
      homeDir: dir,
      env: daemonEnv,
      fetchImpl: stubFetch(handlers, calls),
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("DATABASE_URL");
    expect(result.stdout).toContain("post…abcd");
    expect(result.stdout).not.toContain("supersecret");
    expect(result.stdout).not.toContain("postgres://");
  });

  it("unsets an env var by id with --yes", async () => {
    const dir = tempDir();
    writeProjectJson(dir);
    const calls: FetchCall[] = [];
    const handlers = [
      jsonHandler(
        (url, method) => method === "GET" && url.includes("/api/projects/prj_test/env-vars"),
        { envVars: [envVarFixture()] },
      ),
      jsonHandler((url, method) => method === "DELETE" && url.endsWith("/api/env-vars/env_01"), {
        deleted: true,
      }),
    ];
    const result = await runEka(["env", "unset", "env_01", "--yes"], {
      cwd: dir,
      homeDir: dir,
      env: daemonEnv,
      fetchImpl: stubFetch(handlers, calls),
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("✓ Deleted env var env_01");
    expect(calls.some((call) => call.method === "DELETE")).toBe(true);
  });

  it("resolves a key to an id before deleting", async () => {
    const dir = tempDir();
    writeProjectJson(dir);
    const calls: FetchCall[] = [];
    const handlers = [
      jsonHandler(
        (url, method) => method === "GET" && url.includes("/api/projects/prj_test/env-vars"),
        { envVars: [envVarFixture()] },
      ),
      jsonHandler((url, method) => method === "DELETE" && url.endsWith("/api/env-vars/env_01"), {
        deleted: true,
      }),
    ];
    const result = await runEka(["env", "unset", "DATABASE_URL", "--yes"], {
      cwd: dir,
      homeDir: dir,
      env: daemonEnv,
      fetchImpl: stubFetch(handlers, calls),
    });
    expect(result.code).toBe(0);
    expect(calls.some((call) => call.method === "DELETE")).toBe(true);
  });
});
