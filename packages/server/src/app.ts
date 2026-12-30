import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  createDb,
  createDefaultRegistry,
  type DockerCli,
  type LlmClientFactory,
  runMigrations,
} from "@ekatools/core";
import {
  APP_VERSION,
  classifyStudioHost,
  EKATOOLS_DIR,
  type ServerNetworkInfo,
  whitelistedOrigins,
} from "@ekatools/shared";
import { Hono } from "hono";
import { ChatRegistry } from "./chat/registry";
import { authMiddleware, csrfCookieMiddleware, csrfMiddleware, isApiPath } from "./middleware/auth";
import { hostHeaderMiddleware, originMiddleware } from "./middleware/cors";
import { handleError, handleNotFound, requestIdMiddleware } from "./middleware/errors";
import { createProxyHandler, type PreviewLookup } from "./preview/proxy";
import { registerAdapterRoutes } from "./routes/adapters";
import { registerAnalyticsRoutes } from "./routes/analytics";
import { registerArtifactRoutes } from "./routes/artifacts";
import { registerChatRoutes } from "./routes/chat";
import { registerConfigRoutes } from "./routes/config";
import type { DeployEngineLike, PreviewManagerLike, RouteContext } from "./routes/context";
import { registerContinuousRoutes } from "./routes/continuous";
import { registerDeploymentRoutes } from "./routes/deployments";
import { registerExportRoutes } from "./routes/export";
import { registerGraphRoutes } from "./routes/graph";
import { registerHealthRoutes } from "./routes/health";
import { registerNetworkRoutes } from "./routes/network";
import { registerPlanRoutes } from "./routes/plan";
import { registerPlanningRoutes } from "./routes/planning";
import { registerPreviewRoutes } from "./routes/previews";
import { registerProjectRoutes } from "./routes/projects";
import { registerProviderRoutes } from "./routes/providers";
import { registerRunRoutes } from "./routes/runs";
import { registerTaskRoutes } from "./routes/tasks";
import { registerWorkspaceRoutes } from "./routes/workspace";
import { ContinuousScheduler } from "./runs/scheduler";
import { RunRegistry } from "./runs/store";
import { createStaticHandler } from "./static";

export interface AppOptions {
  projectRoot: string;
  token: string;
  csrfToken: string;
  webDistPath?: string;
  env?: Record<string, string | undefined>;
  homeDir?: string;
  llmFactory?: LlmClientFactory;
  fetchImpl?: typeof fetch;
  version?: string;
  now?: () => number;
  runStarter?: RouteContext["runStarter"];
  adapterDetector?: RouteContext["adapterDetector"];
  previewManager?: PreviewManagerLike;
  previewLookup?: PreviewLookup;
  deployEngine?: DeployEngineLike;
  pluginRegistry?: RouteContext["pluginRegistry"];
  notifyDesktop?: RouteContext["notifyDesktop"];
  chatRunner?: RouteContext["chatRunner"];
  network?: ServerNetworkInfo;
  /** Reuse an existing connection instead of opening and owning one. */
  db?: RouteContext["db"];
  schedulerIntervalMs?: number;
  maxConcurrentRuns?: number;
  dockerCli?: DockerCli;
  schedulerStarter?: RouteContext["runStarter"];
}

export interface AppHandle {
  app: Hono;
  ready(): Promise<void>;
  close(): void;
  db: RouteContext["db"];
}

