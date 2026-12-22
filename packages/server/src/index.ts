import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  createDb,
  type LlmClientFactory,
  PreviewManager,
  runMigrations,
  writeEnvVars,
} from "@ekatools/core";
import { DEFAULT_PORT, EKATOOLS_DIR, EkaError, SESSION_TOKEN_ENV } from "@ekatools/shared";
import { createApp } from "./app";
import { previewWebSocketHandlers } from "./preview/proxy";

export * from "./app";
export * from "./static";

export interface StartServerOptions {
  projectRoot: string;
  port?: number;
  host?: string;
  webDistPath?: string;
  env?: Record<string, string | undefined>;
  homeDir?: string;
  llmFactory?: LlmClientFactory;
  fetchImpl?: typeof fetch;
  token?: string;
  csrfToken?: string;
  projectId?: string;
}

export interface ServerHandle {
  url: string;
  port: number;
  token: string;
  csrfToken: string;
  stop(): Promise<void>;
}

export async function startServer(opts: StartServerOptions): Promise<ServerHandle> {
  const host = opts.host ?? "127.0.0.1";
  if (host !== "127.0.0.1" && host !== "localhost") {
    throw new EkaError("VALIDATION_ERROR", "ekatools binds loopback only", {
      details: { host },
      remediation: "Use host 127.0.0.1 (default).",
    });
  }

  const projectRoot = resolve(opts.projectRoot);
  const ekatoolsDir = join(projectRoot, EKATOOLS_DIR);
  mkdirSync(ekatoolsDir, { recursive: true });

  const token = opts.token ?? randomBytes(32).toString("hex");
  const csrfToken = opts.csrfToken ?? randomBytes(16).toString("hex");
  writeEnvVars(join(ekatoolsDir, ".env.local"), { [SESSION_TOKEN_ENV]: token });

  const previewDb = createDb(join(ekatoolsDir, "state.db"));
  try {
    runMigrations(previewDb.raw);
  } catch (error) {
    previewDb.close();
    throw error;
  }
  const previewManager = new PreviewManager({
    db: previewDb,
    projectRoot,
    projectId: opts.projectId ?? "default",
  });
  await previewManager.start();

  const appHandle = createApp({
    projectRoot,
    token,
    csrfToken,
    env: opts.env ?? process.env,
    homeDir: opts.homeDir ?? homedir(),
    ...(opts.webDistPath ? { webDistPath: opts.webDistPath } : {}),
    ...(opts.llmFactory ? { llmFactory: opts.llmFactory } : {}),
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
    previewManager: {
      start: async (input) => {
        const session = await previewManager.startPreview(input);
        return {
          id: session.id,
          taskId: session.taskId,
          port: session.port,
          url: `http://127.0.0.1:${session.port}`,
          status: session.status,
          framework: session.framework,
          startedAt: session.startedAt,
          lastActivityAt: session.startedAt,
        };
      },
      stop: async (id) => {
        await previewManager.stop(id);
        return { status: "stopped" };
      },
      get: (id) => {
        const session = previewManager.get(id);
        if (!session) return undefined;
        return {
          id: session.id,
          taskId: session.taskId,
          port: session.port,
          url: `http://127.0.0.1:${session.port}`,
          status: session.status,
          framework: session.framework,
          startedAt: session.startedAt,
          lastActivityAt: session.startedAt,
        };
      },
      list: (taskId) =>
        previewManager
          .list()
          .filter((session) => taskId === undefined || session.taskId === taskId)
          .map((session) => ({
            id: session.id,
            taskId: session.taskId,
            port: session.port,
            url: `http://127.0.0.1:${session.port}`,
            status: session.status,
            framework: session.framework,
            startedAt: session.startedAt,
            lastActivityAt: session.startedAt,
          })),
      log: (id, lines) => previewManager.log(id, lines),
    },
    previewLookup: (previewId: string) => {
      const session = previewManager.get(previewId);
      if (!session) return undefined;
      return {
        port: session.port,
        status: session.status,
        onActivity: () => previewManager.touch(previewId),
      };
    },
  });

  const requestedPort = opts.port ?? DEFAULT_PORT;
  let server: ReturnType<typeof Bun.serve>;
  try {
    server = Bun.serve({
      hostname: host,
      port: requestedPort,
      fetch: appHandle.app.fetch,
      websocket: {
        open(ws) {
          previewWebSocketHandlers.open(ws as never);
        },
        message(ws, message) {
          previewWebSocketHandlers.message(ws as never, message as string | Uint8Array);
        },
        close(ws) {
          previewWebSocketHandlers.close(ws as never);
        },
      },
    });
  } catch (error) {
    appHandle.close();
    const message = error instanceof Error ? error.message : String(error);
    throw new EkaError("INTERNAL_ERROR", `Could not bind ${host}:${requestedPort}: ${message}`, {
      remediation: `Choose another port with --port <n> or stop the process using port ${requestedPort}.`,
      cause: error,
    });
  }

  const port = server.port ?? requestedPort;
  let closed = false;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    token,
    csrfToken,
    async stop(): Promise<void> {
      if (closed) return;
      closed = true;
      await server.stop(true);
      appHandle.close();
    },
  };
}
