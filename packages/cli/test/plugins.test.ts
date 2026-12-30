import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DoctorReport } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupDirs, parseErrorOutput, parseJsonOutput, runEka, tempDir } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

function pluginSource(name = "cli-plugin", deployId = "cli-deploy"): string {
  return `export default {
  apiVersion: 1,
  name: "${name}",
  version: "2.1.0",
  adapters: [{
    id: "cli-agent",
    binary: "cli-agent",
    detect: async () => ({ id: "cli-agent", binary: "cli-agent", available: true, version: "1.0.0", flags: [], installHint: "install cli-agent" }),
    run: async () => ({ status: "succeeded", exitCode: 0, durationMs: 1 }),
  }],
  deployProviders: [{
    id: "${deployId}",
    label: "CLI Deploy",
    cliBinary: "cli-deploy",
    tokenEnvKey: "CLI_DEPLOY_TOKEN",
    extraConfigKeys: [],
    defaultOutputDir: "dist",
    buildArgs: () => ["bun", "run", "build"],
    uploadArgs: () => ["deploy"],
    urlPattern: /https:\\/\\/[^\\s]+\\.example\\.app/,
    rollbackConfigKeys: [],
    rollbackApi: () => null,
  }],
};
`;
}

function writePluginConfig(
  homeDir: string,
  plugins: Array<{ name: string; path: string; enabled?: boolean }>,
): void {
  const dir = join(homeDir, ".config", "ekatools");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "plugins.json"), JSON.stringify({ plugins }));
}

function writePluginFile(dir: string, name = "plugin.mjs", source = pluginSource()): string {
  const path = join(dir, name);
  writeFileSync(path, source);
  return path;
}

function ollamaFetch(): typeof fetch {
  return (async () =>
    new Response(JSON.stringify({ models: [] }), { status: 200 })) as unknown as typeof fetch;
}

function writeProjectJson(dir: string): void {
  mkdirSync(join(dir, ".ekatools"), { recursive: true });
  writeFileSync(
    join(dir, ".ekatools", "project.json"),
    JSON.stringify({
      schemaVersion: 1,
      id: "prj_test",
      name: "invoice-app",
      baseBranch: "main",
      outputLanguage: "en",
      agent: { default: "builtin", fallback: [] },
      model: { planner: null, executor: null },
      budget: { tokensPerRun: 200000, usdPerDay: 10 },
      policy: { mode: "standard", allow: [], deny: [], requireConfirmation: [] },
      preview: { command: null, port: null, idleTimeoutMinutes: 60 },
      deploy: { provider: "vercel", buildCommand: null, outputDir: null },
      contextPolicy: "standard",
    }),
  );
}

