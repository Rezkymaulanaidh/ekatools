import { Database as SqliteDatabase } from "bun:sqlite";
import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { initProject, migrations } from "@ekatools/core";
import type { DoctorReport } from "@ekatools/shared";
import { APP_VERSION, MANAGED_GITIGNORE_BLOCK } from "@ekatools/shared";
import { afterEach, describe, expect, it } from "vitest";
import { runDoctor } from "../src/commands/doctor";
import {
  cleanupDirs,
  downgradeVerificationWorkflowSchema,
  parseJsonOutput,
  runEka,
  tempDir,
} from "./helpers";

const LATEST_VERSION = migrations[migrations.length - 1]?.version ?? 0;

afterEach(() => {
  cleanupDirs();
});

function stateDbPath(root: string): string {
  return join(root, ".ekatools", "state.db");
}

function setSchemaVersion(root: string, version: number): void {
  const raw = new SqliteDatabase(stateDbPath(root));
  try {
    raw.exec("PRAGMA busy_timeout = 5000;");
    raw.query("UPDATE settings SET value = ? WHERE key = 'schema_version'").run(String(version));
    raw.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  } finally {
    raw.close();
  }
}

function readSchemaVersion(root: string): number {
  const raw = new SqliteDatabase(stateDbPath(root), { readonly: true });
  try {
    const row = raw
      .query<{ value: string }, []>("SELECT value FROM settings WHERE key = 'schema_version'")
      .get();
    return Number(row?.value);
  } finally {
    raw.close();
  }
}

