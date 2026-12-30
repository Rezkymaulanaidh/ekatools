import { readFileSync } from "node:fs";
import { getProjectById, listProjects, readProjectConfig } from "@ekatools/core";
import type { DeploymentDto, DeploymentStatus } from "@ekatools/shared";
import {
  deployProviderSchema,
  EkaError,
  rollbackDeploymentRequestSchema,
  setEnvVarRequestSchema,
  startDeploymentRequestSchema,
} from "@ekatools/shared";
import type { Hono } from "hono";
import { validationError } from "../middleware/errors";
import type { DeployEmit, DeployEngineLike, DeployEvent, RouteContext } from "./context";
import { parseJsonBody, requireProject, requireProjectById } from "./helpers";

const HEARTBEAT_MS = 15_000;

const TERMINAL_STATUSES: ReadonlySet<DeploymentStatus> = new Set(["ready", "failed", "cancelled"]);

/**
 * Core deploy error code -> HTTP status.
 *
 * | code                    | status |
 * |-------------------------|--------|
 * | DEPLOY_NOT_FOUND        | 404    |
 * | DEPLOY_ALREADY_RUNNING  | 409    |
 * | DEPLOY_CANCELLED        | 409    |
 * | DEPLOY_TOKEN_MISSING    | 422    |
 * | DEPLOY_TOKEN_INVALID    | 422    |
 * | DEPLOY_CLI_MISSING      | 422    |
 * | DEPLOY_MISSING_ENV      | 422    |
 * | DEPLOY_BUILD_FAILED     | 422    |
 * | DEPLOY_UPLOAD_FAILED    | 502    |
 * | DEPLOY_TIMEOUT          | 504    |
 * | DEPLOY_INVALID_STATE    | 409    |
 * | DEPLOY_ROLLBACK_CONFIG_MISSING | 422 |
 * | DEPLOY_ROLLBACK_UNSUPPORTED | 422 |
 * | DEPLOY_ROLLBACK_FAILED  | 502    |
 * | anything else           | 500    |
 */
const DEPLOY_ERROR_STATUS: Record<string, number> = {
  DEPLOY_NOT_FOUND: 404,
  DEPLOY_ALREADY_RUNNING: 409,
  DEPLOY_CANCELLED: 409,
  DEPLOY_TOKEN_MISSING: 422,
  DEPLOY_TOKEN_INVALID: 422,
  DEPLOY_CLI_MISSING: 422,
  DEPLOY_MISSING_ENV: 422,
  DEPLOY_BUILD_FAILED: 422,
  DEPLOY_UPLOAD_FAILED: 502,
  DEPLOY_TIMEOUT: 504,
  DEPLOY_INVALID_STATE: 409,
  DEPLOY_ROLLBACK_CONFIG_MISSING: 422,
  DEPLOY_ROLLBACK_UNSUPPORTED: 422,
  DEPLOY_ROLLBACK_FAILED: 502,
};

function deployError(code: string, message: string, remediation?: string): EkaError {
  return new EkaError(code, message, {
    ...(remediation !== undefined ? { remediation } : {}),
    httpStatus: DEPLOY_ERROR_STATUS[code] ?? 500,
  });
}

async function runDeployOperation<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof EkaError && Object.hasOwn(DEPLOY_ERROR_STATUS, error.code)) {
      throw deployError(error.code, error.message, error.remediation);
    }
    throw error;
  }
}

function isTerminal(status: DeploymentStatus): boolean {
  return TERMINAL_STATUSES.has(status);
}

function nowIso(): string {
  return new Date().toISOString();
}

function tailLines(text: string, count: number): string {
  const lines = text.split("\n");
  const body = lines[lines.length - 1] === "" ? lines.slice(0, -1) : lines;
  return body.slice(-count).join("\n");
}

function readLogText(engine: DeployEngineLike, deployment: DeploymentDto, lines?: number): string {
  if (engine.log !== undefined) {
    return lines === undefined ? engine.log(deployment.id) : engine.log(deployment.id, lines);
  }
  if (deployment.logPath === null) return "";
  let text: string;
  try {
    text = readFileSync(deployment.logPath, "utf8");
  } catch {
    return "";
  }
  return lines === undefined ? text : tailLines(text, lines);
}