describe("eka plugins", () => {
  it("lists loaded user plugins with contributions in JSON and human modes", async () => {
    const project = tempDir("eka-plugins-project-");
    const home = tempDir("eka-plugins-home-");
    const pluginPath = writePluginFile(tempDir("eka-plugins-files-"));
    writePluginConfig(home, [{ name: "cli-plugin", path: pluginPath }]);

    const jsonResult = await runEka(["plugins", "list", "--json"], {
      cwd: project,
      homeDir: home,
      env: {},
    });
    expect(jsonResult.code).toBe(0);
    const body = parseJsonOutput<{
      plugins: Array<{
        name: string;
        version: string;
        path: string;
        adapters: string[];
        deployProviders: string[];
      }>;
    }>(jsonResult.stdout);
    expect(body.plugins).toEqual([
      {
        name: "cli-plugin",
        version: "2.1.0",
        path: pluginPath,
        apiVersion: 1,
        adapters: ["cli-agent"],
        deployProviders: ["cli-deploy"],
      },
    ]);

    const human = await runEka(["plugins", "list"], {
      cwd: project,
      homeDir: home,
      env: {},
    });
    expect(human.code).toBe(0);
    expect(human.stdout).toContain("cli-plugin@2.1.0");
    expect(human.stdout).toContain(pluginPath);
    expect(human.stdout).toContain("cli-agent");
    expect(human.stdout).toContain("cli-deploy");
  });

  it("validates a single plugin module", async () => {
    const dir = tempDir("eka-plugins-validate-");
    const pluginPath = writePluginFile(dir);
    const valid = await runEka(["plugins", "validate", pluginPath, "--json"], {
      cwd: dir,
      homeDir: dir,
      env: {},
    });
    expect(valid.code).toBe(0);
    expect(parseJsonOutput<Record<string, unknown>>(valid.stdout)).toEqual({
      valid: true,
      path: pluginPath,
      name: "cli-plugin",
      version: "2.1.0",
      apiVersion: 1,
      adapters: ["cli-agent"],
      deployProviders: ["cli-deploy"],
    });

    const invalidPath = join(dir, "invalid.mjs");
    writeFileSync(invalidPath, "export default { apiVersion: 2, name: 'bad', version: '1' };\n");
    const invalid = await runEka(["plugins", "validate", invalidPath, "--json"], {
      cwd: dir,
      homeDir: dir,
      env: {},
    });
    expect(invalid.code).not.toBe(0);
    expect(parseErrorOutput(invalid.stderr).error.code).toBe("PLUGIN_LOAD_FAILED");

    const missing = await runEka(["plugins", "validate", join(dir, "missing.mjs"), "--json"], {
      cwd: dir,
      homeDir: dir,
      env: {},
    });
    expect(missing.code).not.toBe(0);
    expect(parseErrorOutput(missing.stderr).error.code).toBe("PLUGIN_LOAD_FAILED");
  });

  it("surfaces plugin config errors from plugins list", async () => {
    const dir = tempDir("eka-plugins-error-");
    const configDir = join(dir, ".config", "ekatools");
    mkdirSync(configDir, { recursive: true });
    writeFileSync(join(configDir, "plugins.json"), "{ not valid json");
    const result = await runEka(["plugins", "list", "--json"], {
      cwd: dir,
      homeDir: dir,
      env: {},
    });
    expect(result.code).not.toBe(0);
    const error = parseErrorOutput(result.stderr).error;
    expect(error.code).toBe("PLUGIN_CONFIG_INVALID");
    expect(error.message).toContain("plugins.json");
  });

  it("reports plugin load failures in doctor", async () => {
    const dir = tempDir("eka-plugins-doctor-");
    const home = tempDir("eka-plugins-doctor-home-");
    writePluginConfig(home, [{ name: "missing", path: join(home, "missing.mjs") }]);
    const result = await runEka(["doctor", "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
      fetchImpl: ollamaFetch(),
    });
    expect(result.code).toBe(1);
    const report = parseJsonOutput<DoctorReport>(result.stdout);
    expect(report.ok).toBe(false);
    const plugins = report.checks.find((check) => check.id === "plugins");
    expect(plugins?.status).toBe("fail");
    expect(plugins?.detail).toContain("missing.mjs");
    expect(plugins?.remediation).toBeTruthy();
  });

  it("never auto-loads plugins from the project checkout or cwd", async () => {
    const project = tempDir("eka-plugins-local-");
    const home = tempDir("eka-plugins-local-home-");
    const pluginPath = writePluginFile(tempDir("eka-plugins-local-files-"));
    mkdirSync(join(project, ".config", "ekatools"), { recursive: true });
    writeFileSync(
      join(project, ".config", "ekatools", "plugins.json"),
      JSON.stringify({ plugins: [{ name: "project-plugin", path: pluginPath }] }),
    );
    mkdirSync(join(project, ".ekatools"), { recursive: true });
    writeFileSync(
      join(project, ".ekatools", "plugins.json"),
      JSON.stringify({ plugins: [{ name: "project-plugin", path: pluginPath }] }),
    );
    const result = await runEka(["plugins", "list", "--json"], {
      cwd: project,
      homeDir: home,
      env: {},
    });
    expect(result.code).toBe(0);
    expect(parseJsonOutput<{ plugins: unknown[] }>(result.stdout).plugins).toEqual([]);
  });

  it("validates the plugin example from docs/plugins.md", async () => {
    const doc = readFileSync(join(process.cwd(), "docs", "plugins.md"), "utf8");
    const blocks = [...doc.matchAll(/```js\n([\s\S]*?)```/g)].map((match) => match[1] ?? "");
    const example = blocks.find((block) => block.includes("export default"));
    expect(example).toBeDefined();
    const dir = tempDir("eka-plugins-doc-");
    const path = join(dir, "doc-plugin.mjs");
    writeFileSync(path, example ?? "");
    const result = await runEka(["plugins", "validate", path, "--json"], {
      cwd: dir,
      homeDir: dir,
      env: {},
    });
    expect(result.code).toBe(0);
    const body = parseJsonOutput<{
      valid: boolean;
      name: string;
      adapters: string[];
      deployProviders: string[];
    }>(result.stdout);
    expect(body.valid).toBe(true);
    expect(body.name).toBe("my-plugin");
    expect(body.adapters).toEqual(["my-agent"]);
    expect(body.deployProviders).toEqual(["my-deploy"]);
  });

  it("lets deploy use a plugin deploy provider label and preflight", async () => {
    const dir = tempDir("eka-plugins-deploy-");
    const home = tempDir("eka-plugins-deploy-home-");
    writeProjectJson(dir);
    const pluginPath = writePluginFile(tempDir("eka-plugins-deploy-files-"));
    writePluginConfig(home, [{ name: "cli-plugin", path: pluginPath }]);
    const calls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("/deploy/preflight?provider=cli-deploy")) {
        return new Response(
          JSON.stringify({
            provider: "cli-deploy",
            tokenPresent: true,
            tokenMasked: "cli…1234",
            cliAvailable: true,
            branch: "main",
            commitSha: "abc123",
            buildCommand: ["bun", "run", "build"],
            outputDir: "dist",
            missingEnvKeys: [],
            dirtyTree: false,
            warnings: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ error: { code: "NOT_FOUND", message: url } }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const result = await runEka(["deploy", "--provider", "cli-deploy"], {
      cwd: dir,
      homeDir: home,
      env: {
        EKA_DAEMON_URL: "http://127.0.0.1:4321",
        EKA_SESSION_TOKEN: "tok-0123456789",
      },
      fetchImpl,
    });
    expect(result.code).not.toBe(0);
    expect(result.stdout).toContain("Deploy invoice-app to CLI Deploy?");
    expect(calls[0]).toContain("provider=cli-deploy");
  });
});
