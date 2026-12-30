import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { homedir, networkInterfaces as osNetworkInterfaces } from "node:os";
import { join, resolve } from "node:path";
import {
  createDb,
  DeployEngine,
  deleteEnvVar as deleteEnvVarRecord,
  type EnvVarRecord,
  getProjectById,
  type LlmClientFactory,
  listEnvVars as listEnvVarsRecords,
  PreviewManager,
  runMigrations,
  runRetention,
  setEnvVar as setEnvVarRecord,
  writeEnvVars,
} from "@ekatools/core";
import {
  classifyStudioHost,
  DEFAULT_PORT,
  EKATOOLS_DIR,
  EkaError,
  type NetworkInterfaceAddress,
  SESSION_TOKEN_ENV,
  type ServerNetworkInfo,
  type StudioHost,
  selectPrivateLanAddress,
  studioUrl,
} from "@ekatools/shared";
import { type AppOptions, createApp } from "./app";
import { previewWebSocketHandlers } from "./preview/proxy";
import { createProjectRunStarter } from "./runs/starter";

export * from "./app";
export * from "./runs/starter";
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
  networkInterfaces?: () => Record<string, NetworkInterfaceAddress[] | undefined>;
  token?: string;
  csrfToken?: string;
  projectId?: string;
  chatRunner?: AppOptions["chatRunner"];
}

export interface ServerHandle {
  url: string;
  urls: Array<{ url: string; kind: "local" | "private" }>;
  host: string;
  mode: "loopback" | "private";
  port: number;
  token: string;
  csrfToken: string;
  stop(): Promise<void>;
}

export function resolveStudioHost(
  raw: string | undefined,
  interfaces: () =>
    | Record<string, NetworkInterfaceAddress[] | undefined>
    | undefined = osNetworkInterfaces,
): StudioHost {
  const requested = (raw ?? "127.0.0.1").trim();
  if (requested.toLowerCase() === "lan") {
    const map = interfaces() ?? {};
    const addresses: NetworkInterfaceAddress[] = [];
    for (const entries of Object.values(map)) {
      if (!entries) continue;
      for (const entry of entries) {
        addresses.push({
          address: entry.address,
          family: entry.family,
          internal: entry.internal,
        });
      }
    }
    const selected = selectPrivateLanAddress(addresses);
    if (!selected) {
      throw new EkaError("VALIDATION_ERROR", "No private LAN address found for host lan", {
        details: { host: raw },
        remediation:
          "Connect to Wi-Fi or a hotspot, or pass an explicit private IP such as 192.168.1.20 with --host.",
      });
    }
    return classifyStudioHost(selected);
  }
  return classifyStudioHost(requested);
}

