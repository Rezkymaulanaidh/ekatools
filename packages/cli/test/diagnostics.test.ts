import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { initProject, migrations } from "@ekatools/core";
import { APP_VERSION } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupDirs, parseJsonOutput, runEka, tempDir } from "./helpers";

const LATEST_VERSION = migrations[migrations.length - 1]?.version ?? 0;

afterEach(() => {
  cleanupDirs();
});

function ollamaFetch(): typeof fetch {
  return (async () =>
    new Response(JSON.stringify({ models: [] }), { status: 200 })) as unknown as typeof fetch;
}

interface DiagnosticsSummary {
  path: string;
  bytes: number;
  generatedAt: string;
  toolVersion: string;
}

interface DiagnosticsBundle {
  generatedAt: string;
  toolVersion: string;
  platform: string;
  node: string;
  project?: {
    initialized: boolean;
    id?: string;
    name?: string;
    path?: string;
  };
  database?: {
    status: string;
    currentVersion?: number;
    targetVersion?: number;
  };
  doctor: {
    ok: boolean;
    version: string;
    checks: Array<{ id: string; status: string; detail: string }>;
  };
  logs?: Array<{ path: string; bytes: number; tail: string; truncated: boolean }>;
}

describe("diagnostics", () => {
  it("writes a redacted bundle with doctor, project, database, and log summaries", async () => {
    const dir = tempDir();
    const home = tempDir();
    await initProject({ rootPath: dir, name: "Diagnostics App", idea: "Inspect issues" });

    const envSecret = "sk-envsecret-1234567890";
    const customSecret = "custom-secret-value-999";
    const githubSecret = "ghp_123456789012345678901234";
    const envFileSecret = "env-file-secret-123456";
    writeFileSync(join(dir, ".ekatools", ".env.local"), `CUSTOM_TOKEN="${envFileSecret}"\n`, {
      mode: 0o600,
    });

    const logDir = join(dir, ".ekatools", "deployments");
    mkdirSync(logDir, { recursive: true });
    writeFileSync(
      join(logDir, "deploy.log"),
      [
        "starting deploy",
        `Authorization: Bearer ${"abcdefghijklmnop123456"}`,
        `OPENAI_API_KEY=${envSecret}`,
        `CUSTOM_TOKEN=${envFileSecret}`,
        `GITHUB_TOKEN=${githubSecret}`,
        `CUSTOM_API_KEY=${customSecret}`,
        `home ${home}/project`,
        "finished ok",
      ].join("\n"),
    );

    const result = await runEka(["diagnostics", "--include-logs", "--json"], {
      cwd: dir,
      homeDir: home,
      env: {
        OPENAI_API_KEY: envSecret,
        CUSTOM_API_KEY: customSecret,
        GITHUB_TOKEN: githubSecret,
      },
      fetchImpl: ollamaFetch(),
    });

    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    const summary = parseJsonOutput<DiagnosticsSummary>(result.stdout);
    expect(summary.toolVersion).toBe(APP_VERSION);
    expect(summary.path).toContain(join(dir, ".ekatools", "diagnostics-"));
    expect(summary.path.endsWith(".json")).toBe(true);
    expect(summary.bytes).toBeGreaterThan(0);
    expect(existsSync(summary.path)).toBe(true);
    expect(statSync(summary.path).mode & 0o777).toBe(0o600);

    const raw = readFileSync(summary.path, "utf8");
    const bundle = JSON.parse(raw) as DiagnosticsBundle;
    expect(bundle.generatedAt).toBe(summary.generatedAt);
    expect(bundle.toolVersion).toBe(APP_VERSION);
    expect(bundle.platform).toBe(process.platform);
    expect(bundle.node.length).toBeGreaterThan(0);
    expect(bundle.project?.initialized).toBe(true);
    expect(bundle.project?.name).toBe("Diagnostics App");
    expect(bundle.project?.id).toBeTruthy();
    expect(bundle.database?.status).toBe("ok");
    expect(bundle.database?.currentVersion).toBe(LATEST_VERSION);
    expect(bundle.database?.targetVersion).toBe(LATEST_VERSION);
    expect(bundle.doctor.ok).toBe(true);
    expect(bundle.doctor.version).toBe(APP_VERSION);
    expect(bundle.doctor.checks.some((check) => check.id === "database")).toBe(true);
    expect(bundle.logs).toHaveLength(1);
    expect(bundle.logs?.[0]?.path).toBe(".ekatools/deployments/deploy.log");
    expect(bundle.logs?.[0]?.tail).toContain("starting deploy");
    expect(bundle.logs?.[0]?.tail).toContain("finished ok");

    for (const secret of [
      envSecret,
      customSecret,
      githubSecret,
      envFileSecret,
      "abcdefghijklmnop123456",
    ]) {
      expect(raw).not.toContain(secret);
    }
    expect(raw).not.toContain(home);
    expect(raw).not.toContain("CUSTOM_TOKEN");
    expect(bundle.logs?.[0]?.tail).toContain("~/project");
    expect(bundle.logs?.[0]?.tail).toContain("[redacted]");
  });

  it("supports --out without logs and creates missing output directories", async () => {
    const dir = tempDir();
    const home = tempDir();
    await initProject({ rootPath: dir, name: "Diagnostics Out" });
    mkdirSync(join(dir, ".ekatools", "deployments"), { recursive: true });
    writeFileSync(join(dir, ".ekatools", "deployments", "deploy.log"), "log line\n");

    const result = await runEka(["diagnostics", "--out", "reports/diag.json", "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
      fetchImpl: ollamaFetch(),
    });

    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    const summary = parseJsonOutput<DiagnosticsSummary>(result.stdout);
    expect(summary.path).toBe(join(dir, "reports", "diag.json"));
    expect(existsSync(summary.path)).toBe(true);
    expect(statSync(summary.path).mode & 0o777).toBe(0o600);
    const bundle = JSON.parse(readFileSync(summary.path, "utf8")) as DiagnosticsBundle;
    expect(bundle.project?.initialized).toBe(true);
    expect(bundle.logs).toBeUndefined();
  });

  it("includes warnings in doctor results without failing the bundle", async () => {
    const dir = tempDir();
    const home = tempDir();
    const result = await runEka(["diagnostics", "--out", "diag.json", "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
      fetchImpl: ollamaFetch(),
    });

    expect(result.code).toBe(0);
    const summary = parseJsonOutput<DiagnosticsSummary>(result.stdout);
    const bundle = JSON.parse(readFileSync(summary.path, "utf8")) as DiagnosticsBundle;
    expect(bundle.project?.initialized).toBe(false);
    expect(bundle.database?.status).toBe("missing");
    expect(bundle.doctor.ok).toBe(true);
    expect(bundle.doctor.checks.some((check) => check.id === "project")).toBe(true);
  });
});
