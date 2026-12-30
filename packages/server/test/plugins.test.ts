import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type AgentAdapter,
  createBuiltinRegistry,
  type DeployProviderSpec,
  getTaskById,
  openProject,
  PluginRegistry,
} from "@ekatools/core";
import { afterEach, describe, expect, it } from "vitest";
import type { DeployEngineLike } from "../src/routes/context";
import { createProjectRunStarter } from "../src/runs/starter";
import {
  cleanupDirs,
  createTestApp,
  jsonRequest,
  readError,
  readHeaders,
  seedPlan,
  tempDir,
} from "./helpers";

afterEach(() => {
  cleanupDirs();
});

function customAdapter(onRun?: (worktree: string) => void): AgentAdapter {
  return {
    id: "custom-agent",
    binary: "custom-agent",
    detect: async () => ({
      id: "custom-agent",
      binary: "custom-agent",
      available: true,
      version: "9.9.9",
      flags: [],
      installHint: "install custom-agent",
    }),
    run: async (input) => {
      onRun?.(input.worktree);
      return { status: "succeeded", exitCode: 0, durationMs: 1 };
    },
  };
}

function customProvider(): DeployProviderSpec {
  return {
    id: "custom-deploy",
    label: "Custom Deploy",
    cliBinary: "custom-deploy",
    tokenEnvKey: "CUSTOM_DEPLOY_TOKEN",
    extraConfigKeys: [],
    defaultOutputDir: "dist",
    buildArgs: () => ["bun", "run", "build"],
    uploadArgs: () => ["deploy"],
    urlPattern: /https:\/\/[^\s]+\.example\.app/,
    rollbackConfigKeys: [],
    rollbackApi: () => null,
  };
}

function registryWith(adapter?: AgentAdapter): PluginRegistry {
  return new PluginRegistry({
    plugins: [
      {
        plugin: {
          apiVersion: 1,
          name: "server-plugin",
          version: "1.0.0",
          adapters: [adapter ?? customAdapter()],
          deployProviders: [customProvider()],
        },
        path: "/plugins/server.mjs",
        specName: "server-plugin",
        source: "config",
      },
    ],
  });
}

function deployStub(onDeploy: (provider: string) => void): DeployEngineLike {
  const deployment = {
    id: "dpl_plugin",
    projectId: "prj_placeholder",
    provider: "custom-deploy",
    environment: "production",
    branch: "main",
    commitSha: "abc123",
    url: null,
    providerId: null,
    status: "building" as const,
    logPath: null,
    rollbackOf: null,
    createdAt: "2026-12-30T00:00:00Z",
    finishedAt: null,
  };
  return {
    preflight: async (input) => ({
      provider: input.provider,
      tokenPresent: true,
      tokenMasked: "toke…1234",
      cliAvailable: true,
      branch: "main",
      commitSha: "abc123",
      buildCommand: ["bun", "run", "build"],
      outputDir: "dist",
      missingEnvKeys: [],
      dirtyTree: false,
      warnings: [],
    }),
    deploy: async (input) => {
      onDeploy(input.provider);
      return { ...deployment, projectId: input.projectId };
    },
    getDeployment: async (id) => (id === deployment.id ? { ...deployment } : undefined),
    listDeployments: async () => [{ ...deployment }],
    cancelDeployment: async () => ({ ...deployment, status: "cancelled" }),
    rollbackDeployment: async () => ({ ...deployment, status: "ready" }),
    setEnvVar: async (input) => ({
      id: "env_1",
      key: input.key,
      provider: input.provider ?? null,
      environment: input.environment ?? null,
      maskedValue: "••••",
      updatedAt: "2026-12-30T00:00:00Z",
    }),
    listEnvVars: async () => [],
    deleteEnvVar: async () => true,
  };
}