function logLines(engine: DeployEngineLike, deployment: DeploymentDto): string[] {
  const text = readLogText(engine, deployment);
  if (text.length === 0) return [];
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function parseLinesParam(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const value = Number.parseInt(raw, 10);
  if (!Number.isInteger(value) || value <= 0 || String(value) !== raw.trim()) {
    throw validationError("Invalid lines parameter", ["lines: expected a positive integer"]);
  }
  return value;
}

async function requireDeployment(
  ctx: RouteContext,
  engine: DeployEngineLike,
  id: string,
): Promise<DeploymentDto> {
  const deployment = await engine.getDeployment(id);
  if (!deployment) {
    throw new EkaError("NOT_FOUND", `Deployment ${id} not found`);
  }
  const project = await getProjectById(ctx.db, deployment.projectId);
  if (!project) {
    throw new EkaError("NOT_FOUND", `Deployment ${id} not found`);
  }
  readProjectConfig(project.rootPath);
  return deployment;
}

type DeploySubscriber = (event: DeployEvent) => void;

export function registerDeploymentRoutes(app: Hono, ctx: RouteContext): void {
  const engine = ctx.deployEngine;
  if (engine === undefined) {
    throw new EkaError("INTERNAL_ERROR", "Deploy engine is not configured", {
      remediation: "Start the server through `eka open` so the deploy engine is wired up.",
    });
  }

  // Active deployments in this process -> SSE subscribers. Emitted events are
  // fanned out to every connected stream; history is replayed from the log file.
  const subscribers = new Map<string, Set<DeploySubscriber>>();

  const emit: DeployEmit = (event) => {
    const listeners = subscribers.get(event.deploymentId);
    if (listeners === undefined) return;
    for (const listener of listeners) listener(event);
  };

  const subscribe = (deploymentId: string, listener: DeploySubscriber): (() => void) => {
    let listeners = subscribers.get(deploymentId);
    if (listeners === undefined) {
      listeners = new Set();
      subscribers.set(deploymentId, listeners);
    }
    listeners.add(listener);
    return () => {
      const current = subscribers.get(deploymentId);
      if (current === undefined) return;
      current.delete(listener);
      if (current.size === 0) subscribers.delete(deploymentId);
    };
  };

  app.get("/api/projects/:id/deploy/preflight", async (c) => {
    const project = await requireProjectById(ctx, c.req.param("id"));
    const provider = deployProviderSchema.safeParse(c.req.query("provider"));
    if (!provider.success) {
      throw validationError("Invalid provider", ["provider: expected a lowercase provider slug"]);
    }
    ctx.pluginRegistry.requireDeployProvider(provider.data);
    const preflight = await runDeployOperation(() =>
      engine.preflight({
        projectId: project.id,
        projectRoot: project.rootPath,
        provider: provider.data,
      }),
    );
    return c.json(preflight);
  });

  app.post("/api/projects/:id/deployments", async (c) => {
    const project = await requireProjectById(ctx, c.req.param("id"));
    const body = await parseJsonBody(c, startDeploymentRequestSchema);
    ctx.pluginRegistry.requireDeployProvider(body.provider);
    if (body.confirm !== true) {
      throw new EkaError("CONFIRMATION_REQUIRED", "Deploy requires explicit confirmation", {
        details: { provider: body.provider },
        remediation: "Show the deploy target to the user and resend with confirm: true.",
        httpStatus: 409,
      });
    }
    const deployment = await runDeployOperation(() =>
      engine.deploy({ projectId: project.id, projectRoot: project.rootPath, ...body }, emit),
    );
    return c.json({ deployment }, 201);
  });

  app.get("/api/deployments", async (c) => {
    const queryProjectId = c.req.query("projectId");
    const project =
      queryProjectId !== undefined
        ? await requireProjectById(ctx, queryProjectId)
        : await requireProject(ctx);
    const deployments = await runDeployOperation(() =>
      engine.listDeployments({ projectId: project.id }),
    );
    return c.json({ deployments });
  });

  app.get("/api/deployments/:id", async (c) => {
    const deployment = await requireDeployment(ctx, engine, c.req.param("id"));
    return c.json({ deployment });
  });

  app.get("/api/deployments/:id/log", async (c) => {
    const deployment = await requireDeployment(ctx, engine, c.req.param("id"));
    const lines = parseLinesParam(c.req.query("lines"));
    const text = readLogText(engine, deployment, lines);
    return new Response(text, {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": `attachment; filename="${deployment.id}.log"`,
      },
    });
  });

  app.get("/api/deployments/:id/events", async (c) => {
    const deployment = await requireDeployment(ctx, engine, c.req.param("id"));
    const deploymentId = deployment.id;
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false;
        let heartbeat: ReturnType<typeof setInterval> | undefined;
        let unsubscribe: (() => void) | undefined;

        const write = (frame: string): void => {
          if (closed) return;
          controller.enqueue(encoder.encode(frame));
        };
        const sendStatus = (status: DeploymentStatus, at: string): void => {
          write(
            `event: deploy.status\nid: ${deploymentId}:${at}\ndata: ${JSON.stringify({
              deploymentId,
              status,
              at,
            })}\n\n`,
          );
        };
        const sendLog = (line: string, at: string): void => {
          write(`event: deploy.log\ndata: ${JSON.stringify({ deploymentId, line, at })}\n\n`);
        };
        const finish = (): void => {
          if (closed) return;
          closed = true;
          if (heartbeat !== undefined) clearInterval(heartbeat);
          unsubscribe?.();
          try {
            controller.close();
          } catch {
            // The client may have disconnected first.
          }
        };

        const at = nowIso();
        sendStatus(deployment.status, at);
        for (const line of logLines(engine, deployment)) sendLog(line, at);

        if (isTerminal(deployment.status)) {
          finish();
          return;
        }

        unsubscribe = subscribe(deploymentId, (event) => {
          if (event.type === "deploy.log") {
            sendLog(event.line, event.at);
            return;
          }
          sendStatus(event.status, event.at);
          if (isTerminal(event.status)) finish();
        });
        const timer = setInterval(() => write(": heartbeat\n\n"), HEARTBEAT_MS);
        timer.unref?.();
        heartbeat = timer;
        c.req.raw.signal?.addEventListener("abort", finish);
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      },
    });
  });

  app.post("/api/deployments/:id/cancel", async (c) => {
    const deployment = await requireDeployment(ctx, engine, c.req.param("id"));
    const cancelled = await runDeployOperation(() => engine.cancelDeployment(deployment.id));
    return c.json({ deployment: cancelled });
  });

  app.post("/api/deployments/:id/rollback", async (c) => {
    const deployment = await requireDeployment(ctx, engine, c.req.param("id"));
    const body = await parseJsonBody(c, rollbackDeploymentRequestSchema);
    if (body.confirm !== true) {
      throw new EkaError("CONFIRMATION_REQUIRED", "Rollback requires explicit confirmation", {
        details: { deploymentId: deployment.id },
        remediation: "Show the deployment to roll back to the user and resend with confirm: true.",
        httpStatus: 409,
      });
    }
    const rolledBack = await runDeployOperation(() => engine.rollbackDeployment(deployment.id));
    return c.json({ deployment: rolledBack });
  });

  app.get("/api/projects/:id/env-vars", async (c) => {
    const project = await requireProjectById(ctx, c.req.param("id"));
    const envVars = await runDeployOperation(() => engine.listEnvVars(project.id));
    return c.json({ envVars });
  });

  app.put("/api/projects/:id/env-vars", async (c) => {
    const project = await requireProjectById(ctx, c.req.param("id"));
    const body = await parseJsonBody(c, setEnvVarRequestSchema);
    const envVar = await runDeployOperation(() =>
      engine.setEnvVar({ projectId: project.id, ...body }),
    );
    return c.json({ envVar });
  });

  app.delete("/api/env-vars/:id", async (c) => {
    const envVarId = c.req.param("id");
    const projectIdQuery = c.req.query("projectId");
    const projects =
      projectIdQuery !== undefined
        ? [await requireProjectById(ctx, projectIdQuery)]
        : await listProjects(ctx.db);
    let found = false;
    for (const project of projects) {
      const envVars = await runDeployOperation(() => engine.listEnvVars(project.id));
      if (envVars.some((envVar) => envVar.id === envVarId)) {
        found = true;
        break;
      }
    }
    if (!found) {
      throw new EkaError("NOT_FOUND", `Env var ${envVarId} not found`);
    }
    const deleted = await runDeployOperation(() => engine.deleteEnvVar(envVarId));
    if (!deleted) {
      throw new EkaError("NOT_FOUND", `Env var ${envVarId} not found`);
    }
    return c.body(null, 204);
  });
}
