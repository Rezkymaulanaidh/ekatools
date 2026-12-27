import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../../src/db/client";
import { runMigrations } from "../../src/db/migrations";
import { DeployEngine } from "../../src/deploy/engine";
import { makeGitRepo, makeTempDir, removeDir } from "../helpers";

const handles: DbHandle[] = [];
const tempDirs: string[] = [];

function freshDb(): DbHandle {
  const dir = makeTempDir("eka-deploy-db-");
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

function projectRepo(withTokens = false): string {
  const dir = makeTempDir("eka-deploy-proj-");
  tempDirs.push(dir);
  makeGitRepo(dir);
  mkdirSync(join(dir, ".ekatools"), { recursive: true });
  if (withTokens) {
    writeFileSync(
      join(dir, ".ekatools", ".env.local"),
      "VERCEL_TOKEN=fixture-token-vercel\nNETLIFY_AUTH_TOKEN=fixture-token-netlify\nNETLIFY_SITE_ID=site-123\nCLOUDFLARE_API_TOKEN=fixture-token-cf\nCLOUDFLARE_ACCOUNT_ID=acct-123\n",
    );
  }
  return dir;
}

function stubBin(root: string, name: string, body: string): string {
  const binDir = join(root, "bin");
  mkdirSync(binDir, { recursive: true });
  writeFileSync(join(binDir, name), body, { mode: 0o755 });
  return binDir;
}

function engine(
  handle: DbHandle,
  root: string,
  overrides: Partial<ConstructorParameters<typeof DeployEngine>[0]> = {},
): DeployEngine {
  return new DeployEngine({
    db: handle,
    projectRoot: root,
    homeDir: join(root, "home"),
    ...overrides,
  });
}

afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of tempDirs.splice(0)) removeDir(dir);
});