export async function createApp(opts: AppOptions): Promise<AppHandle> {
  const projectRoot = resolve(opts.projectRoot);
  const env = opts.env ?? process.env;
  const homeDir = opts.homeDir ?? homedir();
  const pluginRegistry =
    opts.pluginRegistry ??
    (await createDefaultRegistry({
      homeDir,
      env,
    }));
  const ekatoolsDir = join(projectRoot, EKATOOLS_DIR);
  mkdirSync(ekatoolsDir, { recursive: true });

  const ownedDb = opts.db === undefined ? createDb(join(ekatoolsDir, "state.db")) : null;
  if (ownedDb !== null) {
    try {
      runMigrations(ownedDb.raw);
    } catch (error) {
      ownedDb.close();
      throw error;
    }
  }
  let db: RouteContext["db"];
  if (opts.db !== undefined) {
    db = opts.db;
  } else if (ownedDb !== null) {
    db = ownedDb.db;
  } else {
    throw new Error("database handle unavailable");
  }

  const network: ServerNetworkInfo = opts.network ?? {
    host: "127.0.0.1",
    mode: "loopback",
    port: 4321,
    urls: [{ url: "http://127.0.0.1:4321", kind: "local" }],
  };
  const ctx: RouteContext = {
    db,
    projectRoot,
    env,
    homeDir,
    now: opts.now ?? Date.now,
    token: opts.token,
    csrfToken: opts.csrfToken,
    version: opts.version ?? APP_VERSION,
    pluginRegistry,
    network,
    ...(opts.llmFactory ? { llmFactory: opts.llmFactory } : {}),
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
    ...(opts.runStarter ? { runStarter: opts.runStarter } : {}),
    ...(opts.adapterDetector ? { adapterDetector: opts.adapterDetector } : {}),
    ...(opts.previewManager ? { previewManager: opts.previewManager } : {}),
    ...(opts.previewLookup ? { previewLookup: opts.previewLookup } : {}),
    ...(opts.deployEngine ? { deployEngine: opts.deployEngine } : {}),
    ...(opts.notifyDesktop ? { notifyDesktop: opts.notifyDesktop } : {}),
    ...(opts.chatRunner ? { chatRunner: opts.chatRunner } : {}),
  };

  const app = new Hono();
  app.onError(handleError);
  app.notFound(handleNotFound);

  app.use("*", requestIdMiddleware(ctx.now));
  app.use("*", hostHeaderMiddleware(network));
  app.use("*", originMiddleware(network));
  app.use("*", csrfCookieMiddleware(opts.csrfToken));

  registerHealthRoutes(app, ctx);

  app.use("/api/*", authMiddleware(opts.token));
  app.use("/api/*", csrfMiddleware(opts.csrfToken));

  registerProjectRoutes(app, ctx);
  registerAdapterRoutes(
    app,
    ctx,
    ctx.adapterDetector ?? (() => ctx.pluginRegistry.detectAllAdapters()),
  );
  registerPlanRoutes(app, ctx);
  registerPlanningRoutes(app, ctx);
  registerArtifactRoutes(app, ctx);
  registerTaskRoutes(app, ctx);
  registerWorkspaceRoutes(app, ctx);
  const registry = new RunRegistry(ctx);
  const schedulerCtx: RouteContext = opts.schedulerStarter
    ? { ...ctx, runStarter: opts.schedulerStarter }
    : ctx;
  const scheduler = new ContinuousScheduler({
    ctx: schedulerCtx,
    registry,
    ...(opts.maxConcurrentRuns !== undefined ? { maxConcurrentRuns: opts.maxConcurrentRuns } : {}),
    ...(opts.schedulerIntervalMs !== undefined ? { intervalMs: opts.schedulerIntervalMs } : {}),
    ...(opts.dockerCli !== undefined ? { dockerCli: opts.dockerCli } : {}),
  });
  void scheduler.start();
  registerRunRoutes(app, ctx, registry, scheduler);
  registerContinuousRoutes(app, scheduler);
  const chatRegistry = new ChatRegistry(ctx);
  registerChatRoutes(app, ctx, chatRegistry);
  registerConfigRoutes(app, ctx, scheduler);
  registerAnalyticsRoutes(app, ctx);
  registerProviderRoutes(app, ctx);
  registerExportRoutes(app, ctx);
  registerGraphRoutes(app, ctx);
  registerNetworkRoutes(app, ctx);
  if (ctx.previewManager !== undefined) registerPreviewRoutes(app, ctx);
  if (ctx.deployEngine !== undefined) registerDeploymentRoutes(app, ctx);

  const previewProxyHandler = createProxyHandler({
    token: opts.token,
    lookup: ctx.previewLookup ?? (() => undefined),
    studioOrigin: () =>
      [...whitelistedOrigins(classifyStudioHost(network.host), network.port), "'self'"].join(" "),
  });
  app.all("/preview/:previewId/*", (c) => {
    const env = c.env as { upgrade?: (req: Request, options?: { data?: unknown }) => boolean };
    return previewProxyHandler(c.req.raw, {
      upgrade: (req, requestOpts) => {
        if (typeof env?.upgrade !== "function") return false;
        return env.upgrade(req, requestOpts);
      },
    });
  });

  const staticHandler = createStaticHandler(opts.webDistPath);
  app.get("*", (c, next) => {
    if (isApiPath(c.req.path)) return next();
    return staticHandler(c);
  });

  let closed = false;
  return {
    app,
    db,
    ready(): Promise<void> {
      return scheduler.ready;
    },
    close(): void {
      if (closed) return;
      closed = true;
      void scheduler.close().catch(() => undefined);
      chatRegistry.close();
      ownedDb?.close();
    },
  };
}
