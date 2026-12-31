import { Database as SqliteDatabase } from "bun:sqlite";
import { chmodSync, copyFileSync, existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  createBuiltinRegistry,
  createDb,
  createDefaultRegistry,
  detectProject,
  ensureGitignoreBlock,
  getProviderSpecs,
  type KeychainBackend,
  listProviderKeyStatus,
  type MigrationPlan,
  type PluginRegistry,
  planMigrations,
  readProjectConfig,
  runMigrations,
} from "@ekatools/core";
import {
  APP_VERSION,
  type DoctorCheck,
  type DoctorReport,
  EKATOOLS_DIR,
  EkaError,
} from "@ekatools/shared";
import type { Command } from "commander";
import { type CliContext, CliExitError, writeHuman, writeJson } from "../context";
import { formatDoctorHuman } from "../render/output";

export interface DoctorOptions {
  projectRoot: string;
  env?: Record<string, string | undefined>;
  homeDir?: string;
  fetchImpl?: typeof fetch;
  pluginRegistry?: PluginRegistry;
  fix?: boolean;
  keychain?: KeychainBackend;
  adapterDetector?: () => Promise<
    Array<{
      id: string;
      binary: string;
      available: boolean;
      version: string | null;
      installHint: string;
    }>
  >;
}

function firstLine(text: string): string {
  return (
    text
      .split(/\r?\n/)
      .find((line) => line.trim().length > 0)
      ?.trim() ?? ""
  );
}

function parseVersion(version: string): [number, number] {
  const match = /(\d+)\.(\d+)/.exec(version);
  if (!match) return [0, 0];
  return [Number.parseInt(match[1] ?? "0", 10), Number.parseInt(match[2] ?? "0", 10)];
}

function atLeast(version: string, major: number, minor: number): boolean {
  const [actualMajor, actualMinor] = parseVersion(version);
  if (actualMajor > major) return true;
  if (actualMajor < major) return false;
  return actualMinor >= minor;
}

function checkBun(): DoctorCheck {
  const version = process.versions.bun ?? Bun.version ?? "0.0.0";
  if (atLeast(version, 1, 5)) {
    return {
      id: "bun",
      label: "Bun",
      status: "ok",
      detail: `Bun ${version} (>= 1.5 required)`,
    };
  }
  return {
    id: "bun",
    label: "Bun",
    status: "fail",
    detail: `Bun ${version} is older than 1.5`,
    remediation: "Upgrade Bun to 1.5 or newer: bun upgrade",
  };
}

function checkGit(): DoctorCheck {
  try {
    const result = Bun.spawnSync(["git", "--version"], {
      stdout: "pipe",
      stderr: "pipe",
      timeout: 2000,
    });
    const output = firstLine(result.stdout.toString()) || firstLine(result.stderr.toString());
    if (result.exitCode !== 0) {
      return {
        id: "git",
        label: "Git",
        status: "fail",
        detail: output || "git --version failed",
        remediation: "Install Git 2.30 or newer.",
      };
    }
    const version = output.replace(/^git version\s+/i, "");
    if (atLeast(version, 2, 30)) {
      return { id: "git", label: "Git", status: "ok", detail: output };
    }
    return {
      id: "git",
      label: "Git",
      status: "fail",
      detail: `${output} (2.30 or newer required)`,
      remediation: "Upgrade Git to 2.30 or newer.",
    };
  } catch (error) {
    return {
      id: "git",
      label: "Git",
      status: "fail",
      detail: error instanceof Error ? error.message : "git not found",
      remediation: "Install Git 2.30 or newer.",
    };
  }
}

function checkProject(projectRoot: string): DoctorCheck {
  const configPath = join(projectRoot, EKATOOLS_DIR, "project.json");
  if (!existsSync(configPath)) {
    return {
      id: "project",
      label: "Project",
      status: "warn",
      detail: "Project is not initialized in this directory",
      remediation: "Run `eka init` to initialize the project.",
    };
  }
  try {
    const config = readProjectConfig(projectRoot);
    return {
      id: "project",
      label: "Project",
      status: "ok",
      detail: `Initialized project ${config.name} (${config.id})`,
    };
  } catch (error) {
    return {
      id: "project",
      label: "Project",
      status: "fail",
      detail: error instanceof EkaError ? error.message : "Invalid project.json",
      remediation: "Fix .ekatools/project.json or re-initialize the project.",
    };
  }
}