describe("DeployEngine.deploy", () => {
  it("runs the build and upload, then records a ready deployment with the URL", async () => {
    const handle = freshDb();
    const root = projectRepo(true);
    const binDir = stubBin(
      root,
      "vercel",
      `#!/bin/sh
if [ "$1" = "--version" ]; then echo "Vercel CLI 41.2.0"; exit 0; fi
echo "Uploading..."
echo "Production: https://deploy-app-abc123.vercel.app"
echo "Deployment id: dpl_abc123"
`,
    );
    const eng = engine(handle, root, { pathEnv: `${binDir}:${process.env.PATH ?? ""}` });
    const record = await eng.deploy({
      projectId: "proj_test",
      provider: "vercel",
      environment: "production",
      confirm: true,
      buildCommand: ["sh", "-c", "echo built > dist.txt"],
    });
    expect(record.status).toBe("ready");
    expect(record.url).toBe("https://deploy-app-abc123.vercel.app");
    expect(record.providerId).toBe("dpl_abc123");
    expect(record.logPath).not.toBeNull();
    expect(existsSync(record.logPath as string)).toBe(true);
    const stored = await eng.getDeployment(record.id);
    expect(stored?.status).toBe("ready");
    const listed = await eng.listDeployments("proj_test");
    expect(listed).toHaveLength(1);
  });

  it("marks a failed build as failed, keeps the log and never runs the upload", async () => {
    const handle = freshDb();
    const root = projectRepo(true);
    const marker = join(root, "upload-ran.txt");
    const binDir = stubBin(
      root,
      "vercel",
      `#!/bin/sh
echo "upload invoked" > "${marker}"
echo "https://should-not-happen.vercel.app"
`,
    );
    const eng = engine(handle, root, { pathEnv: `${binDir}:${process.env.PATH ?? ""}` });
    const record = await eng.deploy({
      projectId: "proj_test",
      provider: "vercel",
      environment: "production",
      confirm: true,
      buildCommand: ["sh", "-c", "echo failing; exit 1"],
    });
    expect(record.status).toBe("failed");
    expect(record.url).toBeNull();
    expect(existsSync(record.logPath as string)).toBe(true);
    expect(readFileSync(record.logPath as string, "utf8")).toContain("failing");
    expect(existsSync(marker)).toBe(false);
  });

  it("redacts a secret from the stored log", async () => {
    const handle = freshDb();
    const root = projectRepo(true);
    writeFileSync(
      join(root, ".ekatools", ".env.local"),
      'VERCEL_TOKEN="super-secret-token-value"\n',
    );
    const binDir = stubBin(root, "vercel", "#!/bin/sh\necho https://ok.vercel.app\n");
    const eng = engine(handle, root, { pathEnv: `${binDir}:${process.env.PATH ?? ""}` });
    const record = await eng.deploy({
      projectId: "proj_test",
      provider: "vercel",
      environment: "production",
      confirm: true,
      buildCommand: ["sh", "-c", "echo using $VERCEL_TOKEN"],
    });
    const log = readFileSync(record.logPath as string, "utf8");
    expect(log).not.toContain("super-secret-token-value");
    expect(log.toLowerCase()).toContain("[redacted]");
  });

  it("redacts secrets split across streamed chunks before storing or emitting", async () => {
    const handle = freshDb();
    const root = projectRepo(true);
    writeFileSync(
      join(root, ".ekatools", ".env.local"),
      'VERCEL_TOKEN="super-secret-token-value"\n',
    );
    const binDir = stubBin(root, "vercel", "#!/bin/sh\necho https://ok.vercel.app\n");
    const eng = engine(handle, root, { pathEnv: `${binDir}:${process.env.PATH ?? ""}` });
    const emitted: string[] = [];
    const record = await eng.deploy({
      projectId: "proj_test",
      provider: "vercel",
      environment: "production",
      confirm: true,
      buildCommand: [
        "sh",
        "-c",
        "printf 'prefix super-'; sleep 0.25; printf 'secret-token-value\\n'",
      ],
      emit: (event) => {
        if ("text" in event) emitted.push(event.text);
      },
    });
    const log = readFileSync(record.logPath as string, "utf8");
    expect(log).not.toContain("super-secret-token-value");
    expect(log).toContain("prefix [redacted]");
    expect(emitted.join("")).not.toContain("super-secret-token-value");
  });

  it("redacts a secret split across separate output chunks", async () => {
    const handle = freshDb();
    const root = projectRepo(true);
    writeFileSync(
      join(root, ".ekatools", ".env.local"),
      'VERCEL_TOKEN="super-secret-token-value"\n',
    );
    const binDir = stubBin(root, "vercel", "#!/bin/sh\necho https://ok.vercel.app\n");
    const eng = engine(handle, root, { pathEnv: `${binDir}:${process.env.PATH ?? ""}` });
    const record = await eng.deploy({
      projectId: "proj_test",
      provider: "vercel",
      environment: "production",
      confirm: true,
      buildCommand: [
        "sh",
        "-c",
        'printf %s "super-sec"; sleep 0.05; printf %s "ret-token-value"; echo',
      ],
    });
    const log = readFileSync(record.logPath as string, "utf8");
    expect(log).not.toContain("super-secret-token-value");
    expect(log).not.toContain("super-sec");
    expect(log).not.toContain("ret-token-value");
    expect(log.toLowerCase()).toContain("[redacted]");
  });

  it("cancels on timeout with an injected short timeout", async () => {
    const handle = freshDb();
    const root = projectRepo(true);
    const binDir = stubBin(root, "vercel", "#!/bin/sh\necho 'Vercel CLI 41.2.0'\n");
    const eng = engine(handle, root, {
      pathEnv: `${binDir}:${process.env.PATH ?? ""}`,
      buildTimeoutMs: 200,
      timeoutMs: 200,
    });
    const record = await eng
      .deploy({
        projectId: "proj_test",
        provider: "vercel",
        environment: "production",
        confirm: true,
        buildCommand: ["sh", "-c", "sleep 30"],
      })
      .catch((error: { code?: string }) => error);
    expect((record as { code?: string }).code).toBe("DEPLOY_TIMEOUT");
    const rows = await eng.listDeployments("proj_test");
    expect(rows[0]?.status).toBe("cancelled");
  });

  it("passes arguments as an array without shell interpolation", async () => {
    const handle = freshDb();
    const root = projectRepo(true);
    const argsFile = join(root, "args.txt");
    const binDir = stubBin(
      root,
      "vercel",
      `#!/bin/sh
for arg in "$@"; do printf '%s\\n' "$arg"; done > "${argsFile}"
echo https://ok.vercel.app
`,
    );
    const eng = engine(handle, root, { pathEnv: `${binDir}:${process.env.PATH ?? ""}` });
    const spacedDir = join(root, "out dir with spaces");
    mkdirSync(spacedDir, { recursive: true });
    const record = await eng.deploy({
      projectId: "proj_test",
      provider: "vercel",
      environment: "production",
      confirm: true,
      buildCommand: ["sh", "-c", "true"],
      outputDir: spacedDir,
    });
    expect(record.status).toBe("ready");
    const args = readFileSync(argsFile, "utf8").trim().split("\n");
    expect(args).toContain(spacedDir);
  });

  it("rejects a deploy without confirm: true", async () => {
    const handle = freshDb();
    const root = projectRepo(true);
    const eng = engine(handle, root);
    await expect(
      eng.deploy({
        projectId: "proj_test",
        provider: "vercel",
        environment: "production",
        confirm: false as unknown as true,
      }),
    ).rejects.toMatchObject({ code: "CONFIRMATION_REQUIRED" });
  });
});

