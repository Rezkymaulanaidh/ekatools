import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../../src/db/client";
import { runMigrations } from "../../src/db/migrations";
import { listAuditEvents } from "../../src/db/repositories/audit";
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
    "VERCEL_TOKEN=fixture-token-vercel\nVERCEL_PROJECT_ID=prj-123\nNETLIFY_AUTH_TOKEN=fixture-token-netlify\nNETLIFY_SITE_ID=site-123\nCLOUDFLARE_API_TOKEN=fixture-token-cf\nCLOUDFLARE_ACCOUNT_ID=acct-123\nCLOUDFLARE_PROJECT_NAME=docs-site\n",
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
    const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];
    const eng = new DeployEngine({
      db: handle,
      projectRoot: root,
      homeDir: join(root, "home"),
      pathEnv: `${binDir}:${process.env.PATH ?? ""}`,
      fetchImpl: ((url: RequestInfo | URL, init?: RequestInit) => {
        fetchCalls.push({ url: String(url), ...(init !== undefined ? { init } : {}) });
        return Promise.resolve(new Response("ok"));
      }) as unknown as typeof fetch,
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
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0]?.url).toBe(
      "https://api.vercel.com/v1/projects/prj-123/rollback/dpl_abc123",
    );
    expect(fetchCalls[0]?.init?.method).toBe("POST");
    const headers = fetchCalls[0]?.init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer fixture-token-vercel");
    const audit = await listAuditEvents(handle.db, "proj_test");
    expect(audit.some((event) => event.type === "deployment.rolled_back")).toBe(true);
    const logText = readFileSync(rolledBack?.logPath as string, "utf8");
    expect(logText).toContain(`rollback of ${original.id}`);
    expect(logText).not.toContain("fixture-token-vercel");
  });

  it("requires provider rollback config without inserting a row", async () => {
    const handle = freshDb();
    const root = projectRepo();
    writeFileSync(join(root, ".ekatools", ".env.local"), "VERCEL_TOKEN=fixture-token-vercel\n");
    const eng = new DeployEngine({
      db: handle,
      projectRoot: root,
      homeDir: join(root, "home"),
      fetchImpl: (() => Promise.resolve(new Response("ok"))) as unknown as typeof fetch,
    });
    const now = new Date().toISOString();
    handle.raw
      .query(
        "INSERT INTO deployments (id, project_id, provider, environment, branch, commit_sha, provider_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        "dpl_prev",
        "proj_test",
        "vercel",
        "production",
        "main",
        "abc123",
        "dpl_abc123",
        "ready",
        now,
      );
    await expect(
      eng.rollbackDeployment("dpl_prev", { projectId: "proj_test", confirm: true }),
    ).rejects.toMatchObject({ code: "DEPLOY_ROLLBACK_CONFIG_MISSING" });
    expect(await eng.listDeployments("proj_test")).toHaveLength(1);
  });

  it("rejects rollback of a non-ready deployment", async () => {
    const handle = freshDb();
    const root = projectRepo();
    const eng = new DeployEngine({ db: handle, projectRoot: root, homeDir: join(root, "home") });
    const now = new Date().toISOString();
    handle.raw
      .query(
        "INSERT INTO deployments (id, project_id, provider, environment, branch, commit_sha, provider_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        "dpl_failed",
        "proj_test",
        "vercel",
        "production",
        "main",
        "abc123",
        "dpl_abc123",
        "failed",
        now,
      );
    await expect(
      eng.rollbackDeployment("dpl_failed", { projectId: "proj_test", confirm: true }),
    ).rejects.toMatchObject({ code: "DEPLOY_INVALID_STATE" });
  });

  it("propagates provider API rejection and never records a rollback row", async () => {
    const handle = freshDb();
    const root = projectRepo();
    const eng = new DeployEngine({
      db: handle,
      projectRoot: root,
      homeDir: join(root, "home"),
      fetchImpl: (() =>
        Promise.resolve(
          new Response('{"success":false,"error":"nope"}', { status: 403 }),
        )) as unknown as typeof fetch,
    });
    const now = new Date().toISOString();
    handle.raw
      .query(
        "INSERT INTO deployments (id, project_id, provider, environment, branch, commit_sha, provider_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        "dpl_prev",
        "proj_test",
        "vercel",
        "production",
        "main",
        "abc123",
        "dpl_abc123",
        "ready",
        now,
      );
    await expect(
      eng.rollbackDeployment("dpl_prev", { projectId: "proj_test", confirm: true }),
    ).rejects.toMatchObject({ code: "DEPLOY_ROLLBACK_FAILED" });
    expect(await eng.listDeployments("proj_test")).toHaveLength(1);
  });

  it("rejects rollback across projects", async () => {
    const handle = freshDb();
    const root = projectRepo();
    const eng = new DeployEngine({ db: handle, projectRoot: root, homeDir: join(root, "home") });
    const now = new Date().toISOString();
    handle.raw
      .query(
        "INSERT INTO deployments (id, project_id, provider, environment, branch, commit_sha, provider_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        "dpl_prev",
        "proj_test",
        "vercel",
        "production",
        "main",
        "abc123",
        "dpl_abc123",
        "ready",
        now,
      );
    await expect(
      eng.rollbackDeployment("dpl_prev", { projectId: "proj_other", confirm: true }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
