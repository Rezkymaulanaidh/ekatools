import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { type LlmClientFactory, writeEnvVars } from "@ekatools/core";
import { DEFAULT_PORT, EKATOOLS_DIR, EkaError, SESSION_TOKEN_ENV } from "@ekatools/shared";
import { createApp } from "./app";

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

  const appHandle = createApp({
    projectRoot,
    token,
    csrfToken,
    env: opts.env ?? process.env,
    homeDir: opts.homeDir ?? homedir(),
    ...(opts.webDistPath ? { webDistPath: opts.webDistPath } : {}),
    ...(opts.llmFactory ? { llmFactory: opts.llmFactory } : {}),
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
  });

  const requestedPort = opts.port ?? DEFAULT_PORT;
  let server: ReturnType<typeof Bun.serve>;
  try {
    server = Bun.serve({
      hostname: host,
      port: requestedPort,
      fetch: appHandle.app.fetch,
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