describe("DeployEngine.preflight", () => {
  it("reports a missing token", async () => {
    const handle = freshDb();
    const root = projectRepo();
    const eng = engine(handle, root, { pathEnv: join(root, "empty-bin") });
    const result = await eng.preflight({
      projectId: "proj_test",
      provider: "vercel",
      environment: "production",
    });
    expect(result.tokenPresent).toBe(false);
    expect(result.tokenMasked).toBeNull();
    expect(result.cliAvailable).toBe(false);
    expect(result.branch).toBe("main");
    expect(result.commitSha.length).toBeGreaterThan(0);
  });

  it("reports a present token masked, plus the CLI", async () => {
    const handle = freshDb();
    const root = projectRepo();
    writeFileSync(join(root, ".ekatools", ".env.local"), 'VERCEL_TOKEN="abcdefghijklmnop"\n');
    const binDir = stubBin(root, "vercel", "#!/bin/sh\necho 'Vercel CLI 41.2.0'\n");
    const eng = engine(handle, root, { pathEnv: `${binDir}:${process.env.PATH ?? ""}` });
    const result = await eng.preflight({
      projectId: "proj_test",
      provider: "vercel",
      environment: "production",
    });
    expect(result.tokenPresent).toBe(true);
    expect(result.tokenMasked).not.toContain("abcdefghijklmnop");
    expect(result.cliAvailable).toBe(true);
  });

  it("warns on a dirty working tree", async () => {
    const handle = freshDb();
    const root = projectRepo();
    writeFileSync(join(root, "untracked.txt"), "dirty\n");
    const eng = engine(handle, root);
    const result = await eng.preflight({
      projectId: "proj_test",
      provider: "vercel",
      environment: "production",
    });
    expect(result.dirtyTree).toBe(true);
    expect(result.warnings.some((w) => w.includes("dirty"))).toBe(true);
  });

  it("lists missing extra config keys for cloudflare", async () => {
    const handle = freshDb();
    const root = projectRepo();
    const eng = engine(handle, root);
    const result = await eng.preflight({
      projectId: "proj_test",
      provider: "cloudflare",
      environment: "production",
    });
    expect(result.missingEnvKeys).toContain("CLOUDFLARE_ACCOUNT_ID");
  });
});