export async function startServer(opts: StartServerOptions): Promise<ServerHandle> {
  const studio = resolveStudioHost(opts.host, opts.networkInterfaces);
  const host = studio.host;
  const requestedPort = opts.port ?? DEFAULT_PORT;
  const network: ServerNetworkInfo = {
    host,
    mode: studio.mode,
    port: requestedPort,
    urls: [
      {
        url: studioUrl(host, requestedPort),
        kind: studio.mode === "loopback" ? "local" : "private",
      },
    ],
  };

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
  await runRetention(previewDb.db, {
    logDirs: [join(ekatoolsDir, "deployments"), join(ekatoolsDir, "previews")],
  }).catch(() => undefined);
  const previewManager = new PreviewManager({
    db: previewDb,
    projectRoot,
    projectId: opts.projectId ?? "default",
  });
  await previewManager.start();

  const deployEngine = new DeployEngine({
    db: previewDb,
    projectRoot,
    ...(opts.homeDir !== undefined ? { homeDir: opts.homeDir } : {}),
    ...(opts.fetchImpl !== undefined ? { fetchImpl: opts.fetchImpl } : {}),
  });
  const toDeployDto = (record: DeployRecordShape) => ({
    id: record.id,
    projectId: record.projectId,
    provider: record.provider,
    environment: record.environment,
    branch: record.branch,
    commitSha: record.commitSha,
    url: record.url,
    providerId: record.providerId,
    status: record.status,
    logPath: record.logPath,
    rollbackOf: record.rollbackOf,
    createdAt: record.createdAt,
    finishedAt: record.finishedAt,
  });
  type DeployRecordShape = NonNullable<Awaited<ReturnType<typeof deployEngine.getDeployment>>>;
  const toEnvVarDto = (record: EnvVarRecord) => ({
    id: record.id,
    key: record.key,
    provider: record.provider,
    environment: record.environment,
    maskedValue: record.maskedValue,
    updatedAt: record.updatedAt,
  });

  const env = opts.env ?? process.env;
  const homeDir = opts.homeDir ?? homedir();
  const runStarter = createProjectRunStarter({
    db: previewDb.db,
    projectRoot,
    env,
    homeDir,
    ...(opts.llmFactory !== undefined ? { llmFactory: opts.llmFactory } : {}),
    ...(opts.fetchImpl !== undefined ? { fetchImpl: opts.fetchImpl } : {}),
  });

  const appHandle = createApp({
    projectRoot,
    token,
    csrfToken,
    env,
    homeDir,
    db: previewDb.db,
    runStarter,
    network,
    ...(opts.chatRunner ? { chatRunner: opts.chatRunner } : {}),
    ...(opts.webDistPath ? { webDistPath: opts.webDistPath } : {}),
    ...(opts.llmFactory ? { llmFactory: opts.llmFactory } : {}),
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
    previewManager: {
      start: async (input) => {
        const session = await previewManager.startPreview({
          taskId: input.taskId,
          worktree: input.worktree,
          ...(input.projectRoot !== undefined ? { projectRoot: input.projectRoot } : {}),
          ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
          ...(input.command !== undefined ? { command: input.command } : {}),
          ...(input.installFirst !== undefined ? { installFirst: input.installFirst } : {}),
          ...(input.envOptIn !== undefined ? { envOptIn: input.envOptIn } : {}),
        });
        return {
          id: session.id,
          taskId: session.taskId,
          port: session.port,
          url: `/preview/${session.id}/`,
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
          url: `/preview/${session.id}/`,
          status: session.status,
          framework: session.framework,
          startedAt: session.startedAt,
          lastActivityAt: session.startedAt,
        };
      },
      list: (taskId) =>
        previewManager.list(taskId).map((session) => ({
          id: session.id,
          taskId: session.taskId,
          port: session.port,
          url: `/preview/${session.id}/`,
          status: session.status,
          framework: session.framework,
          startedAt: session.startedAt,
          lastActivityAt: session.startedAt,
        })),
      log: (id, lines) => previewManager.log(id, lines),
    },
    deployEngine: {
      preflight: async (input) => {
        const result = await deployEngine.preflight({
          projectId: input.projectId,
          ...(input.projectRoot !== undefined ? { projectRoot: input.projectRoot } : {}),
          provider: input.provider,
          environment: input.environment ?? "production",
          ...(input.branch !== undefined ? { branch: input.branch } : {}),
          ...(input.commitSha !== undefined ? { commitSha: input.commitSha } : {}),
        });
        return {
          provider: result.provider,
          tokenPresent: result.tokenPresent,
          tokenMasked: result.tokenMasked,
          cliAvailable: result.cliAvailable,
          branch: result.branch,
          commitSha: result.commitSha,
          buildCommand: result.buildCommand,
          outputDir: result.outputDir,
          missingEnvKeys: result.missingEnvKeys,
          dirtyTree: result.dirtyTree,
          warnings: result.warnings,
        };
      },
      deploy: (input, emit) => {
        const deploymentPromise = deployEngine.deploy({
          projectId: input.projectId,
          ...(input.projectRoot !== undefined ? { projectRoot: input.projectRoot } : {}),
          provider: input.provider,
          environment: input.environment ?? "production",
          confirm: true,
          ...(input.branch !== undefined ? { branch: input.branch } : {}),
          ...(input.commitSha !== undefined ? { commitSha: input.commitSha } : {}),
          ...(input.buildCommand !== undefined ? { buildCommand: input.buildCommand } : {}),
          ...(input.outputDir !== undefined ? { outputDir: input.outputDir } : {}),
          emit: (line) =>
            emit({
              type: "deploy.log",
              deploymentId: "",
              line: line.text,
              at: new Date().toISOString(),
            }),
        });
        void deploymentPromise.then((record) => {
          emit({
            type: "deploy.status",
            deploymentId: record.id,
            status: record.status,
            at: new Date().toISOString(),
          });
        });
        return deploymentPromise.then(toDeployDto);
      },
      getDeployment: async (id) => {
        const record = await deployEngine.getDeployment(id);
        return record === null ? undefined : toDeployDto(record);
      },
      listDeployments: async (query) => {
        const records = await deployEngine.listDeployments(
          query?.projectId ?? opts.projectId ?? "default",
        );
        return records.map(toDeployDto);
      },
      cancelDeployment: async (id) => {
        deployEngine.cancelDeployment(id);
        const record = await deployEngine.getDeployment(id);
        if (record === null) throw new Error(`Deployment ${id} not found`);
        return toDeployDto(record);
      },
      rollbackDeployment: async (id) => {
        const existing = await deployEngine.getDeployment(id);
        if (existing === null) throw new Error(`Deployment ${id} not found`);
        const owner = await getProjectById(previewDb.db, existing.projectId);
        const record = await deployEngine.rollbackDeployment(id, {
          projectId: existing.projectId,
          ...(owner !== undefined ? { projectRoot: owner.rootPath } : {}),
          confirm: true,
        });
        if (record === null) throw new Error(`Rollback of ${id} failed`);
        return toDeployDto(record);
      },
      setEnvVar: async (input) => {
        const record = await setEnvVarRecord(
          previewDb.db,
          {
            projectId: input.projectId,
            key: input.key,
            value: input.value,
            ...(input.provider !== undefined ? { provider: input.provider } : {}),
            ...(input.environment !== undefined ? { environment: input.environment } : {}),
          },
          opts.homeDir !== undefined ? { homeDir: opts.homeDir } : undefined,
        );
        return toEnvVarDto(record);
      },
      listEnvVars: async (projectId) => {
        const records = await listEnvVarsRecords(previewDb.db, projectId);
        return records.map(toEnvVarDto);
      },
      deleteEnvVar: (id) => deleteEnvVarRecord(previewDb.db, id),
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

  await appHandle.ready();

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
    await previewManager.dispose().catch(() => undefined);
    previewDb.close();
    const message = error instanceof Error ? error.message : String(error);
    throw new EkaError("INTERNAL_ERROR", `Could not bind ${host}:${requestedPort}: ${message}`, {
      remediation: `Choose another port with --port <n>, check that ${host} is assigned to this device, or stop the process using port ${requestedPort}.`,
      cause: error,
    });
  }

  const port = server.port ?? requestedPort;
  const primaryUrl = studioUrl(host, port);
  network.port = port;
  network.urls = [{ url: primaryUrl, kind: studio.mode === "loopback" ? "local" : "private" }];
  let closed = false;
  return {
    url: primaryUrl,
    urls: network.urls,
    host,
    mode: studio.mode,
    port,
    token,
    csrfToken,
    async stop(): Promise<void> {
      if (closed) return;
      closed = true;
      await server.stop(true);
      await previewManager.dispose().catch(() => undefined);
      appHandle.close();
      previewDb.close();
    },
  };
}