function inspectDatabasePlan(statePath: string): MigrationPlan {
  const scratch = mkdtempSync(join(tmpdir(), "ekatools-doctor-db-"));
  try {
    const copyPath = join(scratch, "state.db");
    copyFileSync(statePath, copyPath);
    for (const suffix of ["-wal", "-shm"]) {
      if (existsSync(`${statePath}${suffix}`)) {
        copyFileSync(`${statePath}${suffix}`, `${copyPath}${suffix}`);
      }
    }
    const raw = new SqliteDatabase(copyPath, { readonly: true });
    try {
      return planMigrations(raw);
    } finally {
      raw.close();
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function checkDatabase(projectRoot: string, fix: boolean, fixes: string[]): DoctorCheck {
  const rootPath = resolve(projectRoot);
  const dbPath = join(rootPath, EKATOOLS_DIR, "state.db");
  if (!existsSync(dbPath)) {
    const initialized = existsSync(join(rootPath, EKATOOLS_DIR, "project.json"));
    return {
      id: "database",
      label: "Database",
      status: "warn",
      detail: initialized
        ? "Project state database is missing"
        : "No project database found (project is not initialized)",
      remediation: initialized
        ? "Restore the project database from a backup; `eka doctor --fix` will not create a missing database."
        : "Run `eka init` to initialize the project and its database.",
    };
  }
  let plan: MigrationPlan;
  try {
    plan = inspectDatabasePlan(dbPath);
  } catch (error) {
    if (error instanceof EkaError && error.code === "DATABASE_INCOMPATIBLE") {
      return {
        id: "database",
        label: "Database",
        status: "fail",
        detail: error.message,
        remediation:
          error.remediation ??
          "Upgrade ekatools to a version that supports this database, or restore a pre-migration backup.",
      };
    }
    return {
      id: "database",
      label: "Database",
      status: "fail",
      detail: error instanceof Error ? error.message : "Unable to inspect database",
      remediation: "Restore the project database from a backup and rerun `eka doctor`.",
    };
  }
  if (plan.upToDate) {
    return {
      id: "database",
      label: "Database",
      status: "ok",
      detail: `Database schema v${plan.currentVersion} is up to date`,
    };
  }
  if (!fix) {
    return {
      id: "database",
      label: "Database",
      status: "warn",
      detail: `Database schema v${plan.currentVersion} has ${plan.pending.length} pending migration(s) (target v${plan.targetVersion})`,
      remediation: "Run `eka doctor --fix` or `eka db migrate` to apply migrations with a backup.",
    };
  }
  const handle = createDb(dbPath);
  try {
    const result = runMigrations(handle.raw);
    const backupNote = result.backupPath ? ` (backup: ${result.backupPath})` : "";
    fixes.push(
      `Migrated database schema v${plan.currentVersion} to v${result.currentVersion} (${result.applied.length} migration(s))${backupNote}`,
    );
    return {
      id: "database",
      label: "Database",
      status: "ok",
      detail: `Database schema v${result.currentVersion} is up to date`,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Migration failed";
    return {
      id: "database",
      label: "Database",
      status: "fail",
      detail: message,
      remediation:
        error instanceof EkaError && error.remediation
          ? error.remediation
          : "Inspect the pre-migration backup and rerun `eka db migrate --dry-run`.",
    };
  } finally {
    handle.close();
  }
}

function formatMode(mode: number): string {
  return `0${(mode & 0o777).toString(8).padStart(3, "0")}`;
}

function checkPermissions(projectRoot: string, fix: boolean, fixes: string[]): DoctorCheck {
  const envPath = join(resolve(projectRoot), EKATOOLS_DIR, ".env.local");
  if (!existsSync(envPath)) {
    return {
      id: "permissions",
      label: "File permissions",
      status: "ok",
      detail: "No .ekatools/.env.local file present",
    };
  }
  const mode = statSync(envPath).mode & 0o777;
  if (mode === 0o600) {
    return {
      id: "permissions",
      label: "File permissions",
      status: "ok",
      detail: ".ekatools/.env.local permissions are 0600",
    };
  }
  if (!fix) {
    return {
      id: "permissions",
      label: "File permissions",
      status: "warn",
      detail: `.ekatools/.env.local permissions are ${formatMode(mode)}, expected 0600`,
      remediation: "Run `chmod 600 .ekatools/.env.local` or `eka doctor --fix`.",
    };
  }
  try {
    chmodSync(envPath, 0o600);
    fixes.push(`Tightened permissions on .ekatools/.env.local from ${formatMode(mode)} to 0600`);
    return {
      id: "permissions",
      label: "File permissions",
      status: "ok",
      detail: ".ekatools/.env.local permissions tightened to 0600",
    };
  } catch (error) {
    return {
      id: "permissions",
      label: "File permissions",
      status: "fail",
      detail: error instanceof Error ? error.message : "Could not change file permissions",
      remediation: "Run `chmod 600 .ekatools/.env.local` manually.",
    };
  }
}

function fixGitignore(projectRoot: string, fixes: string[]): void {
  const rootPath = resolve(projectRoot);
  if (!existsSync(join(rootPath, EKATOOLS_DIR, "project.json"))) return;
  if (!detectProject(rootPath).git.isRepo) return;
  if (ensureGitignoreBlock(rootPath)) {
    fixes.push("Added the managed .ekatools/ block to .gitignore");
  }
}

function checkProviders(
  projectRoot: string,
  env: Record<string, string | undefined>,
  homeDir: string | undefined,
  keychain: KeychainBackend | undefined,
): DoctorCheck[] {
  const statuses = listProviderKeyStatus({
    projectRoot,
    env,
    ...(homeDir !== undefined ? { homeDir } : {}),
    ...(keychain !== undefined ? { keychain } : {}),
  });
  const specs = getProviderSpecs(homeDir ?? homedir());
  return statuses.map((status) => {
    const spec = specs[status.provider];
    if (!spec) {
      return {
        id: `provider:${status.provider}`,
        label: `${status.provider} API key`,
        status: "warn" as const,
        detail: `${status.envKey} configuration could not be inspected`,
      };
    }
    if (status.configured) {
      return {
        id: `provider:${status.provider}`,
        label: `${spec.label} API key`,
        status: "ok",
        detail: `${status.envKey} configured (${status.masked}, source ${status.source})`,
      };
    }
    return {
      id: `provider:${status.provider}`,
      label: `${spec.label} API key`,
      status: "warn",
      detail: `${status.envKey} missing`,
      remediation: `Run \`eka config set-key ${status.provider}\` or export ${status.envKey}.`,
    };
  });
}

async function checkOllama(fetchImpl: typeof fetch | undefined): Promise<DoctorCheck> {
  const url = "http://127.0.0.1:11434/api/tags";
  try {
    const fetcher = fetchImpl ?? fetch;
    const response = await fetcher(url, { signal: AbortSignal.timeout(1000) });
    if (response.ok) {
      return {
        id: "ollama",
        label: "Ollama",
        status: "ok",
        detail: `Ollama reachable at ${url}`,
      };
    }
    return {
      id: "ollama",
      label: "Ollama",
      status: "warn",
      detail: `Ollama returned HTTP ${response.status}`,
      remediation: "Start Ollama with `ollama serve` or use a cloud provider.",
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "request failed";
    return {
      id: "ollama",
      label: "Ollama",
      status: "warn",
      detail: `Ollama not reachable (${message})`,
      remediation: "Start Ollama with `ollama serve` to enable local models.",
    };
  }
}

type AdapterStatus = {
  id: string;
  binary: string;
  available: boolean;
  version: string | null;
  installHint: string;
};

function adapterChecks(adapters: AdapterStatus[]): DoctorCheck[] {
  return adapters.map((adapter) => {
    if (adapter.available) {
      return {
        id: `adapter:${adapter.id}`,
        label: `Adapter ${adapter.id}`,
        status: "ok" as const,
        detail: `${adapter.binary} ${adapter.version ?? "unknown"}`,
      };
    }
    return {
      id: `adapter:${adapter.id}`,
      label: `Adapter ${adapter.id}`,
      status: "warn" as const,
      detail: `${adapter.binary} not found on PATH`,
      remediation: `Install ${adapter.id} with \`${adapter.installHint}\`, or use the built-in engine.`,
    };
  });
}

const AGENT_CLIS: Array<{ id: string; command: string }> = [
  { id: "opencode", command: "opencode" },
  { id: "claude", command: "claude" },
  { id: "cursor-agent", command: "cursor-agent" },
  { id: "aider", command: "aider" },
];

function checkAgentClis(): DoctorCheck[] {
  return AGENT_CLIS.map((agent) => {
    try {
      const result = Bun.spawnSync([agent.command, "--version"], {
        stdout: "pipe",
        stderr: "pipe",
        timeout: 2000,
      });
      if (result.exitCode === 0) {
        const detail = firstLine(result.stdout.toString()) || `${agent.command} detected`;
        return {
          id: `agent:${agent.id}`,
          label: `Agent ${agent.id}`,
          status: "ok",
          detail,
        };
      }
    } catch {
      // Missing binaries are reported as warnings below.
    }
    return {
      id: `agent:${agent.id}`,
      label: `Agent ${agent.id}`,
      status: "warn",
      detail: `${agent.command} not found on PATH`,
      remediation: `Install ${agent.id} to enable agent runs, or ignore for CLI-only usage.`,
    };
  });
}

function checkDeployTokens(env: Record<string, string | undefined>): DoctorCheck {
  const tokens = ["VERCEL_TOKEN", "NETLIFY_AUTH_TOKEN", "CLOUDFLARE_API_TOKEN"];
  const present = tokens.filter((name) => (env[name] ?? "").length > 0);
  if (present.length > 0) {
    return {
      id: "deploy",
      label: "Deploy tokens",
      status: "ok",
      detail: `Configured: ${present.join(", ")}`,
    };
  }
  return {
    id: "deploy",
    label: "Deploy tokens",
    status: "warn",
    detail: "No deploy tokens configured",
    remediation: "Set VERCEL_TOKEN or NETLIFY_AUTH_TOKEN when you are ready to deploy.",
  };
}

function pluginCheck(registry: PluginRegistry): DoctorCheck {
  const plugins = registry.listPlugins();
  if (plugins.length === 0) {
    return {
      id: "plugins",
      label: "Plugins",
      status: "ok",
      detail: "No user plugins loaded",
    };
  }
  const summaries = plugins.map((plugin) => {
    const contributions = [
      ...plugin.adapters.map((id) => `adapter:${id}`),
      ...plugin.deployProviders.map((id) => `deploy:${id}`),
    ];
    const suffix = contributions.length > 0 ? ` (${contributions.join(", ")})` : "";
    return `${plugin.name}@${plugin.version}${suffix}`;
  });
  return {
    id: "plugins",
    label: "Plugins",
    status: "ok",
    detail: `Loaded ${plugins.length} plugin(s): ${summaries.join("; ")}`,
  };
}

function pluginErrorCheck(error: unknown): DoctorCheck {
  const message = error instanceof EkaError ? error.message : String(error);
  const remediation =
    error instanceof EkaError && error.remediation
      ? error.remediation
      : "Fix ~/.config/ekatools/plugins.json or EKATOOLS_PLUGIN_PATHS, then rerun `eka doctor`.";
  return {
    id: "plugins",
    label: "Plugins",
    status: "fail",
    detail: message,
    remediation,
  };
}

export async function runDoctor(opts: DoctorOptions): Promise<DoctorReport> {
  const env = opts.env ?? process.env;
  let registry = opts.pluginRegistry;
  let pluginsCheck: DoctorCheck;
  if (registry !== undefined) {
    pluginsCheck = pluginCheck(registry);
  } else {
    try {
      registry = await createDefaultRegistry({
        homeDir: opts.homeDir ?? homedir(),
        env,
      });
      pluginsCheck = pluginCheck(registry);
    } catch (error) {
      pluginsCheck = pluginErrorCheck(error);
      registry = createBuiltinRegistry();
    }
  }
  const pathEnv = env.PATH ?? process.env.PATH ?? "";
  const adapters = await (opts.adapterDetector
    ? opts.adapterDetector()
    : registry.detectAllAdapters({ pathEnv }));
  const fix = opts.fix === true;
  const fixes: string[] = [];
  const checks: DoctorCheck[] = [
    checkBun(),
    checkGit(),
    checkProject(opts.projectRoot),
    checkDatabase(opts.projectRoot, fix, fixes),
    checkPermissions(opts.projectRoot, fix, fixes),
    pluginsCheck,
    ...checkProviders(opts.projectRoot, env, opts.homeDir, opts.keychain),
    await checkOllama(opts.fetchImpl),
    ...checkAgentClis(),
    ...adapterChecks(adapters),
    checkDeployTokens(env),
  ];
  if (fix) {
    fixGitignore(opts.projectRoot, fixes);
  }
  return {
    ok: checks.every((check) => check.status !== "fail"),
    version: APP_VERSION,
    checks,
    ...(fix ? { fixes } : {}),
  };
}

export function registerDoctorCommand(program: Command, ctx: CliContext): void {
  program
    .command("doctor")
    .description("Check runtime, project, database, providers, and agent CLIs")
    .option("--fix", "apply safe local fixes (database migrations, permissions, .gitignore)")
    .action(async (options: { fix?: boolean }) => {
      const report = await runDoctor({
        projectRoot: ctx.io.cwd,
        env: ctx.io.env,
        homeDir: ctx.io.homeDir,
        ...(ctx.io.fetchImpl ? { fetchImpl: ctx.io.fetchImpl } : {}),
        ...(options.fix === true ? { fix: true } : {}),
      });
      if (ctx.json) {
        writeJson(ctx, report);
      } else {
        writeHuman(ctx, formatDoctorHuman(report));
      }
      if (!report.ok) {
        throw new CliExitError(1, "Doctor found failing checks");
      }
    });
}
