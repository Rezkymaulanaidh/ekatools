import { Database as SqliteDatabase } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { initProject, migrations } from "@ekatools/core";
import { afterEach, describe, expect, it } from "vitest";
import {
  cleanupDirs,
  downgradeVerificationWorkflowSchema,
  parseErrorOutput,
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

async function initApp(): Promise<{ dir: string; home: string }> {
  const dir = tempDir();
  const home = tempDir();
  await initProject({ rootPath: dir, name: "Migration App", idea: "Migrate safely" });
  return { dir, home };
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

function snapshotFiles(root: string): Record<string, string> {
  const snapshot: Record<string, string> = {};
  for (const name of readdirSync(root).sort()) {
    const path = join(root, name);
    if (name.endsWith("-shm") || name.endsWith("-wal")) continue;
    if (statSync(path).isFile()) {
      snapshot[name] = createHash("sha256").update(readFileSync(path)).digest("hex");
    }
  }
  return snapshot;
}

describe("eka db migrate", () => {
  it("dry-run reports pending migrations without mutating the database", async () => {
    const { dir, home } = await initApp();
    setSchemaVersion(dir, LATEST_VERSION - 1);
    const before = snapshotFiles(join(dir, ".ekatools"));

    const result = await runEka(["db", "migrate", "--dry-run", "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
    });

    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    expect(parseJsonOutput(result.stdout)).toEqual({
      dryRun: true,
      currentVersion: LATEST_VERSION - 1,
      targetVersion: LATEST_VERSION,
      upToDate: false,
      pending: [{ version: LATEST_VERSION, name: "verification_workflow" }],
    });
    expect(snapshotFiles(join(dir, ".ekatools"))).toEqual(before);
    expect(readSchemaVersion(dir)).toBe(LATEST_VERSION - 1);
    expect(existsSync(join(dir, ".ekatools", "backups"))).toBe(false);
  });

  it("reports an up-to-date database in dry-run and real modes", async () => {
    const { dir, home } = await initApp();

    const dryRun = await runEka(["db", "migrate", "--dry-run", "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
    });
    expect(dryRun.code).toBe(0);
    expect(parseJsonOutput(dryRun.stdout)).toEqual({
      dryRun: true,
      currentVersion: LATEST_VERSION,
      targetVersion: LATEST_VERSION,
      upToDate: true,
      pending: [],
    });

    const real = await runEka(["db", "migrate", "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
    });
    expect(real.code).toBe(0);
    expect(real.stderr).toBe("");
    expect(parseJsonOutput(real.stdout)).toEqual({
      currentVersion: LATEST_VERSION,
      targetVersion: LATEST_VERSION,
      applied: [],
      backupPath: null,
      upToDate: true,
    });
    expect(existsSync(join(dir, ".ekatools", "backups"))).toBe(false);
  });

  it("migrates pending versions and reports the pre-migration backup", async () => {
    const { dir, home } = await initApp();
    downgradeVerificationWorkflowSchema(dir);

    const result = await runEka(["db", "migrate", "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
    });

    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    const payload = parseJsonOutput<{
      currentVersion: number;
      targetVersion: number;
      applied: number[];
      backupPath: string | null;
      upToDate: boolean;
    }>(result.stdout);
    expect(payload.currentVersion).toBe(LATEST_VERSION);
    expect(payload.targetVersion).toBe(LATEST_VERSION);
    expect(payload.applied).toEqual([LATEST_VERSION]);
    expect(payload.upToDate).toBe(true);
    expect(payload.backupPath).toBeTruthy();
    expect(existsSync(payload.backupPath as string)).toBe(true);
    expect(payload.backupPath?.startsWith(join(dir, ".ekatools", "backups", "migrations"))).toBe(
      true,
    );
    expect(statSync(payload.backupPath as string).mode & 0o777).toBe(0o600);
    expect(readSchemaVersion(dir)).toBe(LATEST_VERSION);
  });

  it("returns structured DATABASE_INCOMPATIBLE errors for newer databases", async () => {
    const { dir, home } = await initApp();
    setSchemaVersion(dir, LATEST_VERSION + 7);

    const result = await runEka(["db", "migrate", "--json"], {
      cwd: dir,
      homeDir: home,
      env: {},
    });

    expect(result.code).not.toBe(0);
    const error = parseErrorOutput(result.stderr);
    expect(error.error.code).toBe("DATABASE_INCOMPATIBLE");
    expect(error.error.message).toContain("newer than supported");
    expect(error.error.details).toMatchObject({
      databaseVersion: LATEST_VERSION + 7,
      supportedVersion: LATEST_VERSION,
    });
    expect(readSchemaVersion(dir)).toBe(LATEST_VERSION + 7);
    expect(existsSync(join(dir, ".ekatools", "backups"))).toBe(false);
  });
});
