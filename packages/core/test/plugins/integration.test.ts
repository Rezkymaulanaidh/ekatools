import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultProjectConfig, projectConfigSchema, type RunEvent } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { runAdapter } from "../../src/adapters/runner";
import type { AgentAdapter } from "../../src/adapters/types";
import { createDb, type DbHandle } from "../../src/db/client";
import { runMigrations } from "../../src/db/migrations";
import { insertProject } from "../../src/db/repositories/projects";
import { createTask } from "../../src/db/repositories/tasks";
import { DeployEngine } from "../../src/deploy/engine";
import type { DeployProviderSpec } from "../../src/deploy/providers";
import type { LoadedPlugin } from "../../src/plugins/loader";
import { PluginRegistry } from "../../src/plugins/registry";
import type { EkatoolsPlugin } from "../../src/plugins/types";
import { makeGitRepo, makeTempDir, removeDir, runGit } from "../helpers";

const tempDirs: string[] = [];
const handles: DbHandle[] = [];

function tempDir(prefix = "eka-plugin-integration-"): string {
  const dir = makeTempDir(prefix);
  tempDirs.push(dir);
  return dir;
}

function loadedPlugin(plugin: EkatoolsPlugin, path = "/plugins/integration.mjs"): LoadedPlugin {
  return { plugin, path, specName: plugin.name, source: "config" };
}

function customAdapter(
  onRun?: (input: { worktree: string; onEvent: (event: RunEvent) => void }) => void,
): AgentAdapter {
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
      onRun?.({ worktree: input.worktree, onEvent: input.onEvent });
      return { status: "succeeded", exitCode: 0, durationMs: 1 };
    },
  };
}

function customProvider(overrides: Partial<DeployProviderSpec> = {}): DeployProviderSpec {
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
    deployIdPattern: /Custom ID:\s*(\S+)/,
    ...overrides,
  };
}

function makePlugin(overrides: Partial<EkatoolsPlugin> = {}): EkatoolsPlugin {
  return {
    apiVersion: 1,
    name: "integration-plugin",
    version: "1.0.0",
    adapters: [customAdapter()],
    deployProviders: [customProvider()],
    ...overrides,
  };
}

function freshDb(): DbHandle {
  const dir = tempDir();
  const handle = createDb(join(dir, "state.db"));
  runMigrations(handle.raw);
  const now = new Date().toISOString();
  handle.raw
    .query(
      "INSERT INTO projects (id, name, root_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    )
    .run("proj_test", "Test", dir, now, now);
  handles.push(handle);
  return handle;
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of tempDirs.splice(0)) removeDir(dir);
});

