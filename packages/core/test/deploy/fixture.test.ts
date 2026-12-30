import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../../src/db/client";
import { runMigrations } from "../../src/db/migrations";
import { insertProject } from "../../src/db/repositories/projects";
import { DeployEngine, type DeployRecord } from "../../src/deploy/engine";
import { DEPLOY_PROVIDER_SPECS, type DeployProviderId } from "../../src/deploy/providers";
import { makeGitRepo, makeTempDir, removeDir } from "../helpers";

const FIXTURE_DIR = join(process.cwd(), "test-fixtures", "deploy-app");

const tempDirs: string[] = [];
const handles: DbHandle[] = [];
const PROVIDERS: DeployProviderId[] = ["vercel", "netlify", "cloudflare"];

function tempDir(prefix: string): string {
  const dir = makeTempDir(prefix);
  tempDirs.push(dir);
  return dir;
}

function copyFixture(): string {
  const dir = tempDir("ekatools-deploy-app-");
  cpSync(FIXTURE_DIR, dir, {
    recursive: true,
    filter: (src) => !src.includes("dist") && !src.includes(".ekatools"),
  });
  makeGitRepo(dir);
  return dir;
}

async function freshDb(): Promise<DbHandle> {
  const handle = createDb(join(tempDir("ekatools-deploy-db-"), "state.db"));
  runMigrations(handle.raw);
  handles.push(handle);
  return handle;
}

async function seedProject(handle: DbHandle, dir: string): Promise<void> {
  await insertProject(handle.db, {
    id: "p-deploy",
    name: "Deploy fixture",
    rootPath: dir,
    baseBranch: "main",
    outputLanguage: "en",
    agentDefault: "builtin",
    modelDefault: null,
    budgetTokens: 200000,
    autoApprove: false,
  });
}

function binPath(appDir: string): string {
  return `${join(appDir, "bin")}:${process.env.PATH ?? ""}`;
}

function readLog(record: DeployRecord): string {
  return record.logPath !== null && existsSync(record.logPath)
    ? readFileSync(record.logPath, "utf8")
    : "";
}

afterAll(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of tempDirs.splice(0)) removeDir(dir);
});

