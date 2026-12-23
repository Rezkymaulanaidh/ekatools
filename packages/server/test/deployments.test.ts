import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type DeploymentDto,
  type DeployPreflightDto,
  EkaError,
  type EnvVarDto,
} from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import type { AppHandle } from "../src/app";
import type { DeployEmit, DeployEngineLike, DeployInput } from "../src/routes/context";
import {
  authHeaders,
  cleanupDirs,
  createTestApp,
  jsonRequest,
  readError,
  TEST_TOKEN,
  tempDir,
} from "./helpers";

afterEach(() => {
  cleanupDirs();
});

const AT = "2026-12-22T10:00:00Z";
const EXISTING_ID = "dpl_existing";
const NEW_ID = "dpl_test_1";

function makeDeployment(overrides: Partial<DeploymentDto> = {}): DeploymentDto {
  return {
    id: NEW_ID,
    projectId: "prj_test",
    provider: "vercel",
    environment: "production",
    branch: "main",
    commitSha: "7c1d9aa",
    url: null,
    providerId: null,
    status: "ready",
    logPath: null,
    rollbackOf: null,
    createdAt: AT,
    finishedAt: AT,
    ...overrides,
  };
}

function makePreflight(overrides: Partial<DeployPreflightDto> = {}): DeployPreflightDto {
  return {
    provider: "vercel",
    tokenPresent: true,
    tokenMasked: "\u2022\u2022\u2022\u2022abcd",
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

function makeEnvVar(overrides: Partial<EnvVarDto> = {}): EnvVarDto {
  return {
    id: "env_1",
    key: "DATABASE_URL",
    provider: "vercel",
    environment: "production",
    maskedValue: "\u2022\u2022\u2022\u2022cret",
    updatedAt: AT,
    ...overrides,
  };
}

function maskValue(value: string): string {
  if (value.length <= 4) return "\u2022\u2022\u2022\u2022";
  return `\u2022\u2022\u2022\u2022${value.slice(-4)}`;
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

interface StubState {
  deployments: DeploymentDto[];
  envVars: EnvVarDto[];
  preflight: DeployPreflightDto;
  deployCalls: DeployInput[];
  cancelCalls: string[];
  rollbackCalls: string[];
  liveLines: string[];
  gate: Promise<void>;
  release: () => void;
  deployError?: Error;
}

function stubEngine(state: StubState): DeployEngineLike {
  return {
    async preflight(input) {
      state.preflight = { ...state.preflight, provider: input.provider };
      return state.preflight;
    },
    async deploy(input, emit: DeployEmit) {
      state.deployCalls.push(input);
      if (state.deployError !== undefined) throw state.deployError;
      const deployment: DeploymentDto = makeDeployment({
        projectId: input.projectId,
        status: "building",
        url: null,
        finishedAt: null,
      });
      state.deployments.push(deployment);
      void (async () => {
        await state.gate;
        for (const line of state.liveLines) {
          emit({ type: "deploy.log", deploymentId: deployment.id, line, at: AT });
        }
        deployment.status = "ready";
        deployment.url = "https://invoice-app.vercel.app";
        deployment.finishedAt = AT;
        emit({ type: "deploy.status", deploymentId: deployment.id, status: "ready", at: AT });
      })();
      return deployment;
    },
    async getDeployment(id) {
      return state.deployments.find((deployment) => deployment.id === id);
    },
    async listDeployments(query) {
      if (query?.projectId === undefined) return state.deployments;
      return state.deployments.filter((deployment) => deployment.projectId === query.projectId);
    },
    async cancelDeployment(id) {
      state.cancelCalls.push(id);
      const deployment = state.deployments.find((entry) => entry.id === id);
      if (deployment === undefined) {
        throw new EkaError("DEPLOY_NOT_FOUND", `Deployment ${id} not found`);
      }
      deployment.status = "cancelled";
      deployment.finishedAt = AT;
      return deployment;
    },
    async rollbackDeployment(id) {
      state.rollbackCalls.push(id);
      const deployment = state.deployments.find((entry) => entry.id === id);
      if (deployment === undefined) {
        throw new EkaError("DEPLOY_NOT_FOUND", `Deployment ${id} not found`);
      }
      const rolledBack: DeploymentDto = { ...deployment, id: `${id}_rb`, status: "ready" };
      state.deployments.push(rolledBack);
      return rolledBack;
    },
    async setEnvVar(input) {
      const envVar = makeEnvVar({
        id: `env_${state.envVars.length + 1}`,
        key: input.key,
        provider: input.provider ?? null,
        environment: input.environment ?? null,
        maskedValue: maskValue(input.value),
      });
      state.envVars.push(envVar);
      return envVar;
    },
    async listEnvVars() {
      return state.envVars;
    },
    async deleteEnvVar(id) {
      const index = state.envVars.findIndex((envVar) => envVar.id === id);
      if (index === -1) return false;
      state.envVars.splice(index, 1);
      return true;
    },
  };
}

interface Planned {
  app: AppHandle["app"];
  close: () => void;
  dir: string;
  projectId: string;
  state: StubState;
}

async function planned(opts: { deployError?: Error } = {}): Promise<Planned> {
  const dir = tempDir("eka-deploy-");
  const gate = deferred();
  const state: StubState = {
    deployments: [],
    envVars: [],
    preflight: makePreflight(),
    deployCalls: [],
    cancelCalls: [],
    rollbackCalls: [],
    liveLines: ["build: bun run build", "upload: 3 files"],
    gate: gate.promise,
    release: gate.resolve,
    ...(opts.deployError !== undefined ? { deployError: opts.deployError } : {}),
  };
  const testApp = await createTestApp({ projectRoot: dir, deployEngine: stubEngine(state) });
  const projectId = testApp.init?.project.id;
  if (projectId === undefined) throw new Error("project was not initialized");
  state.deployments.push(makeDeployment({ id: EXISTING_ID, projectId }));
  return { app: testApp.app, close: testApp.close, dir, projectId, state };
}

function writeLog(dir: string, id: string, text: string): string {
  const logDir = join(dir, ".ekatools", "deployments");
  mkdirSync(logDir, { recursive: true });
  const path = join(logDir, `${id}.log`);
  writeFileSync(path, text);
  return path;
}

async function readSseAll(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const chunk = await reader?.read();
    if (chunk === undefined) break;
    if (chunk.done) break;
    text += decoder.decode(chunk.value, { stream: true });
  }
  return text;
}

async function readSseUntil(
  response: Response,
  predicate: (text: string) => boolean,
  timeoutMs = 3000,
): Promise<string> {
  const reader = response.body?.getReader();
  const decoder = new TextDecoder();
  let text = "";
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const chunk = await reader?.read();
    if (chunk === undefined) break;
    const { value, done } = chunk;
    if (done) break;
    text += decoder.decode(value, { stream: true });
    if (predicate(text)) break;
  }
  await reader?.cancel().catch(() => {});
  return text;
}

describe("deploy routes", () => {
  it("returns preflight for a provider", async () => {
    const { app, close, projectId, state } = await planned();
    try {
      const response = await jsonRequest(
        app,
        `/api/projects/${projectId}/deploy/preflight?provider=netlify`,
      );
      expect(response.status).toBe(200);
      const body = (await response.json()) as DeployPreflightDto;
      expect(body.provider).toBe("netlify");
      expect(body.buildCommand).toEqual(["bun", "run", "build"]);
      expect(body.outputDir).toBe("dist");
      expect(state.preflight.provider).toBe("netlify");
    } finally {
      close();
    }
  });

  it("404s preflight for an unknown project", async () => {
    const { app, close } = await planned();
    try {
      const response = await jsonRequest(
        app,
        "/api/projects/prj_missing/deploy/preflight?provider=vercel",
      );
      expect(response.status).toBe(404);
      const error = await readError(response);
      expect(error.error.code).toBe("NOT_FOUND");
    } finally {
      close();
    }
  });

  it("400s preflight without a valid provider", async () => {
    const { app, close, projectId } = await planned();
    try {
      const response = await jsonRequest(app, `/api/projects/${projectId}/deploy/preflight`);
      expect(response.status).toBe(400);
      const error = await readError(response);
      expect(error.error.code).toBe("VALIDATION_ERROR");
    } finally {
      close();
    }
  });

  it("requires confirmation to start a deployment (409)", async () => {
    const { app, close, projectId, state } = await planned();
    try {
      const response = await jsonRequest(app, `/api/projects/${projectId}/deployments`, {
        method: "POST",
        body: { provider: "vercel", confirm: false },
      });
      expect(response.status).toBe(409);
      const error = await readError(response);
      expect(error.error.code).toBe("CONFIRMATION_REQUIRED");
      expect(state.deployCalls).toHaveLength(0);
    } finally {
      close();
    }
  });

  it("400s when confirm is missing from the start body", async () => {
    const { app, close, projectId, state } = await planned();
    try {
      const response = await jsonRequest(app, `/api/projects/${projectId}/deployments`, {
        method: "POST",
        body: { provider: "vercel" },
      });
      expect(response.status).toBe(400);
      const error = await readError(response);
      expect(error.error.code).toBe("VALIDATION_ERROR");
      expect(state.deployCalls).toHaveLength(0);
    } finally {
      close();
    }
  });

  it("starts a deployment (201), lists it, gets it, and 404s unknown ids", async () => {
    const { app, close, projectId, state } = await planned();
    try {
      const response = await jsonRequest(app, `/api/projects/${projectId}/deployments`, {
        method: "POST",
        body: { provider: "vercel", environment: "production", confirm: true },
      });
      expect(response.status).toBe(201);
      const body = (await response.json()) as { deployment: DeploymentDto };
      expect(body.deployment.id).toBe(NEW_ID);
      expect(body.deployment.status).toBe("building");
      expect(body.deployment.projectId).toBe(projectId);
      expect(state.deployCalls[0]?.projectId).toBe(projectId);
      expect(state.deployCalls[0]?.confirm).toBe(true);

      const list = await jsonRequest(app, `/api/deployments?projectId=${projectId}`);
      expect(list.status).toBe(200);
      const listBody = (await list.json()) as { deployments: DeploymentDto[] };
      expect(listBody.deployments.map((deployment) => deployment.id)).toContain(NEW_ID);

      const get = await jsonRequest(app, `/api/deployments/${NEW_ID}`);
      expect(get.status).toBe(200);
      const getBody = (await get.json()) as { deployment: DeploymentDto };
      expect(getBody.deployment.id).toBe(NEW_ID);

      const missing = await jsonRequest(app, "/api/deployments/dpl_missing");
      expect(missing.status).toBe(404);
      const error = await readError(missing);
      expect(error.error.code).toBe("NOT_FOUND");
    } finally {
      close();
    }
  });

  it("maps deploy error codes to statuses", async () => {
    const { app, close, projectId } = await planned({
      deployError: new EkaError("DEPLOY_ALREADY_RUNNING", "A deploy is already running"),
    });
    try {
      const response = await jsonRequest(app, `/api/projects/${projectId}/deployments`, {
        method: "POST",
        body: { provider: "vercel", confirm: true },
      });
      expect(response.status).toBe(409);
      const error = await readError(response);
      expect(error.error.code).toBe("DEPLOY_ALREADY_RUNNING");
    } finally {
      close();
    }
  });

  it("serves the deployment log as plain text with a tail", async () => {
    const { app, close, dir, state } = await planned();
    try {
      const existing = state.deployments[0];
      if (existing === undefined) throw new Error("missing fixture deployment");
      const logPath = writeLog(dir, EXISTING_ID, "line 1\nline 2\nline 3\nline 4\n");
      state.deployments[0] = { ...existing, logPath };

      const full = await jsonRequest(app, `/api/deployments/${EXISTING_ID}/log`);
      expect(full.status).toBe(200);
      expect(full.headers.get("content-type")).toContain("text/plain");
      expect(await full.text()).toBe("line 1\nline 2\nline 3\nline 4\n");

      const tail = await jsonRequest(app, `/api/deployments/${EXISTING_ID}/log?lines=2`);
      expect(tail.status).toBe(200);
      expect(await tail.text()).toBe("line 3\nline 4");

      const invalid = await jsonRequest(app, `/api/deployments/${EXISTING_ID}/log?lines=abc`);
      expect(invalid.status).toBe(400);
    } finally {
      close();
    }
  });

  it("streams replayed log lines and the terminal status over SSE", async () => {
    const { app, close, dir, state } = await planned();
    try {
      const existing = state.deployments[0];
      if (existing === undefined) throw new Error("missing fixture deployment");
      const logPath = writeLog(dir, EXISTING_ID, "line one\nline two\n");
      state.deployments[0] = { ...existing, logPath, status: "ready" };

      const response = await app.request(`/api/deployments/${EXISTING_ID}/events`, {
        headers: authHeaders(),
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/event-stream");

      const text = await readSseAll(response);
      expect(text).toContain("event: deploy.status");
      expect(text).toContain('"status":"ready"');
      expect(text).toContain("event: deploy.log");
      expect(text).toContain("line one");
      expect(text).toContain("line two");
    } finally {
      close();
    }
  });

  it("streams live log and status events over SSE", async () => {
    const { app, close, projectId, state } = await planned();
    try {
      const started = await jsonRequest(app, `/api/projects/${projectId}/deployments`, {
        method: "POST",
        body: { provider: "vercel", confirm: true },
      });
      expect(started.status).toBe(201);

      const response = await app.request(`/api/deployments/${NEW_ID}/events`, {
        headers: authHeaders(),
      });
      expect(response.status).toBe(200);

      state.release();
      const text = await readSseUntil(response, (current) => current.includes('"status":"ready"'));
      expect(text).toContain('"status":"building"');
      expect(text).toContain("event: deploy.log");
      expect(text).toContain("build: bun run build");
      expect(text).toContain("upload: 3 files");
      expect(text).toContain('"status":"ready"');
    } finally {
      close();
    }
  });

  it("404s the events stream of an unknown deployment", async () => {
    const { app, close } = await planned();
    try {
      const response = await app.request("/api/deployments/dpl_missing/events", {
        headers: authHeaders(),
      });
      expect(response.status).toBe(404);
    } finally {
      close();
    }
  });

  it("cancels a deployment", async () => {
    const { app, close, state } = await planned();
    try {
      const response = await jsonRequest(app, `/api/deployments/${EXISTING_ID}/cancel`, {
        method: "POST",
        body: {},
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as { deployment: DeploymentDto };
      expect(body.deployment.status).toBe("cancelled");
      expect(state.cancelCalls).toEqual([EXISTING_ID]);
    } finally {
      close();
    }
  });

  it("requires confirmation to roll back (409)", async () => {
    const { app, close, state } = await planned();
    try {
      const response = await jsonRequest(app, `/api/deployments/${EXISTING_ID}/rollback`, {
        method: "POST",
        body: { confirm: false },
      });
      expect(response.status).toBe(409);
      const error = await readError(response);
      expect(error.error.code).toBe("CONFIRMATION_REQUIRED");
      expect(state.rollbackCalls).toHaveLength(0);
    } finally {
      close();
    }
  });

  it("rolls back a deployment", async () => {
    const { app, close, state } = await planned();
    try {
      const response = await jsonRequest(app, `/api/deployments/${EXISTING_ID}/rollback`, {
        method: "POST",
        body: { confirm: true },
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as { deployment: DeploymentDto };
      expect(body.deployment.id).toBe(`${EXISTING_ID}_rb`);
      expect(state.rollbackCalls).toEqual([EXISTING_ID]);
    } finally {
      close();
    }
  });

  it("sets, lists and deletes env vars without leaking values", async () => {
    const { app, close, projectId } = await planned();
    try {
      const secret = "super-secret-database-password";
      const put = await jsonRequest(app, `/api/projects/${projectId}/env-vars`, {
        method: "PUT",
        body: {
          key: "DATABASE_URL",
          value: secret,
          provider: "vercel",
          environment: "production",
        },
      });
      expect(put.status).toBe(200);
      const putText = await put.text();
      expect(putText).not.toContain(secret);
      const putBody = JSON.parse(putText) as { envVar: EnvVarDto };
      expect(putBody.envVar.key).toBe("DATABASE_URL");
      expect(putBody.envVar.maskedValue).not.toBe(secret);
      expect(putBody.envVar.maskedValue).toContain("\u2022\u2022\u2022\u2022");

      const list = await jsonRequest(app, `/api/projects/${projectId}/env-vars`);
      expect(list.status).toBe(200);
      const listText = await list.text();
      expect(listText).not.toContain(secret);
      const listBody = JSON.parse(listText) as { envVars: EnvVarDto[] };
      expect(listBody.envVars).toHaveLength(1);
      expect(listBody.envVars[0]?.maskedValue).toBe(putBody.envVar.maskedValue);

      const removed = await jsonRequest(app, `/api/env-vars/${putBody.envVar.id}`, {
        method: "DELETE",
      });
      expect(removed.status).toBe(204);

      const after = await jsonRequest(app, `/api/projects/${projectId}/env-vars`);
      const afterBody = (await after.json()) as { envVars: EnvVarDto[] };
      expect(afterBody.envVars).toHaveLength(0);
    } finally {
      close();
    }
  });

  it("only deletes env vars that belong to the active project", async () => {
    const { app, close, state } = await planned();
    try {
      const foreign = makeEnvVar({ id: "env_foreign", key: "FOREIGN_SECRET" });
      state.envVars.push(foreign);
      // Simulate the engine listing env vars for another project: the route
      // must verify ownership via the project-scoped list first.
      const originalList = state.envVars;
      const deleteCalls: string[] = [];
      const engine = stubEngine(state);
      const wrapped = {
        ...engine,
        async listEnvVars(projectId?: string) {
          if (projectId === "prj_other") return originalList;
          return originalList.filter((envVar) => envVar.id !== "env_foreign");
        },
        async deleteEnvVar(id: string) {
          deleteCalls.push(id);
          return engine.deleteEnvVar(id);
        },
      };
      const scoped = await createTestApp({ deployEngine: wrapped });
      try {
        const response = await jsonRequest(scoped.app, "/api/env-vars/env_foreign", {
          method: "DELETE",
        });
        expect(response.status).toBe(404);
        expect(deleteCalls).toEqual([]);
      } finally {
        scoped.close();
      }
    } finally {
      close();
    }
  });

  it("404s deleting an unknown env var", async () => {
    const { app, close } = await planned();
    try {
      const response = await jsonRequest(app, "/api/env-vars/env_missing", {
        method: "DELETE",
      });
      expect(response.status).toBe(404);
    } finally {
      close();
    }
  });

  it("requires auth on read routes", async () => {
    const { app, close, projectId } = await planned();
    try {
      const paths = [
        "/api/deployments",
        `/api/deployments/${EXISTING_ID}`,
        `/api/deployments/${EXISTING_ID}/log`,
        `/api/deployments/${EXISTING_ID}/events`,
        `/api/projects/${projectId}/env-vars`,
        `/api/projects/${projectId}/deploy/preflight?provider=vercel`,
      ];
      for (const path of paths) {
        const response = await app.request(path);
        expect(response.status).toBe(401);
      }
    } finally {
      close();
    }
  });

  it("requires CSRF on mutating routes", async () => {
    const { app, close, projectId } = await planned();
    try {
      const withoutCsrf = {
        Authorization: `Bearer ${TEST_TOKEN}`,
        "Content-Type": "application/json",
      };
      const start = await app.request(`/api/projects/${projectId}/deployments`, {
        method: "POST",
        headers: withoutCsrf,
        body: JSON.stringify({ provider: "vercel", confirm: true }),
      });
      expect(start.status).toBe(403);

      const put = await app.request(`/api/projects/${projectId}/env-vars`, {
        method: "PUT",
        headers: withoutCsrf,
        body: JSON.stringify({ key: "DATABASE_URL", value: "secret" }),
      });
      expect(put.status).toBe(403);

      const rollback = await app.request(`/api/deployments/${EXISTING_ID}/rollback`, {
        method: "POST",
        headers: withoutCsrf,
        body: JSON.stringify({ confirm: true }),
      });
      expect(rollback.status).toBe(403);
    } finally {
      close();
    }
  });

  it("does not register deploy routes without an engine", async () => {
    const testApp = await createTestApp();
    try {
      const response = await testApp.app.request("/api/deployments", {
        headers: authHeaders(),
      });
      expect(response.status).toBe(404);
      const error = await readError(response);
      expect(error.error.code).toBe("NOT_FOUND");
    } finally {
      testApp.close();
    }
  });
});