describe("plugin integration", () => {
  it("resolves and runs plugin adapters through the registry and runner", async () => {
    const repo = tempDir();
    makeGitRepo(repo);
    writeFileSync(join(repo, ".gitignore"), ".ekatools/\n");
    runGit(repo, ["add", ".gitignore"]);
    runGit(repo, ["-c", "commit.gpgsign=false", "commit", "-m", "chore: ignore"]);
    const handle = freshDb();
    const project = await insertProject(handle.db, {
      id: "prj_1",
      name: "Demo",
      rootPath: repo,
      baseBranch: "main",
      outputLanguage: "en",
      agentDefault: "builtin",
      modelDefault: null,
      budgetTokens: 200000,
      autoApprove: false,
    });
    const task = await createTask(handle.db, "prj_1", {
      id: "T-01",
      title: "Use plugin adapter",
      description: "Run through a plugin adapter.",
      acceptance: ["plugin output exists"],
      priority: 2,
      estimateRuns: 1,
      requirementIds: [],
      filesHint: [],
      dependsOn: [],
    });
    const worktree = tempDir("eka-plugin-wt-");
    runGit(repo, ["worktree", "add", worktree, "-b", "eka/T-01-plugin", "main"]);
    const seen: string[] = [];
    const registry = new PluginRegistry({
      plugins: [
        loadedPlugin(
          makePlugin({
            adapters: [
              customAdapter(({ worktree: cwd }) => {
                seen.push(cwd);
                writeFileSync(join(cwd, "plugin-output.txt"), "written by plugin\n");
              }),
            ],
          }),
        ),
      ],
    });
    expect(await registry.detectAdapter("custom-agent")).toMatchObject({
      id: "custom-agent",
      available: true,
      version: "9.9.9",
    });
    expect(await registry.requireAdapter("custom-agent")).toMatchObject({ available: true });
    const adapter = registry.getAdapter("custom-agent");
    expect(adapter).toBeDefined();
    const result = await runAdapter({
      db: handle.db,
      project,
      task,
      runId: "run_plugin_1",
      adapter: adapter as AgentAdapter,
      worktree,
    });
    expect(result.status).toBe("succeeded");
    expect(seen).toEqual([worktree]);
    expect(result.diffStat.files).toBeGreaterThanOrEqual(1);
  });

  it("runs preflight and deploy for a plugin deploy provider", async () => {
    const handle = freshDb();
    const root = tempDir();
    makeGitRepo(root);
    mkdirSync(join(root, ".ekatools"), { recursive: true });
    writeFileSync(
      join(root, ".ekatools", ".env.local"),
      "CUSTOM_DEPLOY_TOKEN=fixture-token-custom\n",
    );
    const binDir = join(root, "bin");
    mkdirSync(binDir, { recursive: true });
    writeFileSync(
      join(binDir, "custom-deploy"),
      `#!/bin/sh
if [ "$1" = "--version" ]; then echo "custom-deploy 1.0.0"; exit 0; fi
echo "Uploading..."
echo "Custom ID: dep_42"
echo "Live: https://demo.example.app"
`,
      { mode: 0o755 },
    );
    const registry = new PluginRegistry({ plugins: [loadedPlugin(makePlugin())] });
    const engine = new DeployEngine({
      db: handle,
      projectRoot: root,
      homeDir: join(root, "home"),
      pathEnv: `${binDir}:${process.env.PATH ?? ""}`,
      pluginRegistry: registry,
    });
    const preflight = await engine.preflight({
      projectId: "proj_test",
      provider: "custom-deploy",
      environment: "production",
    });
    expect(preflight).toMatchObject({
      provider: "custom-deploy",
      tokenPresent: true,
      cliAvailable: true,
      buildCommand: ["bun", "run", "build"],
      outputDir: "dist",
    });
    const record = await engine.deploy({
      projectId: "proj_test",
      provider: "custom-deploy",
      environment: "production",
      confirm: true,
      buildCommand: ["sh", "-c", "echo built > dist.txt"],
    });
    expect(record.status).toBe("ready");
    expect(record.provider).toBe("custom-deploy");
    expect(record.url).toBe("https://demo.example.app");
    expect(record.providerId).toBe("dep_42");
    const deployed = await engine.getDeployment(record.id);
    expect(deployed?.providerId).toBe("dep_42");
  });

  it("supports plugin providers without deployIdPattern and rejects unknown providers", async () => {
    const registry = new PluginRegistry({
      plugins: [
        loadedPlugin(
          makePlugin({
            deployProviders: [customProvider({ id: "plain-deploy", deployIdPattern: undefined })],
          }),
        ),
      ],
    });
    expect(registry.parseDeployProviderId("deployment whatever", "plain-deploy")).toBeNull();
    expect(() => registry.parseDeployUrl("https://demo.example.app", "missing")).toThrow(
      /Unknown deploy provider/,
    );
    const handle = freshDb();
    const root = tempDir();
    makeGitRepo(root);
    const engine = new DeployEngine({
      db: handle,
      projectRoot: root,
      homeDir: join(root, "home"),
      pluginRegistry: registry,
    });
    await expect(
      engine.preflight({
        projectId: "proj_test",
        provider: "missing",
        environment: "production",
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(
      engine.deploy({
        projectId: "proj_test",
        provider: "missing",
        environment: "production",
        confirm: true,
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("keeps built-in project configs valid while accepting plugin provider slugs", () => {
    const base = defaultProjectConfig({ id: "prj_1", name: "Demo" });
    expect(projectConfigSchema.parse(base).deploy.provider).toBe("vercel");
    const pluginConfig = {
      ...base,
      deploy: { ...base.deploy, provider: "custom-deploy" },
    };
    expect(projectConfigSchema.parse(pluginConfig).deploy.provider).toBe("custom-deploy");
    expect(() =>
      projectConfigSchema.parse({
        ...base,
        deploy: { ...base.deploy, provider: "Not Valid" },
      }),
    ).toThrow();
  });
});