describe("DeployEngine against the deploy-app fixture", () => {
  let appDir: string;
  let handle: DbHandle;
  let homeDir: string;

  function engine(): DeployEngine {
    return new DeployEngine({
      db: handle,
      projectRoot: appDir,
      homeDir,
      pathEnv: binPath(appDir),
      buildTimeoutMs: 20_000,
      timeoutMs: 20_000,
    });
  }

  beforeEach(async () => {
    appDir = copyFixture();
    handle = await freshDb();
    homeDir = tempDir("ekatools-deploy-home-");
    await seedProject(handle, appDir);
    mkdirSync(join(appDir, ".ekatools"), { recursive: true });
    writeFileSync(
      join(appDir, ".ekatools", ".env.local"),
      "VERCEL_TOKEN=fixture-token-vercel\nNETLIFY_AUTH_TOKEN=fixture-token-netlify\nNETLIFY_SITE_ID=site-123\nCLOUDFLARE_API_TOKEN=fixture-token-cf\nCLOUDFLARE_ACCOUNT_ID=acct-123\n",
    );
  });

  for (const provider of PROVIDERS) {
    it(`preflights ${provider} with the stub CLI on PATH`, async () => {
      const spec = DEPLOY_PROVIDER_SPECS[provider as keyof typeof DEPLOY_PROVIDER_SPECS];
      const envDir = join(appDir, ".ekatools");
      mkdirSync(envDir, { recursive: true });
      const extra = provider === "vercel" ? "" : `${spec.extraConfigKeys[0] ?? ""}=cfg\n`;
      writeFileSync(
        join(envDir, ".env.local"),
        `${spec.tokenEnvKey}=fixture-token-${provider}\n${extra}`,
      );

      const result = await engine().preflight({
        projectId: "p-deploy",
        provider,
        environment: "production",
      });
      expect(result.provider).toBe(provider);
      expect(result.tokenPresent).toBe(true);
      expect(result.cliAvailable).toBe(true);
      expect(result.branch).toBe("main");
      expect(result.commitSha).not.toBe("");
      expect(result.buildCommand).toEqual(["npm", "run", "build"]);
      expect(result.outputDir).toBe("dist");
    });
  }

  for (const provider of PROVIDERS) {
    it(`deploys ${provider} end-to-end and records the URL`, async () => {
      const record = await engine().deploy({
        projectId: "p-deploy",
        provider,
        environment: "production",
        confirm: true,
      });
      expect(record.status).toBe("ready");
      expect(record.url).not.toBeNull();
      expect(record.url).toMatch(
        DEPLOY_PROVIDER_SPECS[provider as keyof typeof DEPLOY_PROVIDER_SPECS].urlPattern,
      );
      expect(record.providerId).not.toBeNull();
      expect(record.logPath).not.toBeNull();
      expect(existsSync(record.logPath ?? "")).toBe(true);
    });
  }

  it("a failed build leaves no deployment, keeps the log, and never uploads", async () => {
    const marker = join(appDir, "upload-ran.marker");
    mkdirSync(join(appDir, ".ekatools"), { recursive: true });
    // The stub vercel writes a marker when it actually runs the upload.
    writeFileSync(
      join(appDir, "bin", "vercel"),
      [
        "#!/usr/bin/env bash",
        "set -euo pipefail",
        'if [ "$#" -gt 0 ] && { [ "$1" = "--version" ] || [ "$1" = "version" ]; }; then echo "Vercel CLI 41.2.0"; exit 0; fi',
        `echo "upload ran" > "${marker}"`,
        'echo "Production: https://deploy-app-abc123.vercel.app"',
      ].join("\n"),
      { mode: 0o755 },
    );
    writeFileSync(join(appDir, ".ekatools", ".env.local"), "VERCEL_TOKEN=fixture-token\n");
    const record = await engine().deploy({
      projectId: "p-deploy",
      provider: "vercel",
      environment: "production",
      confirm: true,
      buildCommand: ["sh", "-c", 'echo "build: simulated build failure"; exit 1'],
    });
    expect(record.status).toBe("failed");
    expect(record.url).toBeNull();
    expect(record.providerId).toBeNull();
    expect(existsSync(record.logPath ?? "")).toBe(true);
    expect(readLog(record)).toContain("simulated build failure");
    expect(existsSync(marker)).toBe(false);
  });

  it("a failed upload marks the deployment failed with no URL", async () => {
    mkdirSync(join(appDir, ".ekatools"), { recursive: true });
    writeFileSync(join(appDir, ".ekatools", ".env.local"), "VERCEL_TOKEN=fixture-token\n");
    writeFileSync(
      join(appDir, "bin", "vercel"),
      [
        "#!/usr/bin/env bash",
        'if [ "$#" -gt 0 ] && { [ "$1" = "--version" ] || [ "$1" = "version" ]; }; then echo "Vercel CLI 41.2.0"; exit 0; fi',
        'echo "Error: Upload failed (simulated upload failure)"',
        "exit 1",
      ].join("\n"),
      { mode: 0o755 },
    );
    const record = await engine().deploy({
      projectId: "p-deploy",
      provider: "vercel",
      environment: "production",
      confirm: true,
    });
    expect(record.status).toBe("failed");
    expect(record.url).toBeNull();
    expect(readLog(record)).toContain("simulated upload failure");
  });

  it("redacts a secret echoed by the CLI from the stored log", async () => {
    const token = "vercel-secret-token-4f2a9c1b";
    mkdirSync(join(appDir, ".ekatools"), { recursive: true });
    writeFileSync(join(appDir, ".ekatools", ".env.local"), `VERCEL_TOKEN=${token}\n`);
    // Echo the token on stdout to prove the redaction pass catches it.
    writeFileSync(
      join(appDir, "bin", "vercel"),
      [
        "#!/usr/bin/env bash",
        'if [ "$#" -gt 0 ] && { [ "$1" = "--version" ] || [ "$1" = "version" ]; }; then echo "Vercel CLI 41.2.0"; exit 0; fi',
        'echo "Using token: $VERCEL_TOKEN"',
        'echo "Production: https://deploy-app-abc123.vercel.app"',
        'echo "Deployment id: dpl_abc123vercel"',
      ].join("\n"),
      { mode: 0o755 },
    );
    const record = await engine().deploy({
      projectId: "p-deploy",
      provider: "vercel",
      environment: "production",
      confirm: true,
    });
    const log = readLog(record);
    expect(log).not.toContain(token);
    expect(log).toMatch(/\[redacted\]/i);
  });

  it("requires explicit confirmation", async () => {
    await expect(
      engine().deploy({
        projectId: "p-deploy",
        provider: "vercel",
        environment: "production",
        // @ts-expect-error deliberately missing confirm
        confirm: false,
      }),
    ).rejects.toThrow(/confirmation/i);
  });
});
