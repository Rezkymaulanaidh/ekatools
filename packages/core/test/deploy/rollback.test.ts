import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../../src/db/client";
import { runMigrations } from "../../src/db/migrations";
import { DeployEngine } from "../../src/deploy/engine";
import { makeGitRepo, makeTempDir, removeDir } from "../helpers";

const handles: DbHandle[] = [];
const tempDirs: string[] = [];

function freshDb(): DbHandle {
  const dir = makeTempDir("eka-rollback-db-");
  tempDirs.push(dir);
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

function projectRepo(): string {
  const dir = makeTempDir("eka-rollback-proj-");
  tempDirs.push(dir);
  makeGitRepo(dir);
  mkdirSync(join(dir, ".ekatools"), { recursive: true });
  writeFileSync(
    join(dir, ".ekatools", ".env.local"),
    "VERCEL_TOKEN=fixture-token-vercel\nNETLIFY_AUTH_TOKEN=fixture-token-netlify\nNETLIFY_SITE_ID=site-123\nCLOUDFLARE_API_TOKEN=fixture-token-cf\nCLOUDFLARE_ACCOUNT_ID=acct-123\n",
  );
  return dir;
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of tempDirs.splice(0)) removeDir(dir);
});

describe("DeployEngine.rollbackDeployment", () => {
  it("records a new row with rollback_of and never deletes the original", async () => {
    const handle = freshDb();
    const root = projectRepo();
    const binDir = join(root, "bin");
    mkdirSync(binDir, { recursive: true });
    writeFileSync(
      join(binDir, "vercel"),
      `#!/bin/sh
if [ "$1" = "--version" ]; then echo "Vercel CLI 41.2.0"; exit 0; fi
echo "https://deploy-app-abc123.vercel.app"
echo "Deployment id: dpl_abc123"
`,
      { mode: 0o755 },
    );
    const eng = new DeployEngine({
      db: handle,
      projectRoot: root,
      homeDir: join(root, "home"),
      pathEnv: `${binDir}:${process.env.PATH ?? ""}`,
      fetchImpl: (() => Promise.resolve(new Response("ok"))) as unknown as typeof fetch,
    });
    const original = await eng.deploy({
      projectId: "proj_test",
      provider: "vercel",
      environment: "production",
      confirm: true,
      buildCommand: ["sh", "-c", "true"],
    });
    expect(original.rollbackOf).toBeNull();

    const rolledBack = await eng.rollbackDeployment(original.id, {
      projectId: "proj_test",
      confirm: true,
    });
    expect(rolledBack).not.toBeNull();
    expect(rolledBack?.id).not.toBe(original.id);
    expect(rolledBack?.rollbackOf).toBe(original.id);
    expect(rolledBack?.status).toBe("ready");

    const rows = await eng.listDeployments("proj_test");
    expect(rows.map((row) => row.id)).toEqual([original.id, rolledBack?.id]);
    expect(rows[0]?.rollbackOf).toBeNull();
  });
});