function initGitRepo(root: string): void {
  const result = Bun.spawnSync(["git", "init", root], { stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) {
    throw new Error(result.stderr.toString());
  }
}

function ollamaFetch(): typeof fetch {
  return (async () =>
    new Response(JSON.stringify({ models: [] }), { status: 200 })) as unknown as typeof fetch;
}

describe("doctor", () => {
  it("reports bun, git, project and provider checks", async () => {
    const dir = tempDir();
    const home = tempDir();
    await initProject({ rootPath: dir, name: "Doctor App", idea: "Check things" });
    const report = await runDoctor({
      projectRoot: dir,
      env: {},
      homeDir: home,
      fetchImpl: ollamaFetch(),
    });
    expect(report.ok).toBe(true);
    expect(report.version).toBe(APP_VERSION);
    const bun = report.checks.find((check) => check.id === "bun");
    expect(bun?.status).toBe("ok");
    expect(bun?.detail).toContain("Bun");
    const git = report.checks.find((check) => check.id === "git");
    expect(git?.status).toBe("ok");
    expect(report.checks.find((check) => check.id === "project")?.status).toBe("ok");
    const providers = report.checks.filter((check) => check.id.startsWith("provider:"));
    expect(providers).toHaveLength(7);
    expect(providers.every((check) => check.status === "warn")).toBe(true);
    expect(providers.every((check) => check.remediation?.includes("set-key"))).toBe(true);
    expect(report.checks.find((check) => check.id === "ollama")?.status).toBe("ok");
  });

  it("marks missing keys as configured when present", async () => {
    const dir = tempDir();
    const home = tempDir();
    await initProject({ rootPath: dir, name: "Doctor App" });
    const report = await runDoctor({
      projectRoot: dir,
      env: { OPENAI_API_KEY: "sk-test-0123456789" },
      homeDir: home,
      fetchImpl: ollamaFetch(),
    });
    const openai = report.checks.find((check) => check.id === "provider:openai");
    expect(openai?.status).toBe("ok");
    expect(openai?.detail).toContain("sk-t");
    expect(openai?.detail).not.toContain("sk-test-0123456789");
  });

  it("warns when the project is not initialized", async () => {
    const dir = tempDir();
    const report = await runDoctor({
      projectRoot: dir,
      env: {},
      homeDir: dir,
      fetchImpl: ollamaFetch(),
    });
    expect(report.ok).toBe(true);
    expect(report.checks.find((check) => check.id === "project")?.status).toBe("warn");
  });

  it("outputs a valid DoctorReport with --json and exits 0", async () => {
    const dir = tempDir();
    const home = tempDir();
    await initProject({ rootPath: dir, name: "Doctor App" });
    const result = await runEka(["doctor", "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
      fetchImpl: ollamaFetch(),
    });
    expect(result.code).toBe(0);
    const report = parseJsonOutput<DoctorReport>(result.stdout);
    expect(report.ok).toBe(true);
    expect(report.checks.some((check) => check.id === "bun" && check.status === "ok")).toBe(true);
    expect(report.checks.some((check) => check.id === "git" && check.status === "ok")).toBe(true);
    expect(result.stderr).toBe("");
  });

  it("reports database and permission checks for an initialized project", async () => {
    const dir = tempDir();
    const home = tempDir();
    await initProject({ rootPath: dir, name: "Doctor App" });
    const report = await runDoctor({
      projectRoot: dir,
      env: {},
      homeDir: home,
      fetchImpl: ollamaFetch(),
    });
    const database = report.checks.find((check) => check.id === "database");
    expect(database?.status).toBe("ok");
    expect(database?.detail).toContain(`schema v${LATEST_VERSION}`);
    const permissions = report.checks.find((check) => check.id === "permissions");
    expect(permissions?.status).toBe("ok");
    expect(report.fixes).toBeUndefined();
  });

  it("warns about pending migrations without modifying the database", async () => {
    const dir = tempDir();
    const home = tempDir();
    await initProject({ rootPath: dir, name: "Doctor App" });
    setSchemaVersion(dir, LATEST_VERSION - 1);

    const report = await runDoctor({
      projectRoot: dir,
      env: {},
      homeDir: home,
      fetchImpl: ollamaFetch(),
    });

    const database = report.checks.find((check) => check.id === "database");
    expect(database?.status).toBe("warn");
    expect(database?.detail).toContain(`v${LATEST_VERSION - 1}`);
    expect(database?.remediation).toContain("doctor --fix");
    expect(readSchemaVersion(dir)).toBe(LATEST_VERSION - 1);
    expect(existsSync(join(dir, ".ekatools", "backups"))).toBe(false);
  });

  it("fails the database check for a newer incompatible schema without writing", async () => {
    const dir = tempDir();
    const home = tempDir();
    await initProject({ rootPath: dir, name: "Doctor App" });
    setSchemaVersion(dir, LATEST_VERSION + 7);

    const report = await runDoctor({
      projectRoot: dir,
      env: {},
      homeDir: home,
      fetchImpl: ollamaFetch(),
    });

    expect(report.ok).toBe(false);
    const database = report.checks.find((check) => check.id === "database");
    expect(database?.status).toBe("fail");
    expect(database?.detail).toContain("newer than supported");
    expect(readSchemaVersion(dir)).toBe(LATEST_VERSION + 7);
    expect(existsSync(join(dir, ".ekatools", "backups"))).toBe(false);
  });

  it("does not create project state or initialize missing projects during --fix", async () => {
    const dir = tempDir();
    const home = tempDir();

    const report = await runDoctor({
      projectRoot: dir,
      env: {},
      homeDir: home,
      fetchImpl: ollamaFetch(),
      fix: true,
    });

    const database = report.checks.find((check) => check.id === "database");
    expect(database?.status).toBe("warn");
    expect(report.ok).toBe(true);
    expect(existsSync(join(dir, ".ekatools"))).toBe(false);
    expect(existsSync(join(dir, "state.db"))).toBe(false);
    expect(report.fixes).toEqual([]);
  });

  it("migrates pending databases with a backup and reports fixes in JSON", async () => {
    const dir = tempDir();
    const home = tempDir();
    await initProject({ rootPath: dir, name: "Doctor App" });
    downgradeVerificationWorkflowSchema(dir);

    const result = await runEka(["doctor", "--fix", "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
      fetchImpl: ollamaFetch(),
    });

    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    const report = parseJsonOutput<DoctorReport>(result.stdout);
    expect(report.ok).toBe(true);
    expect(report.checks.find((check) => check.id === "database")?.status).toBe("ok");
    expect(report.fixes?.some((fix) => fix.includes("Migrated database schema"))).toBe(true);
    expect(report.fixes?.some((fix) => fix.includes("backup"))).toBe(true);
    expect(readSchemaVersion(dir)).toBe(LATEST_VERSION);
    const backupDir = join(dir, ".ekatools", "backups", "migrations");
    expect(existsSync(backupDir)).toBe(true);
  });

  it("warns and fixes overly broad .env.local permissions", async () => {
    const dir = tempDir();
    const home = tempDir();
    await initProject({ rootPath: dir, name: "Doctor App" });
    const envPath = join(dir, ".ekatools", ".env.local");
    writeFileSync(envPath, "OPENAI_API_KEY=sk-test-0123456789\n", { mode: 0o644 });
    chmodSync(envPath, 0o644);

    const before = await runDoctor({
      projectRoot: dir,
      env: {},
      homeDir: home,
      fetchImpl: ollamaFetch(),
    });
    const warning = before.checks.find((check) => check.id === "permissions");
    expect(warning?.status).toBe("warn");
    expect(warning?.detail).toContain("0644");
    expect(statSync(envPath).mode & 0o777).toBe(0o644);

    const fixed = await runDoctor({
      projectRoot: dir,
      env: {},
      homeDir: home,
      fetchImpl: ollamaFetch(),
      fix: true,
    });
    expect(fixed.checks.find((check) => check.id === "permissions")?.status).toBe("ok");
    expect(fixed.fixes?.some((fix) => fix.includes("0600"))).toBe(true);
    expect(statSync(envPath).mode & 0o777).toBe(0o600);
  });

  it("adds the managed .gitignore block for an initialized git project during --fix", async () => {
    const dir = tempDir();
    const home = tempDir();
    initGitRepo(dir);
    await initProject({ rootPath: dir, name: "Doctor App" });
    writeFileSync(join(dir, ".gitignore"), "node_modules\n");

    const fixed = await runDoctor({
      projectRoot: dir,
      env: {},
      homeDir: home,
      fetchImpl: ollamaFetch(),
      fix: true,
    });

    expect(fixed.fixes?.some((fix) => fix.includes(".gitignore"))).toBe(true);
    expect(readFileSync(join(dir, ".gitignore"), "utf8")).toContain(MANAGED_GITIGNORE_BLOCK);
  });

  it("prints a human checklist with status symbols", async () => {
    const dir = tempDir();
    await initProject({ rootPath: dir, name: "Doctor App" });
    const result = await runEka(["doctor"], {
      cwd: dir,
      env: {},
      fetchImpl: ollamaFetch(),
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("✓");
    expect(result.stdout).toContain("Bun");
    expect(result.stdout).toContain("Remediation");
  });
});