describe("server plugin registry integration", () => {
  it("exposes plugin adapters from /api/adapters", async () => {
    const testApp = await createTestApp({ pluginRegistry: registryWith() });
    try {
      const response = await jsonRequest(testApp.app, "/api/adapters", {
        headers: readHeaders(),
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as { adapters: Array<{ id: string }> };
      expect(body.adapters.map((adapter) => adapter.id)).toContain("custom-agent");
      expect(body.adapters.map((adapter) => adapter.id)).toContain("opencode");
    } finally {
      testApp.close();
    }
  });

  it("validates custom and unknown deploy providers in routes and project config", async () => {
    const deployed: string[] = [];
    const testApp = await createTestApp({
      pluginRegistry: registryWith(),
      deployEngine: deployStub((provider) => deployed.push(provider)),
    });
    try {
      const projectId = testApp.init?.project.id ?? "";
      const okPreflight = await jsonRequest(
        testApp.app,
        `/api/projects/${projectId}/deploy/preflight?provider=custom-deploy`,
      );
      expect(okPreflight.status).toBe(200);
      expect(((await okPreflight.json()) as { provider: string }).provider).toBe("custom-deploy");

      const badPreflight = await jsonRequest(
        testApp.app,
        `/api/projects/${projectId}/deploy/preflight?provider=missing-provider`,
      );
      expect(badPreflight.status).toBe(400);
      const badPreflightError = await readError(badPreflight);
      expect(badPreflightError.error.code).toBe("VALIDATION_ERROR");
      expect(badPreflightError.error.details).toMatchObject({
        supported: expect.arrayContaining(["custom-deploy", "vercel"]),
      });

      const okDeploy = await jsonRequest(testApp.app, `/api/projects/${projectId}/deployments`, {
        method: "POST",
        body: { provider: "custom-deploy", confirm: true },
      });
      expect(okDeploy.status).toBe(201);
      expect(deployed).toEqual(["custom-deploy"]);

      const badDeploy = await jsonRequest(testApp.app, `/api/projects/${projectId}/deployments`, {
        method: "POST",
        body: { provider: "missing-provider", confirm: true },
      });
      expect(badDeploy.status).toBe(400);
      expect((await readError(badDeploy)).error.code).toBe("VALIDATION_ERROR");
      expect(deployed).toEqual(["custom-deploy"]);

      const okConfig = await jsonRequest(testApp.app, `/api/projects/${projectId}/config`, {
        method: "PUT",
        body: { deploy: { provider: "custom-deploy" } },
      });
      expect(okConfig.status).toBe(200);
      const badConfig = await jsonRequest(testApp.app, `/api/projects/${projectId}/config`, {
        method: "PUT",
        body: { deploy: { provider: "missing-provider" } },
      });
      expect(badConfig.status).toBe(400);
      const badConfigError = await readError(badConfig);
      expect(badConfigError.error.code).toBe("VALIDATION_ERROR");
      expect(badConfigError.error.details).toMatchObject({
        issues: expect.arrayContaining([expect.stringContaining("missing-provider")]),
      });
    } finally {
      testApp.close();
    }
  });

  it("runs a plugin adapter through createProjectRunStarter", async () => {
    const seeded = await seedPlan();
    const git = (args: string[]): void => {
      const result = Bun.spawnSync(["git", ...args], {
        cwd: seeded.dir,
        stdout: "pipe",
        stderr: "pipe",
      });
      if (result.exitCode !== 0) {
        throw new Error(`git ${args.join(" ")} failed: ${result.stderr.toString()}`);
      }
    };
    git(["init", "-b", "main"]);
    git(["config", "user.email", "test@example.com"]);
    git(["config", "user.name", "Test"]);
    git(["add", "-A"]);
    git(["-c", "commit.gpgsign=false", "commit", "-m", "chore: initial"]);
    const opened = openProject(seeded.dir);
    const runs: string[] = [];
    try {
      const registry = registryWith(
        customAdapter((worktree) => {
          runs.push(worktree);
          writeFileSync(join(worktree, "plugin-created.txt"), "hello from plugin\n");
        }),
      );
      const starter = createProjectRunStarter({
        db: opened.dbHandle.db,
        projectRoot: seeded.dir,
        env: {},
        homeDir: seeded.homeDir,
        pluginRegistry: registry,
      });
      const task = await getTaskById(opened.dbHandle.db, "T-01");
      expect(task).toBeDefined();
      const result = await starter({
        taskId: "T-01",
        runId: "run_plugin_starter",
        agent: "custom-agent",
        signal: AbortSignal.timeout(30_000),
        emit: () => undefined,
      });
      expect(result).toEqual({ status: "succeeded", exitCode: 0 });
      expect(runs).toHaveLength(1);
    } finally {
      opened.dbHandle.close();
    }
  });

  it("fails startServer clearly when configured plugins cannot load", async () => {
    const dir = tempDir("eka-plugin-start-");
    const home = tempDir("eka-plugin-home-");
    mkdirSync(join(home, ".config", "ekatools"), { recursive: true });
    writeFileSync(
      join(home, ".config", "ekatools", "plugins.json"),
      JSON.stringify({ plugins: [{ name: "missing", path: join(home, "missing.mjs") }] }),
    );
    const { startServer } = await import("../src/index");
    await expect(
      startServer({ projectRoot: dir, port: 0, env: {}, homeDir: home }),
    ).rejects.toMatchObject({
      code: "PLUGIN_LOAD_FAILED",
      message: expect.stringContaining("missing.mjs"),
      remediation: expect.stringContaining("plugin"),
    });
  });

  it("keeps built-in startup behavior when no plugins are configured", async () => {
    const dir = tempDir("eka-plugin-default-");
    const home = tempDir("eka-plugin-default-home-");
    expect(createBuiltinRegistry().listPlugins()).toEqual([]);
    const { startServer } = await import("../src/index");
    const handle = await startServer({ projectRoot: dir, port: 0, env: {}, homeDir: home });
    try {
      expect(handle.url).toMatch(/^http:\/\/127\.0\.0\.1:/);
    } finally {
      await handle.stop();
    }
  });
});
